import { describe, expect, it } from "vitest";
import { TOOL_REGISTRY, toolSpecs, type ToolContext } from "../src/agent/tools.js";
import { setup } from "./helpers.js";

async function ctx(ticketId = "T-1001"): Promise<ToolContext> {
  const { store, kb } = await setup();
  return { store, kb, ticket: (await store.getTicket(ticketId))!, refundLimitUsd: 200, now: () => new Date("2026-11-28T12:00:00Z") };
}

function tool(name: string) {
  const t = TOOL_REGISTRY.get(name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
}

/** Validate like the agent loop does, then run. */
async function call(name: string, input: unknown, c: ToolContext) {
  return tool(name).run(tool(name).input.parse(input), c);
}

describe("tool registry", () => {
  it("exposes exactly the allowlisted tools with JSON schemas", () => {
    const specs = toolSpecs();
    expect(specs.map((s) => s.name)).toEqual([
      "lookup_customer",
      "search_knowledge_base",
      "classify_ticket",
      "add_tags",
      "assign_ticket",
      "create_followup_task",
      "issue_refund",
      "draft_reply",
    ]);
    const refund = specs.find((s) => s.name === "issue_refund")!;
    expect(refund.inputSchema).toMatchObject({ type: "object", required: ["amount", "reason"] });
    expect(refund.inputSchema).not.toHaveProperty("$schema");
  });

  it("marks only issue_refund as requiring approval", () => {
    expect([...TOOL_REGISTRY.values()].filter((t) => t.approval).map((t) => t.name)).toEqual(["issue_refund"]);
  });
});

describe("tools", () => {
  it("lookup_customer finds a CRM record case-insensitively", async () => {
    const out = (await call("lookup_customer", { email: "MAYA.CHEN@example.com" }, await ctx())) as any;
    expect(out.found).toBe(true);
    expect(out.customer).toMatchObject({ name: "Maya Chen", plan: "pro" });
    expect(out.ticketHistory.total).toBe(2);
  });

  it("lookup_customer reports unknown senders", async () => {
    const out = (await call("lookup_customer", { email: "nobody@example.com" }, await ctx())) as any;
    expect(out.found).toBe(false);
  });

  it("lookup_customer rejects a malformed email", () => {
    expect(tool("lookup_customer").input.safeParse({ email: "not-an-email" }).success).toBe(false);
  });

  it("search_knowledge_base returns ranked articles", async () => {
    const out = (await call("search_knowledge_base", { query: "duplicate charge refund" }, await ctx())) as any;
    expect(out.results[0].id).toBe("refund-policy");
    expect(out.results.length).toBeLessThanOrEqual(3);
  });

  it("classify_ticket updates category and priority", async () => {
    const c = await ctx();
    await call("classify_ticket", { category: "billing", priority: "high", rationale: "Duplicate charge" }, c);
    expect(await c.store.getTicket("T-1001")).toMatchObject({ category: "billing", priority: "high" });
  });

  it("classify_ticket rejects unknown categories", () => {
    expect(tool("classify_ticket").input.safeParse({ category: "spam", priority: "high", rationale: "x x x" }).success).toBe(false);
  });

  it("add_tags merges without duplicates and validates the format", async () => {
    const c = await ctx();
    await call("add_tags", { tags: ["refund", "billing"] }, c);
    c.ticket = (await c.store.getTicket("T-1001"))!;
    const out = (await call("add_tags", { tags: ["refund", "vip"] }, c)) as any;
    expect(out.tags).toEqual(["refund", "billing", "vip"]);
    expect(tool("add_tags").input.safeParse({ tags: ["Not A Tag!"] }).success).toBe(false);
    expect(tool("add_tags").input.safeParse({ tags: [] }).success).toBe(false);
  });

  it("assign_ticket only accepts known teams", async () => {
    const c = await ctx();
    await call("assign_ticket", { team: "technical", reason: "API errors" }, c);
    expect((await c.store.getTicket("T-1001"))!.assignee).toBe("technical");
    expect(tool("assign_ticket").input.safeParse({ team: "legal", reason: "because" }).success).toBe(false);
  });

  it("create_followup_task computes the due date", async () => {
    const c = await ctx();
    await call("create_followup_task", { title: "Call the customer", team: "billing", dueInDays: 2 }, c);
    const [task] = await c.store.listTasks("T-1001");
    expect(task).toMatchObject({ title: "Call the customer", team: "billing", dueDate: "2026-11-30", createdBy: "agent" });
  });

  it("draft_reply saves a draft but sends nothing", async () => {
    const c = await ctx();
    const out = await call("draft_reply", { body: "Hi Maya, we have refunded the duplicate charge." }, c);
    expect(out).toMatchObject({ saved: true });
    expect((await c.store.getTicket("T-1001"))!.draftReply).toMatch(/^Hi Maya/);
  });
});

describe("issue_refund policy", () => {
  const refund = () => tool("issue_refund");

  it("allows a refund within the limit for a known customer", async () => {
    expect(await refund().approval!.policyCheck({ amount: 49, reason: "Duplicate charge" }, await ctx())).toBeNull();
  });

  it("blocks refunds above the configured limit", async () => {
    const reason = await refund().approval!.policyCheck({ amount: 200.01, reason: "Annual plan" }, await ctx());
    expect(reason).toMatch(/above \$200\.00/);
  });

  it("blocks a second refund on the same ticket", async () => {
    const c = await ctx();
    await refund().run({ amount: 10, reason: "First refund" }, c);
    expect(await refund().approval!.policyCheck({ amount: 10, reason: "Again please" }, c)).toMatch(/already issued/);
  });

  it("blocks refunds for senders who are not customers", async () => {
    const c = await ctx("T-1009");
    expect(await refund().approval!.policyCheck({ amount: 5, reason: "Goodwill" }, c)).toMatch(/not a known customer/);
  });

  it("rejects non-positive amounts at validation", () => {
    expect(refund().input.safeParse({ amount: -5, reason: "Negative" }).success).toBe(false);
    expect(refund().input.safeParse({ amount: 0, reason: "Zero amount" }).success).toBe(false);
  });
});
