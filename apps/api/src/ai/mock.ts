import type { AgentMessage, ToolCall, ToolResult } from "../domain/types.js";
import { parseTicketMessage, type TicketData } from "../agent/prompt.js";
import type { AgentModel, ModelRequest, ModelTurn } from "./types.js";

/**
 * Deterministic, rule-based stand-in for an LLM. It reads the ticket and the tool results so far
 * and emits the same kind of tool calls a real model would, so the whole app (and every test)
 * works offline. It is stateless: everything it needs is in the conversation, which is what makes
 * pause/resume after human approval work the same way as with Bedrock.
 */

interface Rule {
  pattern: RegExp;
  tag: string;
  query?: string;
}

const RULES: Rule[] = [
  { pattern: /charged twice|double charge|duplicate charge/, tag: "duplicate-charge", query: "duplicate charge refund" },
  { pattern: /refund/, tag: "refund", query: "refund policy annual plans" },
  { pattern: /\b500\b|outage|\bdown\b/, tag: "outage", query: "HTTP 500 errors incident" },
  { pattern: /2fa|two-factor/, tag: "2fa", query: "lost 2FA device" },
  { pattern: /locked out|can't log in|cannot log in/, tag: "login" },
  { pattern: /invoice/, tag: "invoices", query: "download invoices" },
  { pattern: /gdpr|data export|personal data/, tag: "gdpr", query: "GDPR data export deletion" },
  { pattern: /webhook/, tag: "webhook", query: "webhooks not firing" },
  { pattern: /feature request|any plans/, tag: "feature-request", query: "feature requests priorities" },
  { pattern: /\bsso\b|okta|saml/, tag: "sso", query: "SSO SAML setup" },
  { pattern: /upgrad|downgrad|prorat/, tag: "plan-change", query: "upgrade prorated plan change" },
  { pattern: /cancel/, tag: "cancellation", query: "cancel subscription" },
  { pattern: /slow/, tag: "performance", query: "slow dashboard" },
  { pattern: /\bapi\b/, tag: "api" },
  { pattern: /annual/, tag: "annual-plan" },
];

type Category = "billing" | "technical" | "account" | "general";
type Priority = "low" | "medium" | "high" | "urgent";

export interface TicketAnalysis {
  category: Category;
  basePriority: Priority;
  tags: string[];
  query: string;
  wantsRefund: boolean;
  amount: number | null;
}

export function analyseTicket(ticket: Pick<TicketData, "subject" | "body">): TicketAnalysis {
  const text = `${ticket.subject}\n${ticket.body}`.toLowerCase();
  const matched = RULES.filter((r) => r.pattern.test(text));

  let category: Category;
  if (/feature request|any plans/.test(text)) category = "general";
  else if (/2fa|two-factor|password|log ?in|locked out|\bsso\b|okta|gdpr|privacy|data export/.test(text)) category = "account";
  else if (/\bapi\b|\b5\d\d\b|error|webhook|bug|slow|integration|endpoint/.test(text)) category = "technical";
  else if (/refund|charge|invoice|billing|subscription|cancel|upgrad|prorat|payment|plan/.test(text)) category = "billing";
  else category = "general";

  let basePriority: Priority = "medium";
  if (/urgent|outage|production|\bdown\b|data loss|security incident/.test(text)) basePriority = "urgent";
  else if (/charged twice|duplicate|locked out|can't log in|refund|blocked/.test(text)) basePriority = "high";
  else if (/feature request|question|how do i|where can i|any plans/.test(text)) basePriority = "low";

  const amountMatch = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(ticket.body);
  return {
    category,
    basePriority,
    tags: matched.map((r) => r.tag).slice(0, 3),
    query: matched.find((r) => r.query)?.query ?? ticket.subject,
    wantsRefund: /refund/.test(text),
    amount: amountMatch ? Number(amountMatch[1]!.replace(/,/g, "")) : null,
  };
}

const BUMP: Record<Priority, Priority> = { low: "medium", medium: "high", high: "urgent", urgent: "urgent" };
const TEAM: Record<Category, "billing" | "technical" | "account"> = {
  billing: "billing",
  technical: "technical",
  account: "account",
  general: "account",
};

interface CustomerInfo {
  name: string;
  plan: string;
}

type RefundOutcome = "approved" | "rejected" | "blocked" | null;

/** Everything the planner has learned from the conversation so far. */
function readHistory(messages: AgentMessage[]) {
  const results: ToolResult[] = messages.flatMap((m) => (m.role === "tool" ? m.results : []));
  const called = new Set(messages.flatMap((m) => (m.role === "assistant" ? m.toolCalls.map((c) => c.name) : [])));
  const lookup = results.find((r) => r.name === "lookup_customer")?.output as
    | { found: boolean; customer?: CustomerInfo }
    | undefined;
  const kb = results.find((r) => r.name === "search_knowledge_base")?.output as
    | { results?: { title: string }[] }
    | undefined;
  const refund = results.find((r) => r.name === "issue_refund");
  let refundOutcome: RefundOutcome = null;
  if (refund) {
    const status = (refund.output as { status?: string } | null)?.status;
    refundOutcome = refund.ok ? "approved" : status === "rejected" ? "rejected" : "blocked";
  }
  return {
    called,
    customer: lookup?.found ? (lookup.customer ?? null) : null,
    kbTitles: kb?.results?.map((r) => r.title) ?? [],
    refundOutcome,
    turns: messages.filter((m) => m.role === "assistant").length,
  };
}

let callCounter = 0;
const call = (name: string, input: unknown): ToolCall => ({ id: `mock_${++callCounter}_${name}`, name, input });

export function planNextTurn(messages: AgentMessage[]): Omit<ModelTurn, "usage"> {
  const first = messages[0];
  const ticket = first?.role === "user" ? parseTicketMessage(first.text) : null;
  if (!ticket) return { text: "I could not find a ticket in the request, so there is nothing to triage.", toolCalls: [] };

  const a = analyseTicket(ticket);
  const h = readHistory(messages);
  const enterprise = h.customer?.plan === "enterprise";
  const priority = enterprise && a.category !== "general" ? BUMP[a.basePriority] : a.basePriority;
  const team = TEAM[a.category];
  const firstName = (h.customer?.name ?? ticket.fromName).split(" ")[0] ?? "there";

  // Safety net: never loop. A real model is bounded by AGENT_MAX_STEPS in the runner.
  if (h.turns >= 6) return { text: "Stopping: triage steps are complete.", toolCalls: [] };

  if (!h.called.has("lookup_customer")) {
    return {
      text: `New ${a.category} ticket from ${ticket.from}. I'll check who the customer is and what our policy says before acting.`,
      toolCalls: [call("lookup_customer", { email: ticket.from }), call("search_knowledge_base", { query: a.query })],
    };
  }

  if (!h.called.has("classify_ticket")) {
    const who = h.customer ? `${h.customer.name} is on the ${h.customer.plan} plan` : `${ticket.from} is not in the CRM`;
    const policy = h.kbTitles[0] ? ` The most relevant policy is "${h.kbTitles[0]}".` : "";
    const bumped = priority !== a.basePriority ? " Enterprise customers are bumped one priority level." : "";
    const toolCalls = [
      call("classify_ticket", {
        category: a.category,
        priority,
        rationale: `${capitalise(a.category)} issue; ${priority} priority per the support SLA guidelines.${bumped}`,
      }),
    ];
    if (a.tags.length) toolCalls.push(call("add_tags", { tags: a.tags }));
    toolCalls.push(call("assign_ticket", { team, reason: `${capitalise(team)} team owns ${a.category} tickets.` }));
    return { text: `${who}.${policy}${bumped} Classifying as ${a.category}/${priority} and routing to ${team}.`, toolCalls };
  }

  if (a.wantsRefund && a.amount !== null && h.customer && !h.called.has("issue_refund")) {
    return {
      text: `The customer asks for a refund of $${a.amount.toFixed(2)}. I'll request it; refunds always need human approval.`,
      toolCalls: [
        call("issue_refund", {
          amount: a.amount,
          reason: a.tags.includes("duplicate-charge") ? "Duplicate charge for the same billing period" : `Customer request: ${ticket.subject}`,
        }),
      ],
    };
  }

  if (!h.called.has("draft_reply")) {
    const toolCalls: ToolCall[] = [];
    const task = followupTask(a, priority, h.refundOutcome, ticket);
    if (task) toolCalls.push(call("create_followup_task", task));
    toolCalls.push(call("draft_reply", { body: draftReply(a, firstName, h.refundOutcome, h.kbTitles) }));
    return {
      text: task ? `Creating a follow-up task ("${task.title}") and drafting the reply.` : "Drafting the reply for a human to review.",
      toolCalls,
    };
  }

  const refundNote =
    h.refundOutcome === "approved"
      ? " Refund approved and issued."
      : h.refundOutcome
        ? ` Refund ${h.refundOutcome}; escalated to billing.`
        : "";
  return {
    text: `Triaged ${ticket.id} as ${a.category}/${priority}, assigned to ${team}.${refundNote} Draft reply is ready for review.`,
    toolCalls: [],
  };
}

function followupTask(
  a: TicketAnalysis,
  priority: Priority,
  refund: RefundOutcome,
  ticket: TicketData,
): { title: string; team: "billing" | "technical" | "account"; dueInDays: number } | null {
  if (refund === "blocked" || refund === "rejected")
    return { title: `Billing lead: review refund request on ${ticket.id}`, team: "billing", dueInDays: 1 };
  if (a.tags.includes("outage") || (priority === "urgent" && a.category === "technical"))
    return { title: `Page on-call: production errors reported in ${ticket.id}`, team: "technical", dueInDays: 0 };
  if (a.tags.includes("gdpr")) return { title: `Complete GDPR export and deletion for ${ticket.id} (30-day deadline)`, team: "account", dueInDays: 30 };
  if (a.tags.includes("2fa")) return { title: `Verify identity and process 2FA reset for ${ticket.from}`, team: "account", dueInDays: 1 };
  if (a.tags.includes("sso")) return { title: `Schedule SAML SSO setup call for ${ticket.id}`, team: "account", dueInDays: 3 };
  return null;
}

function draftReply(a: TicketAnalysis, name: string, refund: RefundOutcome, kbTitles: string[]): string {
  const hi = `Hi ${name},\n\n`;
  const bye = "\n\nBest regards,\nThe Support Team";
  let middle: string;
  if (refund === "approved") {
    middle = `I'm sorry about the duplicate charge. We've refunded $${a.amount?.toFixed(2)} to your original payment method. It should appear on your statement within 5-10 business days.`;
  } else if (refund === "blocked" || refund === "rejected") {
    middle =
      "Thanks for getting in touch about this charge. I've passed your request to our billing team lead, who reviews refunds of this kind personally. " +
      "You'll hear back from them within one business day.";
  } else if (a.tags.includes("outage")) {
    middle =
      "Thank you for the details and the request ID. I've escalated this to our on-call engineering team as an urgent incident. " +
      "We'll send you an update within the hour, and sooner if we have a fix.";
  } else if (a.tags.includes("2fa")) {
    middle =
      "Sorry you're locked out. If you saved backup codes when you set up two-factor authentication, you can use one to sign in now. " +
      "If not, we'll verify your identity by email and reset 2FA; for your security this includes a 24-hour hold before you can enrol your new phone.";
  } else if (a.tags.includes("invoices")) {
    middle =
      "You can download PDF invoices for the last 24 months under Settings > Billing > Invoice history. " +
      "You can also add your accountant's email there to receive future invoices automatically.";
  } else if (a.tags.includes("gdpr")) {
    middle =
      "We can help with this. As the account owner you can submit a data subject request; we'll deliver the export within 30 days (usually within 5 business days). " +
      "Once you've received it, please confirm the deletion in writing, as it can't be undone.";
  } else if (a.tags.includes("webhook")) {
    middle =
      "Please check Settings > Developers > Webhooks: endpoints that fail 20 times in a row are disabled automatically. " +
      "If yours shows as disabled, make sure it responds with a 2xx status within 10 seconds over HTTPS, re-enable it and use \"Send test event\" to confirm.";
  } else if (a.tags.includes("feature-request")) {
    middle = "Thanks for the suggestion! I've shared it with our product team. We can't promise a date yet, but requests like this directly shape our roadmap.";
  } else if (a.tags.includes("plan-change")) {
    middle = "Upgrades take effect immediately and are prorated, so you only pay the difference for the rest of the current billing period.";
  } else if (a.tags.includes("sso")) {
    middle =
      "SAML SSO with Okta is included in your Enterprise plan. Please send us your Okta IdP metadata URL and our account team will schedule a setup call; it usually takes about one business day. " +
      "SCIM provisioning can also onboard your 40 users automatically.";
  } else {
    const ref = kbTitles[0] ? ` Our "${kbTitles[0]}" guide covers this topic.` : "";
    middle = `Thanks for reaching out. Our team is looking into this and will follow up shortly.${ref}`;
  }
  return `${hi}${middle}${bye}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });
}

export class MockPlanner implements AgentModel {
  readonly provider = "mock" as const;
  readonly modelId = "mock-planner";

  /** @param delayMs artificial "thinking" time per turn so the live timeline is watchable in the UI. */
  constructor(private readonly delayMs = 0) {}

  async next(req: ModelRequest, signal?: AbortSignal): Promise<ModelTurn> {
    await delay(this.delayMs, signal);
    signal?.throwIfAborted();
    return { ...planNextTurn(req.messages), usage: { inputTokens: 0, outputTokens: 0 } };
  }
}
