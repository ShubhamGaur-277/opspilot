import type { Customer, Ticket } from "../domain/types.js";

/**
 * Demo data. All people and companies are fictional; emails use the reserved example.com domain.
 * Timestamps are relative to "now" so the inbox always looks fresh after a reset.
 */

function hoursAgo(now: Date, hours: number): string {
  return new Date(now.getTime() - hours * 3_600_000).toISOString();
}

export function seedCustomers(): Customer[] {
  return [
    {
      id: "C-001",
      name: "Maya Chen",
      email: "maya.chen@example.com",
      company: "Brightleaf Studio",
      plan: "pro",
      mrr: 49,
      customerSince: "2024-03-12",
      notes: "Long-time customer. Prefers email over calls.",
    },
    {
      id: "C-002",
      name: "Daniel Okafor",
      email: "daniel.okafor@example.com",
      company: "Northwind Logistics",
      plan: "enterprise",
      mrr: 2400,
      customerSince: "2023-01-05",
      notes: "Enterprise contract with 99.9% uptime SLA. Named CSM: Priya. Escalate outages immediately.",
    },
    {
      id: "C-003",
      name: "Sofia Rossi",
      email: "sofia.rossi@example.com",
      company: "Rossi Design Co",
      plan: "starter",
      mrr: 19,
      customerSince: "2025-06-20",
      notes: "Upgraded from free plan in June.",
    },
    {
      id: "C-004",
      name: "Liam Walsh",
      email: "liam.walsh@example.com",
      company: "Walsh & Partners",
      plan: "pro",
      mrr: 49,
      customerSince: "2024-11-02",
      notes: "Annual billing. Asked about invoices for accounting twice this year.",
    },
    {
      id: "C-005",
      name: "Aisha Rahman",
      email: "aisha.rahman@example.com",
      company: "Helix Health Analytics",
      plan: "enterprise",
      mrr: 3100,
      customerSince: "2022-09-14",
      notes: "Healthcare customer: strict data-handling requirements. Security questionnaire on file.",
    },
    {
      id: "C-006",
      name: "Tom Becker",
      email: "tom.becker@example.com",
      company: "Becker Bikes",
      plan: "starter",
      mrr: 19,
      customerSince: "2025-02-27",
      notes: "Small shop owner, not very technical.",
    },
    {
      id: "C-007",
      name: "Grace Kim",
      email: "grace.kim@example.com",
      company: "Pixel Pantry",
      plan: "free",
      mrr: 0,
      customerSince: "2025-09-01",
      notes: "Evaluating paid plans.",
    },
    {
      id: "C-008",
      name: "Rafael Santos",
      email: "rafael.santos@example.com",
      company: "Santos Freight",
      plan: "pro",
      mrr: 99,
      customerSince: "2023-08-18",
      notes: "Annual plan renewed in September for $1,188.",
    },
  ];
}

type SeedTicket = Pick<Ticket, "id" | "from" | "fromName" | "subject" | "body"> & {
  hoursAgo: number;
  done?: Partial<Pick<Ticket, "status" | "priority" | "category" | "assignee" | "tags">>;
};

