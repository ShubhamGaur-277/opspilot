import { describe, expect, it } from "vitest";
import { AgentRunner, RunConflictError, RunNotFoundError, TicketNotFoundError } from "../src/agent/runner.js";
import { MockPlanner } from "../src/ai/mock.js";
import type { AgentModel } from "../src/ai/types.js";
import { DailyLimitExceededError, UsageGuard } from "../src/usage/guard.js";
import { collect, POLICY, ScriptedModel, setup } from "./helpers.js";

const types = (steps: { type: string }[]) => steps.map((s) => s.type);

describe("agent loop with the mock planner", () => {
  it("triages a ticket end to end without needing approval", async () => {
    const { runner, store } = await setup();
    const run = await runner.createRun("T-1002");
    const steps = await collect(runner.execute(run));

    expect(types(steps)[0]).toBe("thought");
    expect(types(steps).at(-1)).toBe("done");
    expect(steps.filter((s) => s.type === "tool_call").map((s) => (s as { tool: string }).tool)).toEqual([
      "lookup_customer",
      "search_knowledge_base",
      "classify_ticket",
      "add_tags",
      "assign_ticket",
      "create_followup_task",
      "draft_reply",
    ]);
    expect(steps.every((s, i) => s.seq === i)).toBe(true);

    const ticket = await store.getTicket("T-1002");
    expect(ticket).toMatchObject({ status: "triaged", category: "technical", priority: "urgent", assignee: "technical" });
    expect(ticket!.draftReply).toMatch(/on-call/);
    expect(await store.listTasks("T-1002")).toHaveLength(1);

    const saved = await store.getRun(run.id);
    expect(saved).toMatchObject({ status: "completed", modelTurns: 4 });
    expect(saved!.steps).toHaveLength(steps.length);
    expect(saved!.finishedAt).not.toBeNull();
  });

  it("pauses for approval before a refund, then completes once approved", async () => {
    const { runner, store } = await setup();
    const run = await runner.createRun("T-1001");
    const first = await collect(runner.execute(run));

    const last = first.at(-1)!;
    expect(last).toMatchObject({ type: "awaiting_approval", tool: "issue_refund", input: { amount: 49 } });
    expect((await store.getRun(run.id))!.status).toBe("awaiting_approval");
    expect((await store.getTicket("T-1001"))!.status).toBe("needs_approval");
    expect(await store.listRefunds("T-1001")).toEqual([]); // no money moved yet

    const decided = await runner.decide(run.id, { approve: true, note: "Verified duplicate on Stripe" });
    const second = await collect(runner.execute(decided));
    expect(second[0]).toMatchObject({ type: "approval", decision: "approved", note: "Verified duplicate on Stripe" });
    expect(second[1]).toMatchObject({ type: "tool_result", tool: "issue_refund", ok: true });
    expect(types(second).at(-1)).toBe("done");

    const refunds = await store.listRefunds("T-1001");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ amount: 49, customerEmail: "maya.chen@example.com" });
    expect((await store.getTicket("T-1001"))!).toMatchObject({ status: "triaged" });
    expect((await store.getTicket("T-1001"))!.draftReply).toMatch(/refunded \$49\.00/);
    const saved = (await store.getRun(run.id))!;
    expect(saved.status).toBe("completed");
    expect(saved.steps).toHaveLength(first.length + second.length);
  });

  it("issues no refund when the human rejects it, and the agent escalates instead", async () => {
    const { runner, store } = await setup();
    const run = await runner.createRun("T-1001");
    await collect(runner.execute(run));
    const steps = await collect(runner.execute(await runner.decide(run.id, { approve: false, note: "Not a duplicate" })));

    expect(steps[0]).toMatchObject({ type: "approval", decision: "rejected" });
    expect(steps[1]).toMatchObject({ type: "tool_result", ok: false, output: { status: "rejected" } });
    expect(await store.listRefunds("T-1001")).toEqual([]);
    expect((await store.listTasks("T-1001"))[0]!.team).toBe("billing");
    expect((await store.getRun(run.id))!.status).toBe("completed");
  });

  it("blocks refunds above the limit without ever asking for approval", async () => {
    const { runner, store } = await setup();
    const run = await runner.createRun("T-1004");
    const steps = await collect(runner.execute(run));

    expect(types(steps)).not.toContain("awaiting_approval");
    const result = steps.find((s) => s.type === "tool_result" && s.tool === "issue_refund");
    expect(result).toMatchObject({ ok: false, output: { status: "blocked" } });
    expect(await store.listRefunds("T-1004")).toEqual([]);
    expect((await store.getRun(run.id))!.status).toBe("completed");
  });

  it("respects a lower configured refund limit", async () => {
    const { runner } = await setup({ policy: { refundLimitUsd: 20 } });
    const steps = await collect(runner.execute(await runner.createRun("T-1001")));
    expect(types(steps)).not.toContain("awaiting_approval");
  });

  it("resumes a paused run from a fresh runner (e.g. after a restart)", async () => {
    const { runner, store, kb } = await setup();
    const run = await runner.createRun("T-1001");
    await collect(runner.execute(run));

    const restarted = new AgentRunner({ store, kb, model: new MockPlanner(), policy: POLICY });
    const steps = await collect(restarted.execute(await restarted.decide(run.id, { approve: true })));
    expect(types(steps).at(-1)).toBe("done");
    expect(await store.listRefunds("T-1001")).toHaveLength(1);
  });
});

