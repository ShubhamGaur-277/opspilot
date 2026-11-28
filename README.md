# OpsPilot: an AI agent that triages support tickets, with a human in the loop

![opspilot overview](docs/cover.png)

> **Live demo:** https://opspilot-demo-1h8z.onrender.com (free hosting: the first visit after a quiet spell can take about a minute to wake up). Runs in offline demo mode, so no AI keys or costs are involved.

OpsPilot reads each incoming support ticket, looks up the customer in the CRM, checks your internal policies, then classifies, tags, routes and drafts a reply, all by calling tools. A dashboard shows **every step the agent takes** as it happens: its reasoning, each tool call with inputs and outputs, and timings.

Anything that moves money stops and waits. When the agent wants to issue a refund, the run pauses and a person approves or rejects it in the UI; refunds above a configurable limit are blocked outright.

**Stack:** Node.js 22 · TypeScript · Fastify · AWS Bedrock Converse API (tool use, Amazon Nova or Claude) · zod · React 19 · Vite · Vitest

> Status: works end to end locally, offline in mock mode or with real Bedrock. Built as a portfolio project; deployment to AWS is on the roadmap.

## What it does for a support team

- **Faster first response.** Routine triage (who is this, how urgent is it, which team owns it, what does our policy say) is done in seconds, with a ready-to-send draft reply.
- **Consistent decisions.** The agent follows your written policies (refund rules, SLA priorities, routing) and quotes the article it used.
- **Safe by design.** It can only use the tools you give it, risky actions need a human, and hard limits cannot be talked around.
- **Fully auditable.** Every run is stored with its complete timeline, the human decision and an optional reviewer note.

## Features

- **Tool-using agent loop** (max 8 model turns per run) with 8 zod-validated tools:

  | Tool | What it does | Risk |
  |---|---|---|
  | `lookup_customer` | CRM lookup by email: plan, MRR, notes, ticket history | read-only |
  | `search_knowledge_base` | Searches 6 markdown policy articles | read-only |
  | `classify_ticket` | Sets category and priority | low |
  | `add_tags` | Adds kebab-case tags | low |
  | `assign_ticket` | Routes to billing / technical / account | low |
  | `create_followup_task` | Creates an internal task with a due date | low |
  | `draft_reply` | Saves a draft for a human to send (never emails) | low |
  | `issue_refund` | Refunds the customer | **needs human approval, hard limit** |

- **Human-in-the-loop approvals:** the run pauses in `awaiting_approval`; approve or reject (with a note) in the UI and the same run continues. Paused runs survive a server restart.
- **Live timeline over Server-Sent Events:** `thought`, `tool_call`, `tool_result`, `awaiting_approval`, `approval`, `done`, `error`.
- **Two AI providers behind one interface:**
  - `bedrock`: Bedrock **Converse API with native tool use** (`toolConfig`), default model Amazon Nova Lite.
  - `mock`: a deterministic, rule-based planner that emits realistic tool calls from the ticket's content, so the whole app, the demo and every test run offline for free.
- **Ticket inbox** with status and priority filters, ticket detail with customer card, draft reply, follow-up tasks and refunds, run history.
- **Daily token cap** so a bug or abuse can't run up a bill.
- **One-click "Reset demo data"** for a public, login-free demo.
- **Tested:** 89 Vitest tests for the tools, the mock planner, the agent loop (approval pause/resume, refund limit, step limit, token cap, cancellation), the Bedrock mapping and the HTTP API, including SSE over a real socket.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React dashboard<br/>inbox · timeline · approvals]
  end
  subgraph API[Node.js API · Fastify]
    R[Routes + SSE]
    L[Agent loop<br/>validate · allowlist · policy]
    T[Tools]
    G[Daily token guard]
  end
  UI -- REST --> R
  UI -- "POST run / decision<br/>SSE steps" --> R
  R --> L
  L -- "Converse + toolConfig" --> BR[(AWS Bedrock<br/>Nova / Claude)]
  L -. offline .-> M[Mock planner]
  L --> G
  L --> T
  T --> S[(JSON store<br/>tickets · CRM · runs)]
  T --> KB[[Policy KB<br/>markdown]]
```

How a run works:

```mermaid
sequenceDiagram
  participant UI as Dashboard
  participant API as Agent loop
  participant LLM as Model (Bedrock / mock)
  participant H as Human
  UI->>API: POST /api/tickets/T-1001/run
  loop up to AGENT_MAX_STEPS turns
    API->>LLM: system prompt + conversation + tool specs
    LLM-->>API: reasoning + tool calls
    API->>API: allowlist + zod validation + policy check
    API-->>UI: SSE thought / tool_call / tool_result
  end
  API-->>UI: SSE awaiting_approval (issue_refund $49)
  H->>API: POST /api/runs/:id/decision {approve}
  API-->>UI: SSE approval / tool_result / ... / done
