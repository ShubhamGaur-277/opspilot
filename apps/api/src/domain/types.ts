/** Core support-desk domain: tickets, CRM customers, follow-up tasks, refunds and agent runs. */

export const TICKET_STATUSES = ["new", "needs_approval", "triaged", "resolved"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const CATEGORIES = ["billing", "technical", "account", "general"] as const;
export type Category = (typeof CATEGORIES)[number];

export const TEAMS = ["billing", "technical", "account"] as const;
export type Team = (typeof TEAMS)[number];

export const PLANS = ["free", "starter", "pro", "enterprise"] as const;
export type Plan = (typeof PLANS)[number];

export interface Ticket {
  id: string;
  /** Customer email address. */
  from: string;
  fromName: string;
  subject: string;
  body: string;
  status: TicketStatus;
  /** null until the ticket has been classified. */
  priority: Priority | null;
  category: Category | null;
  /** Team the ticket is routed to; null while unassigned. */
  assignee: Team | null;
  tags: string[];
  /** Reply drafted by the agent for a human to review and send. Never sent automatically. */
  draftReply: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  company: string;
  plan: Plan;
  /** Monthly recurring revenue in USD. */
  mrr: number;
  customerSince: string;
  notes: string;
}

export interface FollowupTask {
  id: string;
  ticketId: string;
  title: string;
  team: Team;
  dueDate: string;
  createdBy: "agent" | "human";
  createdAt: string;
}

export interface Refund {
  id: string;
  ticketId: string;
  customerEmail: string;
  amount: number;
  currency: "USD";
  reason: string;
  approvedBy: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Agent runs
// ---------------------------------------------------------------------------

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  output: unknown;
}

/** Provider-neutral conversation; each AI provider maps it to its own wire format. */
export type AgentMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[] }
  | { role: "tool"; results: ToolResult[] };

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** One entry in a run's timeline. Also the payload of each SSE event (`event: <type>`). */
export type StepPayload =
  | { type: "thought"; text: string }
  | { type: "tool_call"; toolCallId: string; tool: string; input: unknown }
  | { type: "tool_result"; toolCallId: string; tool: string; ok: boolean; output: unknown; durationMs: number }
  | { type: "awaiting_approval"; toolCallId: string; tool: string; input: unknown; reason: string }
  | { type: "approval"; toolCallId: string; tool: string; decision: "approved" | "rejected"; note: string | null }
  | { type: "done"; summary: string; reply: string | null }
  | { type: "error"; message: string };

export type Step = StepPayload & { seq: number; at: string };

export type StepType = StepPayload["type"];

export const RUN_STATUSES = ["running", "awaiting_approval", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** A risky tool call that is waiting for a human decision. */
export interface PendingApproval {
  call: ToolCall;
  reason: string;
  /** Tool calls from the same model turn that come after the paused one. */
  deferred: ToolCall[];
  /** Results already produced earlier in the same model turn. */
  results: ToolResult[];
  decision?: { approved: boolean; note: string | null; decidedAt: string };
}

export interface Run {
  id: string;
  ticketId: string;
  status: RunStatus;
  provider: string;
  model: string;
  /** Number of model turns used so far (bounded by AGENT_MAX_STEPS). */
  modelTurns: number;
  usage: Usage;
  steps: Step[];
  /** Full conversation, kept so a paused run can resume after a restart. */
  messages: AgentMessage[];
  pending: PendingApproval | null;
  startedAt: string;
  finishedAt: string | null;
}

/** A run without its raw conversation, as returned by the API. */
export type RunSummary = Omit<Run, "messages">;