describe("agent loop safety", () => {
  it("refuses tools that are not on the allowlist and lets the model recover", async () => {
    const model = new ScriptedModel([{ text: "Let me clean up.", calls: [{ name: "delete_all_tickets", input: {} }] }, { text: "OK, done." }]);
    const { runner, store } = await setup({ model });
    const steps = await collect(runner.execute(await runner.createRun("T-1008")));

    expect(steps.find((s) => s.type === "tool_result")).toMatchObject({ ok: false, output: { error: expect.stringMatching(/Unknown tool/) } });
    expect(types(steps).at(-1)).toBe("done");
    expect(await store.listTickets()).toHaveLength(12);
    // The error was fed back to the model as a tool result.
    expect(model.requests[1]!.messages.at(-1)).toMatchObject({ role: "tool", results: [{ ok: false }] });
  });

  it("rejects invalid tool input before running the tool", async () => {
    const model = new ScriptedModel([{ calls: [{ name: "classify_ticket", input: { category: "spam", priority: "now" } }] }]);
    const { runner, store } = await setup({ model });
    const steps = await collect(runner.execute(await runner.createRun("T-1008")));

    expect(steps.find((s) => s.type === "tool_result")).toMatchObject({ ok: false, output: { error: expect.stringMatching(/Invalid input/) } });
    expect((await store.getTicket("T-1008"))!.category).toBeNull();
  });

  it("stops a model that never finishes after the step limit", async () => {
    const looping: AgentModel = {
      provider: "mock",
      modelId: "looping",
      next: async () => ({ text: "", toolCalls: [{ id: crypto.randomUUID(), name: "search_knowledge_base", input: { query: "refund" } }], usage: { inputTokens: 0, outputTokens: 0 } }),
    };
    const { runner, store } = await setup({ model: looping, policy: { maxSteps: 3 } });
    const run = await runner.createRun("T-1001");
    const steps = await collect(runner.execute(run));

    expect(steps.filter((s) => s.type === "tool_call")).toHaveLength(3);
    expect(steps.at(-1)).toMatchObject({ type: "error", message: expect.stringMatching(/after 3 steps/) });
    expect((await store.getRun(run.id))!.status).toBe("failed");
  });

  it("executes tool calls that come after an approval in the same turn once it is decided", async () => {
    const model = new ScriptedModel([
      {
        calls: [
          { name: "issue_refund", input: { amount: 49, reason: "Duplicate charge" } },
          { name: "add_tags", input: { tags: ["refund"] } },
        ],
      },
    ]);
    const { runner, store } = await setup({ model });
    const run = await runner.createRun("T-1001");
    const first = await collect(runner.execute(run));
    expect(first.at(-1)!.type).toBe("awaiting_approval");
    expect((await store.getTicket("T-1001"))!.tags).toEqual([]); // deferred

    const second = await collect(runner.execute(await runner.decide(run.id, { approve: true })));
    expect(types(second)).toEqual(["approval", "tool_result", "tool_call", "tool_result", "done"]);
    expect((await store.getTicket("T-1001"))!.tags).toEqual(["refund"]);
    // Both results went back to the model in one tool message, in call order.
    const toolMsg = model.requests[1]!.messages.at(-1);
    expect(toolMsg).toMatchObject({ role: "tool", results: [{ name: "issue_refund" }, { name: "add_tags" }] });
  });

  it("counts tokens against the daily cap and fails the run once it is reached", async () => {
    const guard = new UsageGuard(1_000);
    const search = { calls: [{ name: "search_knowledge_base", input: { query: "refund" } }] };
    // Turn 1: 0 -> 600. Turn 2: 600 is under the cap, so it runs: 600 -> 1200. Turn 3 is refused.
    const model = new ScriptedModel([search, search, {}], 600);
    const { runner, store } = await setup({ model, guard });
    const run = await runner.createRun("T-1008");
    const steps = await collect(runner.execute(run));

    expect(guard.snapshot().tokens).toBe(1_200);
    expect(steps.at(-1)).toMatchObject({ type: "error", message: expect.stringMatching(/Daily AI usage limit/) });
    expect((await store.getRun(run.id))!.usage.inputTokens).toBe(1_200);
    await expect(runner.createRun("T-1007")).rejects.toThrow(DailyLimitExceededError);
    expect((await store.getRun(run.id))!.status).toBe("failed");
  });

  it("marks the run cancelled when the caller aborts", async () => {
    const { runner, store } = await setup({ model: new MockPlanner(50) });
    const run = await runner.createRun("T-1002");
    const controller = new AbortController();
    const steps = [];
    for await (const s of runner.execute(run, controller.signal)) {
      steps.push(s);
      if (s.type === "tool_result") controller.abort();
    }
    expect(steps.at(-1)).toMatchObject({ type: "error", message: expect.stringMatching(/cancelled/) });
    expect((await store.getRun(run.id))!.status).toBe("cancelled");
  });

  it("maps upstream model errors to a safe message", async () => {
    const failing: AgentModel = {
      provider: "bedrock",
      modelId: "x",
      next: async () => {
        throw Object.assign(new Error("denied"), { name: "AccessDeniedException" });
      },
    };
    const { runner } = await setup({ model: failing });
    const steps = await collect(runner.execute(await runner.createRun("T-1001")));
    expect(steps.at(-1)).toMatchObject({ type: "error", message: expect.stringMatching(/model access/) });
  });
});

