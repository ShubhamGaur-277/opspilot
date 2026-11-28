import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandOutput,
  type Message,
  type Tool,
  type ToolUseBlock,
} from "@aws-sdk/client-bedrock-runtime";
import type { AgentMessage, ToolCall } from "../domain/types.js";
import type { AgentModel, ModelRequest, ModelTurn, ToolSpec } from "./types.js";

/** Bedrock's JSON "document" type (re-exported from Smithy by the SDK). */
type DocumentType = NonNullable<ToolUseBlock["input"]>;

/** The one SDK method we use, so tests can pass a fake client. */
export interface ConverseClient {
  send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<ConverseCommandOutput>;
}

/** Strips undefined values and guarantees a JSON object, which Bedrock requires for toolResult.json. */
function toJsonDocument(value: unknown): DocumentType {
  const plain = value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);
  return (plain !== null && typeof plain === "object" && !Array.isArray(plain) ? plain : { result: plain }) as DocumentType;
}

/**
 * Maps the provider-neutral conversation to Converse messages. Tool results go back as a "user" turn
 * of toolResult blocks, as the Converse API requires.
 * @param withStatus only Anthropic models accept toolResult.status; other models get the error in the JSON.
 */
export function toConverseMessages(messages: AgentMessage[], withStatus = false): Message[] {
  return messages.map((m): Message => {
    if (m.role === "user") return { role: "user", content: [{ text: m.text }] };
    if (m.role === "assistant") {
      const content: ContentBlock[] = [];
      if (m.text.trim()) content.push({ text: m.text });
      for (const c of m.toolCalls) {
        content.push({ toolUse: { toolUseId: c.id, name: c.name, input: toJsonDocument(c.input) } });
      }
      if (content.length === 0) content.push({ text: "(no response)" });
      return { role: "assistant", content };
    }
    return {
      role: "user",
      content: m.results.map(
        (r): ContentBlock => ({
          toolResult: {
            toolUseId: r.toolCallId,
            content: [{ json: toJsonDocument(r.output) }],
            ...(withStatus ? { status: r.ok ? "success" : "error" } : {}),
          },
        }),
      ),
    };
  });
}

export function toConverseTools(tools: ToolSpec[]): Tool[] {
  return tools.map((t) => ({
    toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema as DocumentType } },
  }));
}

export function parseConverseOutput(res: ConverseCommandOutput): ModelTurn {
  const blocks = res.output?.message?.content ?? [];
  const text = blocks
    .map((b) => b.text ?? "")
    .join("")
    .trim();
  const toolCalls: ToolCall[] = blocks.flatMap((b) =>
    b.toolUse?.toolUseId && b.toolUse.name ? [{ id: b.toolUse.toolUseId, name: b.toolUse.name, input: b.toolUse.input ?? {} }] : [],
  );
  return {
    text,
    toolCalls,
    usage: { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 },
  };
}

/**
 * Bedrock Converse API with native tool use. Works with any Converse model that supports tools
 * (Amazon Nova, Anthropic Claude, Meta Llama 3.1+, Mistral Large...). Each agent step is one
 * non-streaming Converse call; the agent streams *steps* to the browser, not tokens.
 */
export class BedrockConverseModel implements AgentModel {
  readonly provider = "bedrock" as const;

  constructor(
    private readonly client: ConverseClient,
    readonly modelId: string,
  ) {}

  async next(req: ModelRequest, signal?: AbortSignal): Promise<ModelTurn> {
    const res = await this.client.send(
      new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: req.system }],
        messages: toConverseMessages(req.messages, this.modelId.includes("anthropic")),
        toolConfig: { tools: toConverseTools(req.tools) },
        inferenceConfig: { maxTokens: req.maxTokens ?? 1024, temperature: req.temperature ?? 0.1 },
      }),
      { abortSignal: signal },
    );
    return parseConverseOutput(res);
  }
}

export function createBedrockModel(opts: { region: string; modelId: string; client?: ConverseClient }): AgentModel {
  // Credentials come from the standard AWS chain (AWS_PROFILE, SSO, env vars, or an IAM role in AWS).
  const client: ConverseClient = opts.client ?? new BedrockRuntimeClient({ region: opts.region });
  return new BedrockConverseModel(client, opts.modelId);
}
