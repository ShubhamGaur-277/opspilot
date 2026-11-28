import { randomUUID } from "node:crypto";
import type { AgentModel, ToolSpec } from "../ai/types.js";
import type { Run, RunSummary, Step, StepPayload, ToolCall, ToolResult } from "../domain/types.js";
import type { KnowledgeBase } from "../kb/index.js";
import type { SupportStore } from "../store/types.js";
import { DailyLimitExceededError, type UsageGuard } from "../usage/guard.js";
import { describeUpstreamError } from "./errors.js";
import { buildSystemPrompt, buildTicketMessage } from "./prompt.js";
import { ToolError, TOOLS, toolSpecs, type AgentTool, type ToolContext } from "./tools.js";

export interface AgentPolicy {
  /** Max model turns per run. */
  maxSteps: number;
  /** Refunds above this are blocked outright. */
  refundLimitUsd: number;
}

export interface AgentDeps {
  store: SupportStore;
  model: AgentModel;
  kb: KnowledgeBase;
  policy: AgentPolicy;
  guard?: UsageGuard;
  tools?: AgentTool[];
  now?: () => Date;
  /** Called with unexpected errors (for logging); the run itself only exposes a safe message. */
  onError?: (err: unknown, run: Run) => void;
}

export class TicketNotFoundError extends Error {}
export class RunNotFoundError extends Error {}
/** The request conflicts with the current state (e.g. a run is already active). Maps to HTTP 409. */
export class RunConflictError extends Error {}

export interface Decision {
  approve: boolean;
  note?: string | null;
}

const ACTIVE = new Set<Run["status"]>(["running", "awaiting_approval"]);

export function toRunSummary(run: Run): RunSummary {
  const { messages: _messages, ...summary } = run;
  return summary;
}

/**
 * The agent loop. A run is driven as an async generator of timeline steps so the HTTP layer can
 * stream them, and every step is persisted before it is yielded, so the UI can always reload a run.
 *
 *   model turn -> thought -> tool calls (validated, allowlisted) -> tool results -> next turn ... -> done
 *
 * Risky tools (issue_refund) are never executed directly: after a policy check the run pauses in
 * `awaiting_approval`; `decide()` records a human decision and `execute()` continues from there.
 */
export class AgentRunner {
  private readonly tools: ReadonlyMap<string, AgentTool>;
  private readonly specs: ToolSpec[];
  private readonly system: string;
  private readonly now: () => Date;
  /** In-process locks so two requests can't start/decide the same ticket or run concurrently. */
  private readonly locks = new Set<string>();

  constructor(private readonly deps: AgentDeps) {
    const tools = deps.tools ?? TOOLS;
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.specs = toolSpecs(tools);
    this.system = buildSystemPrompt(deps.policy);
    this.now = deps.now ?? (() => new Date());
  }

  get model(): AgentModel {
    return this.deps.model;
  }

