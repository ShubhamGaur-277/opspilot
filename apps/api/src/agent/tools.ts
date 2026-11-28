import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ToolSpec } from "../ai/types.js";
import { CATEGORIES, PRIORITIES, TEAMS, type Ticket } from "../domain/types.js";
import type { KnowledgeBase } from "../kb/index.js";
import type { SupportStore } from "../store/types.js";

export interface ToolContext {
  store: SupportStore;
  kb: KnowledgeBase;
  /** The ticket being worked on, re-read before every tool call. */
  ticket: Ticket;
  refundLimitUsd: number;
  now: () => Date;
}

/** A tool failure the model should see (and may recover from), as opposed to a bug. */
export class ToolError extends Error {}

export interface AgentTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  /**
   * Present on risky tools. The agent never executes these directly: it checks policy, then pauses
   * the run until a human approves. `policyCheck` returns a reason to block outright (no approval possible).
   */
  approval?: {
    summary(input: z.infer<S>): string;
    policyCheck(input: z.infer<S>, ctx: ToolContext): Promise<string | null>;
  };
  run(input: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

function defineTool<S extends z.ZodType>(tool: AgentTool<S>): AgentTool {
  return tool as unknown as AgentTool;
}

const tag = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,29}$/, "Tags are lowercase words or kebab-case, 2-30 characters");

export const TOOLS: AgentTool[] = [
  defineTool({
    name: "lookup_customer",
    description: "Look up a customer in the CRM by email address. Returns plan, MRR, account notes and ticket history.",
    input: z.object({ email: z.email().describe("Customer email address, usually the ticket sender") }),
    async run({ email }, { store }) {
      const customer = await store.getCustomerByEmail(email);
      if (!customer) return { found: false, message: `No CRM record for ${email}. Treat as a prospect or unknown sender.` };
      const tickets = (await store.listTickets()).filter((t) => t.from.toLowerCase() === customer.email.toLowerCase());
      return {
        found: true,
        customer,
        ticketHistory: { total: tickets.length, open: tickets.filter((t) => t.status !== "resolved").length },
      };
    },
  }),

  defineTool({
    name: "search_knowledge_base",
    description: "Search internal support policies and how-to articles. Use it before answering or taking any action.",
    input: z.object({ query: z.string().trim().min(3).max(200).describe("Keywords describing the problem") }),
    async run({ query }, { kb }) {
      const results = kb.search(query, 3);
      return { results, note: results.length ? undefined : "No matching articles." };
    },
  }),

  defineTool({
    name: "classify_ticket",
    description: "Set the ticket's category and priority, following the support priority guidelines.",
    input: z.object({
      category: z.enum(CATEGORIES),
      priority: z.enum(PRIORITIES),
      rationale: z.string().trim().min(3).max(300).describe("One sentence explaining the choice"),
    }),
    async run({ category, priority, rationale }, { store, ticket }) {
      const t = await store.updateTicket(ticket.id, { category, priority });
      return { ticketId: t.id, category: t.category, priority: t.priority, rationale };
    },
  }),

  defineTool({
    name: "add_tags",
    description: "Add short lowercase tags to the ticket (e.g. duplicate-charge, outage, 2fa). Existing tags are kept.",
    input: z.object({ tags: z.array(tag).min(1).max(5) }),
    async run({ tags }, { store, ticket }) {
      const merged = [...new Set([...ticket.tags, ...tags])];
      const t = await store.updateTicket(ticket.id, { tags: merged });
      return { tags: t.tags };
    },
  }),

  defineTool({
    name: "assign_ticket",
    description: "Route the ticket to a team: billing (charges, refunds, invoices), technical (API, bugs, performance) or account (login, SSO, privacy, general).",
    input: z.object({ team: z.enum(TEAMS), reason: z.string().trim().min(3).max(300) }),
    async run({ team, reason }, { store, ticket }) {
      const t = await store.updateTicket(ticket.id, { assignee: team });
      return { assignee: t.assignee, reason };
    },
  }),

  defineTool({
    name: "create_followup_task",
    description: "Create an internal follow-up task for a team, e.g. to page on-call, verify identity or track a legal deadline.",
    input: z.object({
      title: z.string().trim().min(5).max(120),
      team: z.enum(TEAMS),
      dueInDays: z.number().int().min(0).max(30).describe("0 = today"),
    }),
    async run({ title, team, dueInDays }, { store, ticket, now }) {
      const created = now();
      const task = {
        id: `TASK-${randomUUID().slice(0, 8)}`,
        ticketId: ticket.id,
        title,
        team,
        dueDate: new Date(created.getTime() + dueInDays * 86_400_000).toISOString().slice(0, 10),
        createdBy: "agent" as const,
        createdAt: created.toISOString(),
      };
      await store.addTask(task);
      return { task };
    },
  }),

  defineTool({
    name: "issue_refund",
    description:
      "Request a refund to the customer's original payment method. RISKY: a human must approve it before money moves, " +
      "and refunds above the configured limit are always blocked. Only use when the knowledge base policy allows it.",
    input: z.object({
      amount: z.number().positive().max(1_000_000).describe("Amount in USD"),
      reason: z.string().trim().min(5).max(300),
    }),
    approval: {
      summary: ({ amount, reason }) => `Refund ${formatUsd(amount)} to the customer: ${reason}`,
      async policyCheck({ amount }, { store, ticket, refundLimitUsd }) {
        if (amount > refundLimitUsd) {
          return `Refunds above ${formatUsd(refundLimitUsd)} cannot be issued by the agent. Escalate to the billing team lead.`;
        }
        if ((await store.listRefunds(ticket.id)).length > 0) return "A refund was already issued for this ticket.";
        if (!(await store.getCustomerByEmail(ticket.from))) return "The sender is not a known customer, so no refund can be issued.";
        return null;
      },
    },
    async run({ amount, reason }, { store, ticket, now }) {
      const refund = {
        id: `RF-${randomUUID().slice(0, 8)}`,
        ticketId: ticket.id,
        customerEmail: ticket.from,
        amount,
        currency: "USD" as const,
        reason,
        approvedBy: "human reviewer",
        createdAt: now().toISOString(),
      };
      await store.addRefund(refund);
      return { refund, message: "Refund issued. It takes 5-10 business days to reach the card." };
    },
  }),

  defineTool({
    name: "draft_reply",
    description: "Save a draft reply to the customer. A human reviews and sends it; nothing is emailed automatically.",
    input: z.object({ body: z.string().trim().min(20).max(4000) }),
    async run({ body }, { store, ticket }) {
      await store.updateTicket(ticket.id, { draftReply: body });
      return { saved: true, characters: body.length };
    },
  }),
];

/** The allowlist: the model can only ever invoke tools registered here. */
export const TOOL_REGISTRY: ReadonlyMap<string, AgentTool> = new Map(TOOLS.map((t) => [t.name, t]));

export function toolSpecs(tools: AgentTool[] = TOOLS): ToolSpec[] {
  return tools.map((t) => {
    const { $schema: _ignored, ...schema } = z.toJSONSchema(t.input) as Record<string, unknown>;
    return { name: t.name, description: t.description, inputSchema: schema };
  });
}

export function formatUsd(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