describe("run lifecycle", () => {
  it("rejects unknown tickets and runs", async () => {
    const { runner } = await setup();
    await expect(runner.createRun("T-9999")).rejects.toThrow(TicketNotFoundError);
    await expect(runner.decide("run_nope", { approve: true })).rejects.toThrow(RunNotFoundError);
  });

  it("allows only one active run per ticket", async () => {
    const { runner } = await setup();
    const run = await runner.createRun("T-1001");
    await expect(runner.createRun("T-1001")).rejects.toThrow(RunConflictError);
    await collect(runner.execute(run)); // now awaiting approval: still active
    await expect(runner.createRun("T-1001")).rejects.toThrow(/waiting for approval/);
  });

  it("guards against concurrent starts of the same ticket", async () => {
    const { runner } = await setup();
    const results = await Promise.allSettled([runner.createRun("T-1003"), runner.createRun("T-1003")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("refuses a decision on a run that is not paused", async () => {
    const { runner } = await setup();
    const run = await runner.createRun("T-1008");
    await collect(runner.execute(run));
    await expect(runner.decide(run.id, { approve: true })).rejects.toThrow(/not waiting for approval/);
  });

  it("allows re-running a ticket after the previous run finished", async () => {
    const { runner, store } = await setup();
    await collect(runner.execute(await runner.createRun("T-1008")));
    await collect(runner.execute(await runner.createRun("T-1008")));
    expect(await store.listRuns("T-1008")).toHaveLength(2);
  });
});
