import { useCallback, useEffect, useRef, useState } from "react";
import {
  getHealth,
  getTicket,
  listTickets,
  resetDemo,
  streamDecision,
  streamRun,
  type Health,
  type Run,
  type Step,
  type StreamHandlers,
  type Ticket,
  type TicketDetail,
  type TicketFilter,
} from "./api";
import { Inbox } from "./Inbox";
import { TicketView } from "./TicketView";

/** Applies a streamed step to the live run, deriving the run status from the step type. */
function applyStep(run: Run, step: Step): Run {
  const status: Run["status"] =
    step.type === "awaiting_approval"
      ? "awaiting_approval"
      : step.type === "done"
        ? "completed"
        : step.type === "error"
          ? /cancelled/i.test(step.message) ? "cancelled" : "failed"
          : run.status;
  return { ...run, status, steps: [...run.steps, step] };
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [filter, setFilter] = useState<TicketFilter>({});
  const [loadingTickets, setLoadingTickets] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [liveRun, setLiveRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Lets async loads ignore results for a ticket the user has already navigated away from.
  const selectedRef = useRef<string | null>(null);

  const refreshHealth = useCallback(() => {
    getHealth()
      .then(setHealth)
      .catch(() => setNotice("Can't reach the API. Is it running on port 3002?"));
  }, []);

  const refreshTickets = useCallback(() => {
    listTickets(filter)
      .then(setTickets)
      .catch((e: Error) => setNotice(e.message))
      .finally(() => setLoadingTickets(false));
  }, [filter]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const d = await getTicket(id);
      if (selectedRef.current === id) setDetail(d);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth]);

  useEffect(() => {
    refreshTickets();
  }, [refreshTickets]);

  useEffect(() => {
    selectedRef.current = selectedId;
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Abort any in-flight stream when the app unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  /** Shared driver for "run agent" and "approve/reject": both stream steps into the live run. */
  async function drive(ticketId: string, initial: Run | null, start: (h: StreamHandlers, signal: AbortSignal) => Promise<void>) {
    setBusy(true);
    setNotice(null);
    setLiveRun(initial);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await start(
        {
          onRun: (info) =>
            setLiveRun(
              (prev) =>
                prev ?? {
                  id: info.runId,
                  ticketId,
                  status: "running",
                  provider: info.provider,
                  model: info.model,
                  modelTurns: 0,
                  usage: { inputTokens: 0, outputTokens: 0 },
                  steps: [],
                  startedAt: info.startedAt,
                  finishedAt: null,
                },
            ),
          onStep: (step) => {
            setLiveRun((prev) => (prev ? applyStep(prev, step) : prev));
            // Tools change the ticket (priority, tags, assignee...): refresh so the header updates live.
            if (step.type === "tool_result") void loadDetail(ticketId);
          },
        },
        controller.signal,
      );
    } catch (e) {
      if ((e as Error).name !== "AbortError") setNotice((e as Error).message);
    } finally {
      abortRef.current = null;
      await loadDetail(ticketId);
      setLiveRun(null);
      setBusy(false);
      refreshTickets();
      refreshHealth();
    }
  }

  function runAgent() {
    if (!detail || busy) return;
    const ticketId = detail.ticket.id;
    void drive(ticketId, null, (h, signal) => streamRun(ticketId, h, signal));
  }

  function decide(run: Run, decision: "approve" | "reject", note: string) {
    if (busy) return;
    void drive(run.ticketId, { ...run, status: "running" }, (h, signal) => streamDecision(run.id, decision, note, h, signal));
  }

  async function reset() {
    if (!confirm("Reset all tickets, runs, tasks and refunds to the original demo data?")) return;
    try {
      await resetDemo();
      setNotice(null);
      refreshTickets();
      if (selectedId) await loadDetail(selectedId);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  const usage = health?.usage;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>◆</span>
          <div>
            <h1>OpsPilot</h1>
            <p>AI support-ops agent · human in the loop</p>
          </div>
        </div>
        <div className="topbar-right">
          {health && (
            <span className="status" title={`Max ${health.maxSteps} steps per run · refunds over $${health.refundLimitUsd} blocked`}>
              <span className={`dot ${health.provider === "bedrock" ? "live" : "mock"}`} />
              {health.provider === "bedrock" ? `Bedrock · ${health.model}` : "Mock mode (offline)"}
              {usage && usage.limit > 0 && (
                <span className="usage">
                  {usage.tokens.toLocaleString()} / {usage.limit.toLocaleString()} tokens today
                </span>
              )}
            </span>
          )}
          <button className="btn" onClick={() => void reset()} disabled={busy} title={busy ? "Wait for the current run to finish" : undefined}>
            Reset demo data
          </button>
        </div>
      </header>

      {notice && (
        <div className="notice" role="alert">
          {notice}
          <button className="icon" onClick={() => setNotice(null)} aria-label="Dismiss">✕</button>
        </div>
      )}

      <div className={`layout ${selectedId ? "show-detail" : ""}`}>
        <Inbox
          tickets={tickets}
          filter={filter}
          selectedId={selectedId}
          loading={loadingTickets}
          onFilter={setFilter}
          onSelect={setSelectedId}
        />
        <main className="main">
          {detail && detail.ticket.id === selectedId ? (
            <TicketView
              key={detail.ticket.id}
              detail={detail}
              liveRun={liveRun?.ticketId === detail.ticket.id ? liveRun : null}
              busy={busy}
              refundLimitUsd={health?.refundLimitUsd ?? null}
              onBack={() => setSelectedId(null)}
              onRun={runAgent}
              onDecide={decide}
            />
          ) : (
            <div className="welcome">
              <h2>Pick a ticket to triage</h2>
              <p>
                OpsPilot reads the ticket, looks up the customer, checks your policies, then classifies, routes and drafts a reply,
                showing every tool call as it happens. Risky actions like refunds wait for your approval.
              </p>
              <p className="hint">Try T-1001 (refund that needs approval) or T-1004 (refund over the limit).</p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
