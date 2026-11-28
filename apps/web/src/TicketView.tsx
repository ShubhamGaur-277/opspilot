import { useState, type ReactNode } from "react";
import type { Run, TicketDetail } from "./api";
import { formatUsd, label, timeAgo } from "./format";
import { PriorityPill, StatusPill } from "./Inbox";
import { Timeline } from "./Timeline";

interface Props {
  detail: TicketDetail;
  /** The run being streamed right now, if any (takes precedence over stored runs). */
  liveRun: Run | null;
  busy: boolean;
  refundLimitUsd: number | null;
  onBack(): void;
  onRun(): void;
  onDecide(run: Run, decision: "approve" | "reject", note: string): void;
}

const RUN_STATUS_LABEL: Record<Run["status"], string> = {
  running: "Running",
  awaiting_approval: "Waiting for approval",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function TicketView({ detail, liveRun, busy, refundLimitUsd, onBack, onRun, onDecide }: Props) {
  const { ticket, customer, tasks, refunds, runs } = detail;
  const [pickedRunId, setPickedRunId] = useState<string | null>(null);
  const picked = runs.find((r) => r.id === pickedRunId);
  const run = liveRun ?? picked ?? runs[0] ?? null;
  const active = runs.some((r) => r.status === "running" || r.status === "awaiting_approval");

  return (
    <section className="detail" aria-label={`Ticket ${ticket.id}`}>
      <button className="link back" onClick={onBack}>← Inbox</button>

      <header className="ticket-head card">
        <div className="row-top">
          <span className="ticket-id">{ticket.id}</span>
          <StatusPill status={ticket.status} />
          <span className="meta push">{timeAgo(ticket.createdAt)}</span>
        </div>
        <h2>{ticket.subject}</h2>
        <p className="meta">
          From {ticket.fromName} &lt;{ticket.from}&gt;
        </p>
        <p className="ticket-body">{ticket.body}</p>
        <div className="chips">
          <Chip name="Priority">{ticket.priority ? <PriorityPill priority={ticket.priority} /> : "Not set"}</Chip>
          <Chip name="Category">{ticket.category ? label(ticket.category) : "Not set"}</Chip>
          <Chip name="Assignee">{ticket.assignee ? `${label(ticket.assignee)} team` : "Unassigned"}</Chip>
          <Chip name="Tags">
            {ticket.tags.length ? ticket.tags.map((t) => <span key={t} className="tag">{t}</span>) : "None"}
          </Chip>
        </div>
      </header>

      <div className="detail-grid">
        <div className="card agent">
          <div className="agent-head">
            <div>
              <h3>Agent run</h3>
              {run ? (
                <p className="meta">
                  {RUN_STATUS_LABEL[run.status]} · {run.model} · {run.steps.filter((s) => s.type === "tool_call").length} tool calls
                  {run.usage.inputTokens + run.usage.outputTokens > 0 &&
                    ` · ${(run.usage.inputTokens + run.usage.outputTokens).toLocaleString()} tokens`}
                </p>
              ) : (
                <p className="meta">The agent looks up the customer, checks policy, classifies, routes and drafts a reply.</p>
              )}
            </div>
            <div className="agent-actions">
              {runs.length > 1 && !liveRun && (
                <select aria-label="Run history" value={run?.id ?? ""} onChange={(e) => setPickedRunId(e.target.value)}>
                  {runs.map((r, i) => (
                    <option key={r.id} value={r.id}>
                      Run {runs.length - i} · {RUN_STATUS_LABEL[r.status]}
                    </option>
                  ))}
                </select>
              )}
              <button
                className="btn primary"
                onClick={() => {
                  setPickedRunId(null);
                  onRun();
                }}
                disabled={busy || active}
              >
                {busy ? "Running…" : runs.length ? "Run again" : "Run agent"}
              </button>
            </div>
          </div>
          {run ? (
            <Timeline
              run={run}
              live={liveRun !== null}
              deciding={busy}
              onDecide={(decision, note) => onDecide(run, decision, note)}
            />
          ) : (
            <div className="empty-run">
              <p>No runs yet. Click <strong>Run agent</strong> to watch every step live.</p>
              {refundLimitUsd !== null && (
                <p className="meta">Refunds always need your approval; anything over {formatUsd(refundLimitUsd)} is blocked.</p>
              )}
            </div>
          )}
        </div>

        <aside className="side">
          <div className="card">
            <h3>Customer</h3>
            {customer ? (
              <div className="customer">
                <strong>{customer.name}</strong>
                <span className="meta">{customer.company}</span>
                <div className="chips">
                  <span className={`pill plan-${customer.plan}`}>{label(customer.plan)}</span>
                  <span className="meta">{formatUsd(customer.mrr)}/mo · since {customer.customerSince.slice(0, 4)}</span>
                </div>
                <p className="note">{customer.notes}</p>
              </div>
            ) : (
              <p className="meta">Not found in the CRM.</p>
            )}
          </div>

          <div className="card">
            <h3>Draft reply</h3>
            {ticket.draftReply ? (
              <>
                <p className="draft">{ticket.draftReply}</p>
                <div className="draft-foot">
                  <span className="meta">Not sent: a human reviews it first.</span>
                  <CopyButton text={ticket.draftReply} />
                </div>
              </>
            ) : (
              <p className="meta">The agent will draft a reply here.</p>
            )}
          </div>

          {(tasks.length > 0 || refunds.length > 0) && (
            <div className="card">
              <h3>Actions taken</h3>
              <ul className="actions">
                {refunds.map((r) => (
                  <li key={r.id}>
                    <span className="pill state-ok">Refund</span>
                    <span>
                      {formatUsd(r.amount)}, {r.reason} <span className="meta">({r.approvedBy})</span>
                    </span>
                  </li>
                ))}
                {tasks.map((t) => (
                  <li key={t.id}>
                    <span className="pill muted">Task</span>
                    <span>
                      {t.title} <span className="meta">· {label(t.team)} · due {t.dueDate}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

function Chip({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="chip">
      <span className="chip-name">{name}</span>
      <span className="chip-value">{children}</span>
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn small"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
