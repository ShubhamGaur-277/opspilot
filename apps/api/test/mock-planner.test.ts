import { describe, expect, it } from "vitest";
import { buildTicketMessage } from "../src/agent/prompt.js";
import { analyseTicket, MockPlanner, planNextTurn } from "../src/ai/mock.js";
import type { AgentMessage, ToolCall, ToolResult } from "../src/domain/types.js";
import { seedTickets } from "../src/store/seed.js";

const tickets = Object.fromEntries(seedTickets().map((t) => [t.id, t]));
const start = (id: string): AgentMessage[] => [{ role: "user", text: buildTicketMessage(tickets[id]!) }];

/** Feed canned tool results back to the planner, like the agent loop would. */
function respond(messages: AgentMessage[], outputs: Record<string, { ok?: boolean; output: unknown }>): AgentMessage[] {
  const turn = planNextTurn(messages);
  const results: ToolResult[] = turn.toolCalls.map((c: ToolCall) => ({
    toolCallId: c.id,
    name: c.name,
    ok: outputs[c.name]?.ok ?? true,
    output: outputs[c.name]?.output ?? {},
  }));
  return [...messages, { role: "assistant", text: turn.text, toolCalls: turn.toolCalls }, { role: "tool", results }];
}

const names = (turn: { toolCalls: ToolCall[] }) => turn.toolCalls.map((c) => c.name);

describe("analyseTicket", () => {
  it.each([
    ["T-1001", "billing", "high", ["duplicate-charge", "refund"]],
    ["T-1002", "technical", "urgent", ["outage", "api"]],
    ["T-1003", "account", "high", ["2fa", "login"]],
    ["T-1005", "billing", "low", ["invoices"]],
    ["T-1006", "account", "medium", ["gdpr"]],
    ["T-1007", "technical", "medium", ["webhook"]],
    ["T-1008", "general", "low", ["feature-request"]],
    ["T-1012", "account", "medium", ["sso"]],
  ])("classifies %s as %s/%s", (id, category, priority, tags) => {
    const a = analyseTicket(tickets[id]!);
    expect(a.category).toBe(category);
    expect(a.basePriority).toBe(priority);
    expect(a.tags).toEqual(tags);
  });

  it("extracts refund amounts, including thousands separators", () => {
    expect(analyseTicket(tickets["T-1001"]!)).toMatchObject({ wantsRefund: true, amount: 49 });
    expect(analyseTicket(tickets["T-1004"]!)).toMatchObject({ wantsRefund: true, amount: 1188 });
    expect(analyseTicket(tickets["T-1005"]!)).toMatchObject({ wantsRefund: false, amount: null });
  });
});

describe("planNextTurn", () => {
  it("starts by looking up the customer and searching the knowledge base in one turn", () => {
    const turn = planNextTurn(start("T-1001"));
    expect(names(turn)).toEqual(["lookup_customer", "search_knowledge_base"]);
    expect(turn.toolCalls[0]!.input).toEqual({ email: "maya.chen@example.com" });
    expect(turn.text).toMatch(/billing ticket/);
  });

  it("then classifies, tags and assigns", () => {
    const msgs = respond(start("T-1001"), {
      lookup_customer: { output: { found: true, customer: { name: "Maya Chen", plan: "pro" } } },
      search_knowledge_base: { output: { results: [{ title: "Refund policy" }] } },
    });
    const turn = planNextTurn(msgs);
    expect(names(turn)).toEqual(["classify_ticket", "add_tags", "assign_ticket"]);
    expect(turn.toolCalls[0]!.input).toMatchObject({ category: "billing", priority: "high" });
    expect(turn.text).toMatch(/Refund policy/);
  });

  it("bumps priority one level for enterprise customers", () => {
    const msgs = respond(start("T-1006"), {
      lookup_customer: { output: { found: true, customer: { name: "Aisha Rahman", plan: "enterprise" } } },
    });
    expect(planNextTurn(msgs).toolCalls[0]!.input).toMatchObject({ priority: "high" });
  });

  it("requests a refund for a known customer, then drafts a confirmation once approved", () => {
    let msgs = respond(start("T-1001"), {
      lookup_customer: { output: { found: true, customer: { name: "Maya Chen", plan: "pro" } } },
    });
    msgs = respond(msgs, {});
    const refundTurn = planNextTurn(msgs);
    expect(names(refundTurn)).toEqual(["issue_refund"]);
    expect(refundTurn.toolCalls[0]!.input).toMatchObject({ amount: 49 });

    msgs = respond(msgs, { issue_refund: { ok: true, output: { refund: { id: "RF-1" } } } });
    const replyTurn = planNextTurn(msgs);
    expect(names(replyTurn)).toEqual(["draft_reply"]);
    expect((replyTurn.toolCalls[0]!.input as { body: string }).body).toMatch(/refunded \$49\.00/);

    msgs = respond(msgs, {});
    const final = planNextTurn(msgs);
    expect(final.toolCalls).toEqual([]);
    expect(final.text).toMatch(/Refund approved/);
  });

  it("escalates to the billing lead when the refund is blocked", () => {
    let msgs = respond(start("T-1004"), {
      lookup_customer: { output: { found: true, customer: { name: "Rafael Santos", plan: "pro" } } },
    });
    msgs = respond(msgs, {});
    msgs = respond(msgs, { issue_refund: { ok: false, output: { status: "blocked", error: "over limit" } } });
    const turn = planNextTurn(msgs);
    expect(names(turn)).toEqual(["create_followup_task", "draft_reply"]);
    expect(turn.toolCalls[0]!.input).toMatchObject({ team: "billing" });
    expect((turn.toolCalls[1]!.input as { body: string }).body).not.toMatch(/refunded/);
  });

  it("never requests a refund for an unknown sender", () => {
    let msgs = respond(start("T-1009"), { lookup_customer: { output: { found: false } } });
    msgs = respond(msgs, {});
    expect(names(planNextTurn(msgs))).toEqual(["draft_reply"]);
  });

  it("pages on-call for outages", () => {
    let msgs = respond(start("T-1002"), {
      lookup_customer: { output: { found: true, customer: { name: "Daniel Okafor", plan: "enterprise" } } },
    });
    msgs = respond(msgs, {});
    const turn = planNextTurn(msgs);
    expect(turn.toolCalls[0]).toMatchObject({ name: "create_followup_task", input: { team: "technical", dueInDays: 0 } });
  });

  it("finishes immediately if there is no ticket in the conversation", () => {
    expect(planNextTurn([{ role: "user", text: "hello" }]).toolCalls).toEqual([]);
  });
});

describe("MockPlanner", () => {
  it("reports zero token usage and honours abort signals", async () => {
    const turn = await new MockPlanner().next({ system: "", messages: start("T-1008"), tools: [] });
    expect(turn.usage).toEqual({ inputTokens: 0, outputTokens: 0 });

    const controller = new AbortController();
    const pending = new MockPlanner(1000).next({ system: "", messages: start("T-1008"), tools: [] }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeDefined();
  });
});
