import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { z } from "zod";
import {
  RunConflictError,
  RunNotFoundError,
  TicketNotFoundError,
  toRunSummary,
  type AgentRunner,
} from "./agent/runner.js";
import { PRIORITIES, TICKET_STATUSES, type Run } from "./domain/types.js";
import type { SupportStore } from "./store/types.js";
import { DailyLimitExceededError, type UsageGuard } from "./usage/guard.js";

export { describeUpstreamError } from "./agent/errors.js";

export interface ServerDeps {
  store: SupportStore;
  runner: AgentRunner;
  guard?: UsageGuard;
  corsOrigin: string;
  info: { provider: string; model: string; maxSteps: number; refundLimitUsd: number };
  /** Directory of the built web app to serve (optional). */
  webDir?: string;
  logger?: boolean;
}

const ticketQuery = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
});

const decisionBody = z.object({
  decision: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).optional(),
});

const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Invalid id") });

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? true, bodyLimit: 64 * 1024 });
  await app.register(cors, { origin: deps.corsOrigin.split(",").map((s) => s.trim()) });

  /** Map domain errors to HTTP status codes; anything else is a 500 with a generic message. */
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? "Invalid request" });
    if (err instanceof TicketNotFoundError || err instanceof RunNotFoundError) return reply.code(404).send({ error: err.message });
    if (err instanceof RunConflictError) return reply.code(409).send({ error: err.message });
    if (err instanceof DailyLimitExceededError) return reply.code(429).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: "Internal server error" });
  });

  app.get("/api/health", async () => ({ ok: true, ...deps.info, store: "json-file", usage: deps.guard?.snapshot() }));

  app.get("/api/tickets", async (req) => {
    const filter = ticketQuery.parse(req.query);
    return { tickets: await deps.store.listTickets(filter) };
  });

  app.get("/api/tickets/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const ticket = await deps.store.getTicket(id);
    if (!ticket) throw new TicketNotFoundError(`Ticket ${id} not found.`);
    const [customer, tasks, refunds, runs] = await Promise.all([
      deps.store.getCustomerByEmail(ticket.from),
      deps.store.listTasks(id),
      deps.store.listRefunds(id),
      deps.store.listRuns(id),
    ]);
    return { ticket, customer, tasks, refunds, runs: runs.map(toRunSummary) };
  });

  app.get("/api/runs/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const run = await deps.store.getRun(id);
    if (!run) throw new RunNotFoundError(`Run ${id} not found.`);
    return { run: toRunSummary(run) };
  });

  /** Starts the agent on a ticket and streams each step as Server-Sent Events. */
  app.post("/api/tickets/:id/run", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const run = await deps.runner.createRun(id);
    await streamRun(reply, run, deps.runner, (err) => req.log.error(err, "agent run failed"));
  });

  /** Approves or rejects a paused risky action, then streams the rest of the run. */
  app.post("/api/runs/:id/decision", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = decisionBody.parse(req.body ?? {});
    const run = await deps.runner.decide(id, { approve: body.decision === "approve", note: body.note });
    await streamRun(reply, run, deps.runner, (err) => req.log.error(err, "agent run failed"));
  });

  app.post("/api/demo/reset", async () => {
    await deps.store.reset();
    return { ok: true, tickets: (await deps.store.listTickets()).length };
  });

  // Production: serve the built web app from the same origin, with SPA fallback for client routes.
  const webDir = deps.webDir ? resolve(deps.webDir) : null;
  if (webDir && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  }

  return app;
}

/**
 * SSE stream: `run` (metadata) first, then one event per step, named after the step type
 * (thought, tool_call, tool_result, awaiting_approval, approval, done, error).
 */
async function streamRun(reply: FastifyReply, run: Run, runner: AgentRunner, logError: (err: unknown) => void): Promise<void> {
  // Stop the agent (and stop paying for tokens) if the client disconnects mid-run.
  // Note: the *request* "close" fires as soon as the body is read, so watch the response instead.
  const abort = new AbortController();
  reply.raw.on("close", () => {
    if (!reply.raw.writableFinished) abort.abort();
  });

  // hijack() bypasses Fastify's reply pipeline, so copy the CORS headers the cors plugin already set.
  const corsHeaders = Object.fromEntries(
    Object.entries(reply.getHeaders()).filter(([k]) => k.toLowerCase().startsWith("access-control-") || k.toLowerCase() === "vary"),
  );
  reply.hijack();
  reply.raw.writeHead(200, {
    ...corsHeaders,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => {
    if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  send("run", { runId: run.id, ticketId: run.ticketId, provider: run.provider, model: run.model, startedAt: run.startedAt });
  try {
    for await (const step of runner.execute(run, abort.signal)) {
      send(step.type, step);
    }
  } catch (err) {
    // execute() reports its own failures as steps; this is a last-resort guard.
    logError(err);
    send("error", { type: "error", message: "Internal error while running the agent." });
  } finally {
    reply.raw.end();
  }
}
