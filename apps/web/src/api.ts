export type TicketStatus = "new" | "needs_approval" | "triaged" | "resolved";
export type Priority = "low" | "medium" | "high" | "urgent";
export type Team = "billing" | "technical" | "account";

export interface Ticket {
  id: string;
  from: string;
  fromName: string;
  subject: string;
  body: string;
  status: TicketStatus;
  priority: Priority | null;
  category: string | null;
  assignee: Team | null;
  tags: string[];
  draftReply: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  company: string;
  plan: string;
  mrr: number;
  customerSince: string;
  notes: string;
}

export interface FollowupTask {
  id: string;
  title: string;
  team: Team;
  dueDate: string;
}

export interface Refund {
  id: string;
  amount: number;
  currency: string;
  reason: string;
  approvedBy: string;
  createdAt: string;
}

export type StepPayload =
  | { type: "thought"; text: string }
  | { type: "tool_call"; toolCallId: string; tool: string; input: unknown }
  | { type: "tool_result"; toolCallId: string; tool: string; ok: boolean; output: unknown; durationMs: number }
  | { type: "awaiting_approval"; toolCallId: string; tool: string; input: unknown; reason: string }
  | { type: "approval"; toolCallId: string; tool: string; decision: "approved" | "rejected"; note: string | null }
  | { type: "done"; summary: string; reply: string | null }
  | { type: "error"; message: string };

export type Step = StepPayload & { seq: number; at: string };

export type RunStatus = "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";

export interface Run {
  id: string;
  ticketId: string;
  status: RunStatus;
  provider: string;
  model: string;
  modelTurns: number;
  usage: { inputTokens: number; outputTokens: number };
  steps: Step[];
  startedAt: string;
  finishedAt: string | null;
}

export interface TicketDetail {
  ticket: Ticket;
  customer: Customer | null;
  tasks: FollowupTask[];
  refunds: Refund[];
  runs: Run[];
}

export interface Health {
  ok: boolean;
  provider: string;
  model: string;
  maxSteps: number;
  refundLimitUsd: number;
  usage?: { day: string; tokens: number; limit: number };
}

export interface TicketFilter {
  status?: TicketStatus | "";
  priority?: Priority | "";
}

const BASE = import.meta.env.VITE_API_URL ?? "";

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return body.error ?? `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) throw new Error(await errorMessage(res));
  return res.json() as Promise<T>;
}

export const getHealth = () => getJson<Health>("/api/health");

export async function listTickets(filter: TicketFilter = {}): Promise<Ticket[]> {
  const params = new URLSearchParams();
  if (filter.status) params.set("status", filter.status);
  if (filter.priority) params.set("priority", filter.priority);
  const qs = params.toString();
  return (await getJson<{ tickets: Ticket[] }>(`/api/tickets${qs ? `?${qs}` : ""}`)).tickets;
}

export const getTicket = (id: string) => getJson<TicketDetail>(`/api/tickets/${encodeURIComponent(id)}`);

export const resetDemo = () => getJson<{ ok: boolean }>("/api/demo/reset", { method: "POST" });

export interface StreamHandlers {
  onRun(info: { runId: string; ticketId: string; provider: string; model: string; startedAt: string }): void;
  onStep(step: Step): void;
}

/** Starts the agent on a ticket and streams its steps. */
export function streamRun(ticketId: string, handlers: StreamHandlers, signal: AbortSignal): Promise<void> {
  return streamSse(`/api/tickets/${encodeURIComponent(ticketId)}/run`, undefined, handlers, signal);
}

/** Approves or rejects a paused action and streams the rest of the run. */
export function streamDecision(
  runId: string,
  decision: "approve" | "reject",
  note: string,
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  return streamSse(`/api/runs/${encodeURIComponent(runId)}/decision`, { decision, note: note || undefined }, handlers, signal);
}

/** POSTs and parses a server-sent event stream (EventSource only supports GET). */
async function streamSse(path: string, body: unknown, handlers: StreamHandlers, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(await errorMessage(res));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (!event || data === undefined) continue;
      const payload = JSON.parse(data);
      if (event === "run") handlers.onRun(payload);
      else handlers.onStep(payload as Step);
    }
  }
}
