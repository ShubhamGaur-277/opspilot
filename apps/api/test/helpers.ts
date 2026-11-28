import { fileURLToPath } from "node:url";
import { AgentRunner, type AgentPolicy } from "../src/agent/runner.js";
import { MockPlanner } from "../src/ai/mock.js";
import type { AgentModel, ModelRequest, ModelTurn } from "../src/ai/types.js";
import type { Step, ToolCall } from "../src/domain/types.js";
import { KnowledgeBase } from "../src/kb/index.js";
import { JsonFileStore } from "../src/store/json.js";
import type { UsageGuard } from "../src/usage/guard.js";

export const KB_DIR = fileURLToPath(new URL("../kb", import.meta.url));

export const POLICY: AgentPolicy = { maxSteps: 8, refundLimitUsd: 200 };

export async function setup(opts: { model?: AgentModel; policy?: Partial<AgentPolicy>; guard?: UsageGuard } = {}) {
  const store = new JsonFileStore();
  await store.init();
  const kb = await KnowledgeBase.fromDirectory(KB_DIR);
  const runner = new AgentRunner({
    store,
    kb,
    model: opts.model ?? new MockPlanner(),
    guard: opts.guard,
    policy: { ...POLICY, ...opts.policy },
  });
  return { store, kb, runner };
}

export async function collect(gen: AsyncIterable<Step>): Promise<Step[]> {
  const steps: Step[] = [];
  for await (const s of gen) steps.push(s);
  return steps;
}

/** A model that plays back a fixed script of turns, then finishes. Records every request it gets. */
export class ScriptedModel implements AgentModel {
  readonly provider = "mock" as const;
  readonly modelId = "scripted";
  readonly requests: ModelRequest[] = [];
  private i = 0;

  constructor(
    private readonly turns: Array<{ text?: string; calls?: Array<Omit<ToolCall, "id">> }>,
    private readonly tokensPerTurn = 0,
  ) {}

  async next(req: ModelRequest): Promise<ModelTurn> {
    this.requests.push(structuredClone(req));
    const turn = this.turns[this.i++] ?? { text: "Done." };
    return {
      text: turn.text ?? "",
      toolCalls: (turn.calls ?? []).map((c, n) => ({ ...c, id: `call_${this.i}_${n}` })),
      usage: { inputTokens: this.tokensPerTurn, outputTokens: 0 },
    };
  }
}
