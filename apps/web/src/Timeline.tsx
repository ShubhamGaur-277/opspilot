import { useState } from "react";
import type { Run, Step } from "./api";
import { formatDuration, json, label, offset } from "./format";

type StepOf<T extends Step["type"]> = Extract<Step, { type: T }>;

type Entry =
  | { kind: "thought"; step: StepOf<"thought"> }
  | {
      kind: "tool";
      id: string;
      call: StepOf<"tool_call">;
      result?: StepOf<"tool_result">;
      request?: StepOf<"awaiting_approval">;
      decision?: StepOf<"approval">;
    }
  | { kind: "done"; step: StepOf<"done"> }
  | { kind: "error"; step: StepOf<"error"> };

/** Folds the flat step list into timeline entries: one card per tool call with its result and approval. */
function toEntries(steps: Step[]): Entry[] {
  const entries: Entry[] = [];
  const tools = new Map<string, Extract<Entry, { kind: "tool" }>>();
  for (const s of steps) {
    switch (s.type) {
      case "thought":
        entries.push({ kind: "thought", step: s });
        break;
      case "tool_call": {
        const e = { kind: "tool" as const, id: s.toolCallId, call: s };
        tools.set(s.toolCallId, e);
        entries.push(e);
        break;
      }
      case "tool_result":
        if (tools.get(s.toolCallId)) tools.get(s.toolCallId)!.result = s;
        break;
      case "awaiting_approval":
        if (tools.get(s.toolCallId)) tools.get(s.toolCallId)!.request = s;
        break;
      case "approval":
        if (tools.get(s.toolCallId)) tools.get(s.toolCallId)!.decision = s;
        break;
      case "done":
        entries.push({ kind: "done", step: s });
        break;
      case "error":
        entries.push({ kind: "error", step: s });
        break;
    }
  }
  return entries;
}

type ToolState = "running" | "ok" | "error" | "blocked" | "rejected" | "awaiting";

function toolState(e: Extract<Entry, { kind: "tool" }>): ToolState {
  if (e.result) {
    if (e.result.ok) return "ok";
    const status = (e.result.output as { status?: string } | null)?.status;
    return status === "blocked" ? "blocked" : status === "rejected" ? "rejected" : "error";
  }
  if (e.request && !e.decision) return "awaiting";
  return "running";
}

const STATE_LABEL: Record<ToolState, string> = {
  running: "Running…",
  ok: "Success",
  error: "Error",
  blocked: "Blocked by policy",
  rejected: "Rejected by human",
  awaiting: "Needs approval",
};

interface Props {
  run: Run;
  live: boolean;
  deciding: boolean;
  onDecide(decision: "approve" | "reject", note: string): void;
}

export function Timeline({ run, live, deciding, onDecide }: Props) {
  const entries = toEntries(run.steps);
  const running = run.status === "running";

  return (
    <ol className="timeline" aria-live="polite">
      {entries.map((e) => {
        if (e.kind === "thought") {
          return (
            <li key={`t${e.step.seq}`} className="tl-item thought">
              <span className="tl-dot" aria-hidden />
              <div className="tl-body">
                <div className="tl-head">
                  <strong>Reasoning</strong>
                  <span className="meta push">{offset(run.startedAt, e.step.at)}</span>
                </div>
                <p>{e.step.text}</p>
              </div>
            </li>
          );
        }
        if (e.kind === "tool") {
          const state = toolState(e);
          const showApproval = state === "awaiting" && run.status === "awaiting_approval";
          return (
            <li key={e.id} className={`tl-item tool state-${state}`}>
              <span className="tl-dot" aria-hidden />
              <div className="tl-body">
                <div className="tl-head">
                  <code className="tool-name">{e.call.tool}</code>
                  <span className={`pill state-${state}`}>{STATE_LABEL[state]}</span>
                  {e.result && e.result.durationMs > 0 && <span className="meta">{formatDuration(e.result.durationMs)}</span>}
                  <span className="meta push">{offset(run.startedAt, e.call.at)}</span>
                </div>
                <details className="io">
                  <summary>Input</summary>
                  <pre>{json(e.call.input)}</pre>
                </details>
                {e.result && (
                  <details className="io" open={!e.result.ok}>
                    <summary>Output</summary>
                    <pre>{json(e.result.output)}</pre>
                  </details>
                )}
                {e.decision && (
                  <p className={`decision ${e.decision.decision}`}>
                    {e.decision.decision === "approved" ? "Approved" : "Rejected"} by a human reviewer
                    {e.decision.note ? `: “${e.decision.note}”` : "."}
                  </p>
                )}
                {showApproval && e.request && <ApprovalCard request={e.request} deciding={deciding} onDecide={onDecide} />}
              </div>
            </li>
          );
        }
        if (e.kind === "done") {
          return (
            <li key={`d${e.step.seq}`} className="tl-item done">
              <span className="tl-dot" aria-hidden />
              <div className="tl-body">
                <div className="tl-head">
                  <strong>Finished</strong>
                  <span className="meta push">{offset(run.startedAt, e.step.at)}</span>
                </div>
                <p>{e.step.summary}</p>
              </div>
            </li>
          );
        }
        return (
          <li key={`e${e.step.seq ?? "x"}`} className="tl-item failed">
            <span className="tl-dot" aria-hidden />
            <div className="tl-body">
              <div className="tl-head">
                <strong>{run.status === "cancelled" ? "Cancelled" : "Stopped"}</strong>
              </div>
              <p>{e.step.message}</p>
            </div>
          </li>
        );
      })}
      {running && live && (
        <li className="tl-item thinking">
          <span className="tl-dot" aria-hidden />
          <div className="tl-body">
            <div className="typing" aria-label="Agent is working"><span /><span /><span /></div>
          </div>
        </li>
      )}
    </ol>
  );
}

function ApprovalCard({
  request,
  deciding,
  onDecide,
}: {
  request: StepOf<"awaiting_approval">;
  deciding: boolean;
  onDecide(decision: "approve" | "reject", note: string): void;
}) {
  const [note, setNote] = useState("");
  const input = request.input as Record<string, unknown>;
  return (
    <div className="approval" role="group" aria-label="Approval required">
      <div className="approval-head">
        <strong>Human approval required</strong>
        <span className="meta">{label(request.tool)}</span>
      </div>
      <p>{request.reason}</p>
      <dl>
        {Object.entries(input).map(([k, v]) => (
          <div key={k}>
            <dt>{label(k)}</dt>
            <dd>{typeof v === "number" && k === "amount" ? `$${v.toFixed(2)} USD` : String(v)}</dd>
          </div>
        ))}
      </dl>
      <textarea
        placeholder="Optional note for the audit trail (e.g. “Verified duplicate in Stripe”)"
        value={note}
        maxLength={500}
        rows={2}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="approval-actions">
        <button className="btn danger-outline" disabled={deciding} onClick={() => onDecide("reject", note)}>
          Reject
        </button>
        <button className="btn primary" disabled={deciding} onClick={() => onDecide("approve", note)}>
          {deciding ? "Working…" : request.tool === "issue_refund" ? "Approve refund" : "Approve"}
        </button>
      </div>
    </div>
  );
}