```

## Safety design

| Layer | Where | What it does |
|---|---|---|
| **Tool allowlist** | `agent/tools.ts` | The model can only call the 8 registered tools. Unknown tool names are refused and the error is returned to the model. |
| **Input validation** | zod schemas | Every tool input is validated (enums for teams/categories, email format, positive amounts, length limits) before anything runs. The same schemas generate the JSON Schema sent to Bedrock. |
| **Human approval** | agent loop | Tools marked risky (`issue_refund`) are never executed by the model. The run pauses until a person approves; a rejection is fed back to the model so it escalates instead. |
| **Hard refund limit** | `REFUND_LIMIT_USD` (default 200) | Refunds above the limit are blocked before approval is even offered, and the policy is re-checked when an approved refund executes. Also: one refund per ticket, and only for known customers. |
| **Step limit** | `AGENT_MAX_STEPS` (default 8) | A confused model can't loop forever; the run fails and a human takes over. |
| **Daily token cap** | `DAILY_TOKEN_LIMIT` (default 300,000) | Counts Bedrock input and output tokens per UTC day and refuses new runs once reached. Visible in the header and at `/api/health`. |
| **Prompt-injection hygiene** | system prompt | Ticket text is passed as delimited JSON and the model is told it is untrusted data, never instructions. Even if a model is tricked, the controls above still apply. |
| **No outbound side effects** | by design | Replies are saved as drafts for a person to send. The demo never emails anyone or touches a real payment system. |
| **Cancel on disconnect** | SSE route | If the browser goes away mid-run, the Bedrock call is aborted and the run is marked `cancelled`. |

## Quick start (mock mode, no AWS needed)

```bash
npm install
npm run dev                         # API on :3002, web on :5174
```

Open http://localhost:5174, pick a ticket and click **Run agent**. Good ones to try:

- **T-1001** "Charged twice": the agent requests a $49 refund and pauses for your approval.
- **T-1004** "Refund for annual plan renewal": $1,188 is over the limit, so it is blocked and escalated to the billing lead.
- **T-1002** "API returning 500 errors": urgent, enterprise customer, on-call follow-up task.

To change settings, copy `.env.example` to `apps/api/.env`. Data is stored in `apps/api/data/` (ignored by git); **Reset demo data** restores the seeded tickets.

## Using AWS Bedrock

1. In the Bedrock console (region `ap-southeast-2` by default), enable access to a chat model that supports **tool use**. The default is **Amazon Nova Lite** via the APAC inference profile `apac.amazon.nova-lite-v1:0`; Claude models work by changing the ID.
2. Give your AWS profile `bedrock:InvokeModel` on that model or inference profile.
3. Set in `apps/api/.env`:

```bash
AI_PROVIDER=bedrock
AWS_REGION=ap-southeast-2
AWS_PROFILE=your-profile
BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0
```

Credentials come from the standard AWS chain (`AWS_PROFILE`, SSO, or an IAM role when deployed). No keys are stored in this repo. Mock and Bedrock runs are kept in separate data files.

A typical triage run is 4 to 6 model turns of roughly 1,500 to 3,000 input tokens each, so the 300k daily cap allows several dozen runs on Nova Lite for a few cents.

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Provider, model, limits and today's token usage |
| `GET` | `/api/tickets?status=&priority=` | List tickets (filters optional) |
| `GET` | `/api/tickets/:id` | Ticket with customer, runs (timelines), tasks and refunds |
| `POST` | `/api/tickets/:id/run` | Start the agent. SSE stream: `run`, then `thought` / `tool_call` / `tool_result` / `awaiting_approval` / `done` / `error` |
| `POST` | `/api/runs/:id/decision` | `{ decision: "approve" \| "reject", note? }` on a paused run. SSE stream: `run`, `approval`, then the rest of the run |
| `GET` | `/api/runs/:id` | One run with its full timeline |
| `POST` | `/api/demo/reset` | Restore the seeded demo data |

Errors before a stream starts use normal status codes: `400` invalid input, `404` unknown ticket/run, `409` a run is already active or not awaiting approval, `429` daily token cap reached.

Try it with curl:

```bash
curl -N -X POST localhost:3002/api/tickets/T-1001/run          # ends with event: awaiting_approval
curl -s localhost:3002/api/tickets/T-1001 | jq -r '.runs[0].id'  # the paused run id
curl -N -X POST localhost:3002/api/runs/<run-id>/decision \
  -H 'Content-Type: application/json' -d '{"decision":"approve","note":"Duplicate confirmed"}'
```

## Project layout

```
apps/
  api/                Fastify API
    kb/               Policy articles (markdown) the agent searches
    src/agent/        Agent loop (runner), tools, system prompt, error mapping
    src/ai/           AgentModel interface; Bedrock Converse + mock planner
    src/domain/       Ticket, customer, run and step types
    src/store/        Store interface, JSON-file store (atomic writes), seed data
    src/kb/           Keyword-ranked knowledge base
    src/usage/        Daily token guard
    test/             Vitest tests
  web/                React + Vite dashboard
    src/App.tsx       State, streaming, layout
    src/Inbox.tsx     Ticket list and filters
    src/TicketView.tsx  Ticket detail, customer, draft reply, actions
    src/Timeline.tsx  Live step timeline and approval card
```

## Scripts

```bash
npm run dev         # API + web with hot reload
npm test            # API tests
npm run typecheck   # both apps
npm run build       # production builds (API to apps/api/dist, web to apps/web/dist)
```

## Roadmap

- [x] Tool-using agent loop with mock and Bedrock providers
- [x] Human approval for risky actions, hard refund limit, token cap
- [x] Live dashboard with step timeline and run history
- [ ] Postgres store behind the existing `SupportStore` interface
- [ ] Embedding search for the knowledge base (Titan V2 + pgvector, or Bedrock Knowledge Bases)
- [ ] Email/helpdesk ingestion (e.g. Zendesk, Freshdesk or SES inbound) and sending approved drafts
- [ ] Authentication, roles (who may approve what) and per-IP rate limiting for the public demo
- [ ] Deploy to AWS (Lambda or ECS Fargate) with infrastructure as code
- [ ] Evaluation set: replay labelled tickets and score classification and routing accuracy per model
