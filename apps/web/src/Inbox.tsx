import type { Priority, Ticket, TicketFilter, TicketStatus } from "./api";
import { label, timeAgo } from "./format";

const STATUSES: TicketStatus[] = ["new", "needs_approval", "triaged", "resolved"];
const PRIORITIES: Priority[] = ["urgent", "high", "medium", "low"];

interface Props {
  tickets: Ticket[];
  filter: TicketFilter;
  selectedId: string | null;
  loading: boolean;
  onFilter(filter: TicketFilter): void;
  onSelect(id: string): void;
}

export function Inbox({ tickets, filter, selectedId, loading, onFilter, onSelect }: Props) {
  return (
    <section className="inbox" aria-label="Ticket inbox">
      <div className="inbox-head">
        <h2>Inbox</h2>
        <span className="meta">{loading ? "Loading…" : `${tickets.length} tickets`}</span>
      </div>
      <div className="filters">
        <select
          aria-label="Filter by status"
          value={filter.status ?? ""}
          onChange={(e) => onFilter({ ...filter, status: e.target.value as TicketStatus | "" })}
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{label(s)}</option>
          ))}
        </select>
        <select
          aria-label="Filter by priority"
          value={filter.priority ?? ""}
          onChange={(e) => onFilter({ ...filter, priority: e.target.value as Priority | "" })}
        >
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => (
            <option key={p} value={p}>{label(p)}</option>
          ))}
        </select>
      </div>

      <ul className="ticket-list">
        {!loading && tickets.length === 0 && <li className="empty">No tickets match these filters.</li>}
        {tickets.map((t) => (
          <li key={t.id}>
            <button className={`ticket-row ${t.id === selectedId ? "active" : ""}`} onClick={() => onSelect(t.id)}>
              <div className="row-top">
                <span className="ticket-id">{t.id}</span>
                <StatusPill status={t.status} />
                <span className="meta push">{timeAgo(t.createdAt)}</span>
              </div>
              <span className="subject">{t.subject}</span>
              <div className="row-bottom">
                <span className="meta">{t.fromName}</span>
                {t.priority ? <PriorityPill priority={t.priority} /> : <span className="pill muted">Untriaged</span>}
              </div>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function StatusPill({ status }: { status: TicketStatus }) {
  return <span className={`pill status-${status}`}>{status === "needs_approval" ? "Needs approval" : label(status)}</span>;
}

export function PriorityPill({ priority }: { priority: Priority }) {
  return <span className={`pill prio-${priority}`}>{label(priority)}</span>;
}
