import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { MockPlanner } from "../src/ai/mock.js";
import { buildServer, describeUpstreamError } from "../src/server.js";
import { UsageGuard } from "../src/usage/guard.js";
import { POLICY, setup } from "./helpers.js";

let app: FastifyInstance | undefined;

async function makeApp(opts: { guard?: UsageGuard; mockDelayMs?: number } = {}) {
  const guard = opts.guard ?? new UsageGuard(300_000);
  const deps = await setup({ guard, model: new MockPlanner(opts.mockDelayMs ?? 0) });
  app = await buildServer({
    store: deps.store,
    runner: deps.runner,
    guard,
    corsOrigin: "http://localhost:5174",
    info: { provider: "mock", model: "mock-planner", ...POLICY },
    logger: false,
  });
  return { app, ...deps };
}

/** Parses an SSE body into [event, data] pairs. */
function parseSse(body: string): Array<{ event: string; data: any }> {
  return body
    .split("\n\n")
    .filter((b) => b.trim())
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)![1]!,
      data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!),
    }));
}

afterEach(async () => {
  // Drop idle keep-alive sockets left by aborted fetches so close() doesn't wait for client timeouts.
  app?.server.closeAllConnections();
  await app?.close();
  app = undefined;
});

describe("HTTP API", () => {
  it("reports health with policy and usage", async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, provider: "mock", refundLimitUsd: 200, maxSteps: 8, usage: { tokens: 0, limit: 300_000 } });
  });

  it("lists tickets and filters by status and priority", async () => {
    const { app } = await makeApp();
    expect((await app.inject("/api/tickets")).json().tickets).toHaveLength(12);
    expect((await app.inject("/api/tickets?status=resolved")).json().tickets).toHaveLength(2);
    expect((await app.inject("/api/tickets?status=resolved&priority=low")).json().tickets).toHaveLength(1);
    const bad = await app.inject("/api/tickets?priority=critical");
    expect(bad.statusCode).toBe(400);
  });

  it("returns a ticket with its customer, runs, tasks and refunds", async () => {
    const { app } = await makeApp();
    const res = await app.inject("/api/tickets/T-1001");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ticket: { id: "T-1001" }, customer: { name: "Maya Chen" }, runs: [], tasks: [], refunds: [] });
    expect((await app.inject("/api/tickets/T-9999")).statusCode).toBe(404);
    expect((await app.inject("/api/tickets/..%2Fetc")).statusCode).toBe(400);
  });

  it("streams an agent run as server-sent events", async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: "POST", url: "/api/tickets/T-1002/run", headers: { origin: "http://localhost:5174" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5174");
    const events = parseSse(res.body);
    expect(events[0]).toMatchObject({ event: "run", data: { ticketId: "T-1002" } });
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["thought", "tool_call", "tool_result", "done"]));
    expect(events.at(-1)!.event).toBe("done");

    const detail = (await app.inject("/api/tickets/T-1002")).json();
    expect(detail.ticket.status).toBe("triaged");
    expect(detail.runs[0]).toMatchObject({ status: "completed" });
    expect(detail.runs[0]).not.toHaveProperty("messages"); // raw conversation is not exposed
    expect(detail.tasks).toHaveLength(1);
  });

  it("returns 404, 409 and 429 before streaming when a run can't start", async () => {
    const guard = new UsageGuard(10);
    const { app } = await makeApp({ guard });
    expect((await app.inject({ method: "POST", url: "/api/tickets/T-9999/run" })).statusCode).toBe(404);

    await app.inject({ method: "POST", url: "/api/tickets/T-1001/run" }); // pauses for approval
    const conflict = await app.inject({ method: "POST", url: "/api/tickets/T-1001/run" });
    expect(conflict.statusCode).toBe(409);

    await guard.record(10);
    const limited = await app.inject({ method: "POST", url: "/api/tickets/T-1003/run" });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toMatch(/Daily AI usage limit/);
  });

  it("validates the decision body and only accepts decisions for paused runs", async () => {
    const { app } = await makeApp();
    const bad = await app.inject({ method: "POST", url: "/api/runs/run_x/decision", payload: { decision: "maybe" } });
    expect(bad.statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/runs/run_x/decision", payload: { decision: "approve" } })).statusCode).toBe(404);

    const runId = parseSse((await app.inject({ method: "POST", url: "/api/tickets/T-1008/run" })).body)[0]!.data.runId;
    const res = await app.inject({ method: "POST", url: `/api/runs/${runId}/decision`, payload: { decision: "approve" } });
    expect(res.statusCode).toBe(409);
  });

  it("resets the demo data", async () => {
    const { app } = await makeApp();
    await app.inject({ method: "POST", url: "/api/tickets/T-1002/run" });
    const res = await app.inject({ method: "POST", url: "/api/demo/reset" });
    expect(res.json()).toEqual({ ok: true, tickets: 12 });
    const detail = (await app.inject("/api/tickets/T-1002")).json();
    expect(detail.ticket.status).toBe("new");
    expect(detail.runs).toEqual([]);
  });
});

describe("HTTP API over a real socket", () => {
  // inject() doesn't emulate sockets or close events, so exercise a real listener for the SSE flow.
  it("pauses a refund for approval, then streams the rest of the run after approval", async () => {
    const { app, store } = await makeApp({ mockDelayMs: 5 });
    const base = await app.listen({ port: 0, host: "127.0.0.1" });

    const first = await fetch(`${base}/api/tickets/T-1001/run`, { method: "POST" });
    expect(first.headers.get("content-type")).toContain("text/event-stream");
    const firstEvents = parseSse(await first.text());
    const runId = firstEvents[0]!.data.runId as string;
    expect(firstEvents.at(-1)).toMatchObject({ event: "awaiting_approval", data: { tool: "issue_refund", input: { amount: 49 } } });
    expect(await store.listRefunds("T-1001")).toEqual([]);

    const second = await fetch(`${base}/api/runs/${runId}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approve", note: "Duplicate confirmed" }),
    });
    const secondEvents = parseSse(await second.text());
    expect(secondEvents.map((e) => e.event).slice(0, 3)).toEqual(["run", "approval", "tool_result"]);
    expect(secondEvents.at(-1)).toMatchObject({ event: "done", data: { reply: expect.stringMatching(/refunded \$49\.00/) } });

    const run = (await (await fetch(`${base}/api/runs/${runId}`)).json()).run;
    expect(run.status).toBe("completed");
    expect(await store.listRefunds("T-1001")).toHaveLength(1);
  });

  it("cancels the run when the client disconnects mid-stream", async () => {
    const { app, store } = await makeApp({ mockDelayMs: 200 });
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const res = await fetch(`${base}/api/tickets/T-1002/run`, { method: "POST", signal: controller.signal });
    const reader = res.body!.getReader();
    await reader.read(); // the "run" event
    controller.abort();

    // Wait for the server to notice and record the cancellation.
    let status = "running";
    for (let i = 0; i < 50 && status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      status = (await store.listRuns("T-1002"))[0]!.status;
    }
    expect(status).toBe("cancelled");
  });
});

describe("describeUpstreamError", () => {
  it("maps common Bedrock errors to actionable messages", () => {
    expect(describeUpstreamError({ name: "ThrottlingException" })).toMatch(/quota/);
    expect(describeUpstreamError({ name: "AccessDeniedException" })).toMatch(/model access/);
    expect(describeUpstreamError({ name: "ValidationException" })).toMatch(/tool use/);
    expect(describeUpstreamError(new Error("boom"))).toMatch(/server logs/);
  });
});