const TICKETS: SeedTicket[] = [
  {
    id: "T-1001",
    from: "maya.chen@example.com",
    fromName: "Maya Chen",
    subject: "Charged twice for my November subscription",
    body:
      "Hi, I just checked my card statement and I was charged $49.00 twice on November 3rd for my Pro plan. " +
      "Can you please refund the duplicate charge? Thanks, Maya",
    hoursAgo: 2,
  },
  {
    id: "T-1002",
    from: "daniel.okafor@example.com",
    fromName: "Daniel Okafor",
    subject: "URGENT: API returning 500 errors in production",
    body:
      "Since about 09:40 UTC every call to /v2/shipments returns HTTP 500. Our production dispatch system is down " +
      "and drivers can't get routes. Request ID from the latest failure: req_8f2a91. Please escalate.",
    hoursAgo: 0.5,
  },
  {
    id: "T-1003",
    from: "sofia.rossi@example.com",
    fromName: "Sofia Rossi",
    subject: "Locked out after losing my phone (2FA)",
    body:
      "I got a new phone and can't log in anymore because my two-factor codes were on the old one. " +
      "I still have access to my email. How do I get back into my account?",
    hoursAgo: 5,
  },
  {
    id: "T-1004",
    from: "rafael.santos@example.com",
    fromName: "Rafael Santos",
    subject: "Refund for annual plan renewal",
    body:
      "Our annual plan auto-renewed in September for $1,188 but we moved to another tool in August and forgot to cancel. " +
      "We'd like a full refund of the $1,188 please.",
    hoursAgo: 7,
  },
  {
    id: "T-1005",
    from: "liam.walsh@example.com",
    fromName: "Liam Walsh",
    subject: "Need copies of invoices for Q3",
    body: "Hello, our accountant needs PDF invoices for July, August and September. Where can I download them?",
    hoursAgo: 20,
  },
  {
    id: "T-1006",
    from: "aisha.rahman@example.com",
    fromName: "Aisha Rahman",
    subject: "GDPR data export request for a former employee",
    body:
      "Under GDPR we need to export and then delete all personal data for a former team member " +
      "(user id u_55102). What is the process and timeline?",
    hoursAgo: 26,
  },
  {
    id: "T-1007",
    from: "tom.becker@example.com",
    fromName: "Tom Becker",
    subject: "Webhook not firing when orders are created",
    body:
      "I set up a webhook for order.created but my endpoint never receives anything. " +
      "It worked last week. Did something change? Not sure what to check.",
    hoursAgo: 30,
  },
  {
    id: "T-1008",
    from: "grace.kim@example.com",
    fromName: "Grace Kim",
    subject: "Feature request: dark mode for the dashboard",
    body: "Love the product so far! Any plans for a dark mode? Would make late-night work much easier.",
    hoursAgo: 48,
  },
  {
    id: "T-1009",
    from: "j.morales@example.com",
    fromName: "Jordan Morales",
    subject: "Question about upgrading from Starter to Pro",
    body:
      "If I upgrade from Starter to Pro halfway through the month, am I charged the full price or a prorated amount?",
    hoursAgo: 52,
  },
  {
    id: "T-1010",
    from: "maya.chen@example.com",
    fromName: "Maya Chen",
    subject: "Dashboard very slow to load",
    body: "The reports page takes over 30 seconds to load since yesterday. Other pages are fine.",
    hoursAgo: 70,
    done: { status: "resolved", priority: "medium", category: "technical", assignee: "technical", tags: ["performance"] },
  },
  {
    id: "T-1011",
    from: "tom.becker@example.com",
    fromName: "Tom Becker",
    subject: "Cancel my subscription",
    body: "Please cancel my Starter subscription at the end of this billing period. Business is slow this winter.",
    hoursAgo: 96,
    done: { status: "resolved", priority: "low", category: "billing", assignee: "billing", tags: ["cancellation"] },
  },
  {
    id: "T-1012",
    from: "daniel.okafor@example.com",
    fromName: "Daniel Okafor",
    subject: "SSO setup with Okta for 40 new users",
    body:
      "We're onboarding 40 people next week and want them to sign in through our Okta tenant using SAML SSO. " +
      "Can you help us configure it?",
    hoursAgo: 120,
  },
];

export function seedTickets(now = new Date()): Ticket[] {
  return TICKETS.map(({ hoursAgo: h, done, ...t }) => ({
    ...t,
    status: done?.status ?? "new",
    priority: done?.priority ?? null,
    category: done?.category ?? null,
    assignee: done?.assignee ?? null,
    tags: done?.tags ?? [],
    draftReply: null,
    createdAt: hoursAgo(now, h),
    updatedAt: hoursAgo(now, h),
  }));
}