  /** Validates and creates a run. Throws before anything is streamed, so the API can return 404/409/429. */
  async createRun(ticketId: string): Promise<Run> {
    return this.withLock(`ticket:${ticketId}`, async () => {
      const ticket = await this.deps.store.getTicket(ticketId);
      if (!ticket) throw new TicketNotFoundError(`Ticket ${ticketId} not found.`);
      const active = (await this.deps.store.listRuns(ticketId)).find((r) => ACTIVE.has(r.status));
      if (active) {
        throw new RunConflictError(
          active.status === "awaiting_approval"
            ? `Run ${active.id} is waiting for approval. Approve or reject it first.`
            : `Run ${active.id} is already in progress for this ticket.`,
        );
      }
      this.deps.guard?.assertCanSpend(1); // at least one token must be left
      const run: Run = {
        id: `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        ticketId,
        status: "running",
        provider: this.deps.model.provider,
        model: this.deps.model.modelId,
        modelTurns: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        steps: [],
        messages: [{ role: "user", text: buildTicketMessage(ticket) }],
        pending: null,
        startedAt: this.now().toISOString(),
        finishedAt: null,
      };
      await this.deps.store.saveRun(run);
      return run;
    });
  }

  /** Records a human decision on a paused run. Call `execute()` afterwards to continue it. */
  async decide(runId: string, decision: Decision): Promise<Run> {
    return this.withLock(`run:${runId}`, async () => {
      const run = await this.deps.store.getRun(runId);
      if (!run) throw new RunNotFoundError(`Run ${runId} not found.`);
      if (run.status !== "awaiting_approval" || !run.pending) {
        throw new RunConflictError(`Run ${runId} is not waiting for approval (status: ${run.status}).`);
      }
      run.pending.decision = { approved: decision.approve, note: decision.note?.trim() || null, decidedAt: this.now().toISOString() };
      run.status = "running";
      await this.deps.store.saveRun(run);
      return run;
    });
  }

  /** Drives a run until it finishes, fails, or pauses for approval. Yields each step as it happens. */
  async *execute(run: Run, signal?: AbortSignal): AsyncGenerator<Step> {
    try {
      if (run.pending) {
        if (!run.pending.decision) throw new RunConflictError("Run is waiting for approval.");
        if (yield* this.resolvePending(run, signal)) return;
      }
      for (;;) {
        signal?.throwIfAborted();
        if (run.modelTurns >= this.deps.policy.maxSteps) {
          yield* this.fail(run, `Stopped after ${this.deps.policy.maxSteps} steps without finishing. A human should take over this ticket.`);
          return;
        }
        this.deps.guard?.assertCanSpend(1); // at least one token must be left
        const turn = await this.deps.model.next({ system: this.system, messages: run.messages, tools: this.specs }, signal);
        run.modelTurns++;
        run.usage.inputTokens += turn.usage.inputTokens;
        run.usage.outputTokens += turn.usage.outputTokens;
        await this.deps.guard?.record(turn.usage.inputTokens + turn.usage.outputTokens);
        run.messages.push({ role: "assistant", text: turn.text, toolCalls: turn.toolCalls });

        if (turn.toolCalls.length === 0) {
          // The final turn's text is the run summary, shown once in the "done" step.
          yield* this.complete(run, turn.text);
          return;
        }
        if (turn.text) yield await this.emit(run, { type: "thought", text: turn.text });
        if (yield* this.processCalls(run, turn.toolCalls, [], signal)) return;
      }
    } catch (err) {
      if (signal?.aborted) {
        run.status = "cancelled";
        yield await this.finish(run, { type: "error", message: "Run cancelled: the client disconnected." });
      } else {
        const message = err instanceof DailyLimitExceededError || err instanceof RunConflictError ? err.message : describeUpstreamError(err);
        if (!(err instanceof DailyLimitExceededError)) this.deps.onError?.(err, run);
        yield* this.fail(run, message);
      }
    }
  }

  /** Executes tool calls in order. Returns true if the run paused for approval. */
  private async *processCalls(run: Run, calls: ToolCall[], results: ToolResult[], signal?: AbortSignal): AsyncGenerator<Step, boolean> {
    for (let i = 0; i < calls.length; i++) {
      signal?.throwIfAborted();
      const call = calls[i]!;
      yield await this.emit(run, { type: "tool_call", toolCallId: call.id, tool: call.name, input: call.input });

      const tool = this.tools.get(call.name);
      if (!tool) {
        const allowed = [...this.tools.keys()].join(", ");
        results.push(yield* this.reject(run, call, `Unknown tool "${call.name}". Allowed tools: ${allowed}.`));
        continue;
      }
      const parsed = tool.input.safeParse(call.input);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((x) => `${x.path.join(".") || "input"}: ${x.message}`).join("; ");
        results.push(yield* this.reject(run, call, `Invalid input for ${call.name}: ${issues}`));
        continue;
      }

      if (tool.approval) {
        const blocked = await tool.approval.policyCheck(parsed.data, await this.context(run));
        if (blocked) {
          results.push(yield* this.reject(run, call, blocked, "blocked"));
          continue;
        }
        run.pending = { call: { ...call, input: parsed.data }, reason: tool.approval.summary(parsed.data), deferred: calls.slice(i + 1), results };
        run.status = "awaiting_approval";
        await this.deps.store.updateTicket(run.ticketId, { status: "needs_approval" });
        yield await this.emit(run, { type: "awaiting_approval", toolCallId: call.id, tool: call.name, input: parsed.data, reason: run.pending.reason });
        return true;
      }

      results.push(yield* this.runTool(run, call, tool, parsed.data));
    }
    run.messages.push({ role: "tool", results });
    return false;
  }

  /** Applies the human decision to the paused tool call, then finishes the rest of that model turn. */
  private async *resolvePending(run: Run, signal?: AbortSignal): AsyncGenerator<Step, boolean> {
    const { call, deferred, results, decision } = run.pending!;
    run.pending = null;
    const approved = decision?.approved === true;
    yield await this.emit(run, {
      type: "approval",
      toolCallId: call.id,
      tool: call.name,
      decision: approved ? "approved" : "rejected",
      note: decision?.note ?? null,
    });

    const tool = this.tools.get(call.name)!;
    if (!approved) {
      const note = decision?.note ? ` Reviewer note: ${decision.note}` : "";
      results.push(yield* this.reject(run, call, `A human reviewer rejected this action. Do not retry it.${note}`, "rejected"));
    } else {
      // Re-check policy at execution time: state may have changed while the run was paused.
      const blocked = await tool.approval?.policyCheck(call.input, await this.context(run));
      results.push(blocked ? yield* this.reject(run, call, blocked, "blocked") : yield* this.runTool(run, call, tool, call.input));
    }
    return yield* this.processCalls(run, deferred, results, signal);
  }

  private async *runTool(run: Run, call: ToolCall, tool: AgentTool, input: unknown): AsyncGenerator<Step, ToolResult> {
    const started = performance.now();
    let result: ToolResult;
    try {
      const output = await tool.run(input, await this.context(run));
      result = { toolCallId: call.id, name: call.name, ok: true, output };
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      result = { toolCallId: call.id, name: call.name, ok: false, output: { error: err.message } };
    }
    yield await this.emit(run, {
      type: "tool_result",
      toolCallId: call.id,
      tool: call.name,
      ok: result.ok,
      output: result.output,
      durationMs: Math.round(performance.now() - started),
    });
    return result;
  }

  /** A tool call that was not executed. The model sees the error and can adapt. */
  private async *reject(run: Run, call: ToolCall, error: string, status = "error"): AsyncGenerator<Step, ToolResult> {
    const output = { status, error };
    yield await this.emit(run, { type: "tool_result", toolCallId: call.id, tool: call.name, ok: false, output, durationMs: 0 });
    return { toolCallId: call.id, name: call.name, ok: false, output };
  }

  private async *complete(run: Run, summary: string): AsyncGenerator<Step> {
    const ticket = await this.deps.store.getTicket(run.ticketId);
    if (ticket && ticket.status !== "resolved") await this.deps.store.updateTicket(run.ticketId, { status: "triaged" });
    run.status = "completed";
    yield await this.finish(run, { type: "done", summary: summary || "Triage complete.", reply: ticket?.draftReply ?? null });
  }

  private async *fail(run: Run, message: string): AsyncGenerator<Step> {
    run.status = "failed";
    const ticket = await this.deps.store.getTicket(run.ticketId);
    if (ticket?.status === "needs_approval") await this.deps.store.updateTicket(run.ticketId, { status: "new" });
    yield await this.finish(run, { type: "error", message });
  }

  private async finish(run: Run, payload: StepPayload): Promise<Step> {
    run.pending = null;
    run.finishedAt = this.now().toISOString();
    return this.emit(run, payload);
  }

  /** Appends a step to the run's timeline and persists the run before the step is streamed. */
  private async emit(run: Run, payload: StepPayload): Promise<Step> {
    const step = { ...payload, seq: run.steps.length, at: this.now().toISOString() } as Step;
    run.steps.push(step);
    await this.deps.store.saveRun(run);
    return step;
  }

  private async context(run: Run): Promise<ToolContext> {
    const ticket = await this.deps.store.getTicket(run.ticketId);
    if (!ticket) throw new TicketNotFoundError(`Ticket ${run.ticketId} no longer exists.`);
    return { store: this.deps.store, kb: this.deps.kb, ticket, refundLimitUsd: this.deps.policy.refundLimitUsd, now: this.now };
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.locks.has(key)) throw new RunConflictError("Another request is already changing this item. Try again.");
    this.locks.add(key);
    try {
      return await fn();
    } finally {
      this.locks.delete(key);
    }
  }
}
