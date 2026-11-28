import { ConverseCommand, type ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it } from "vitest";
import { toolSpecs } from "../src/agent/tools.js";
import { createBedrockModel, parseConverseOutput, toConverseMessages, toConverseTools, type ConverseClient } from "../src/ai/bedrock.js";
import type { AgentMessage } from "../src/domain/types.js";

const conversation: AgentMessage[] = [
  { role: "user", text: "Triage this ticket" },
  { role: "assistant", text: "Looking up the customer.", toolCalls: [{ id: "tu_1", name: "lookup_customer", input: { email: "a@example.com" } }] },
  { role: "tool", results: [{ toolCallId: "tu_1", name: "lookup_customer", ok: false, output: ["not", "an", "object"] }] },
];

describe("Bedrock Converse mapping", () => {
  it("maps tool calls to toolUse blocks and results to a user turn of toolResult blocks", () => {
    const msgs = toConverseMessages(conversation);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[1]!.content).toEqual([
      { text: "Looking up the customer." },
      { toolUse: { toolUseId: "tu_1", name: "lookup_customer", input: { email: "a@example.com" } } },
    ]);
    // Non-object outputs are wrapped, because toolResult.json must be a JSON object.
    expect(msgs[2]!.content).toEqual([{ toolResult: { toolUseId: "tu_1", content: [{ json: { result: ["not", "an", "object"] } }] } }]);
  });

  it("adds toolResult.status only when asked (Anthropic models)", () => {
    const msgs = toConverseMessages(conversation, true);
    expect(msgs[2]!.content![0]!.toolResult!.status).toBe("error");
  });

  it("never sends an empty assistant turn", () => {
    const msgs = toConverseMessages([{ role: "assistant", text: "  ", toolCalls: [] }]);
    expect(msgs[0]!.content).toEqual([{ text: "(no response)" }]);
  });

  it("exposes the tool JSON schemas as toolSpecs", () => {
    const tools = toConverseTools(toolSpecs());
    expect(tools).toHaveLength(8);
    expect(tools[0]!.toolSpec!.inputSchema).toMatchObject({ json: { type: "object", properties: { email: { type: "string" } } } });
  });

  it("parses text, tool calls and usage from a Converse response", () => {
    const res = {
      output: {
        message: {
          role: "assistant",
          content: [{ text: "I'll check the policy." }, { toolUse: { toolUseId: "tu_9", name: "search_knowledge_base", input: { query: "refund" } } }],
        },
      },
      stopReason: "tool_use",
      usage: { inputTokens: 812, outputTokens: 41, totalTokens: 853 },
    } as ConverseCommandOutput;
    expect(parseConverseOutput(res)).toEqual({
      text: "I'll check the policy.",
      toolCalls: [{ id: "tu_9", name: "search_knowledge_base", input: { query: "refund" } }],
      usage: { inputTokens: 812, outputTokens: 41 },
    });
  });

  it("sends system prompt, messages and toolConfig in one Converse call (fake client, no network)", async () => {
    const sent: ConverseCommand[] = [];
    const client: ConverseClient = {
      async send(cmd) {
        sent.push(cmd);
        return { output: { message: { role: "assistant", content: [{ text: "Done." }] } }, usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } } as ConverseCommandOutput;
      },
    };
    const model = createBedrockModel({ region: "ap-southeast-2", modelId: "apac.amazon.nova-lite-v1:0", client });
    const turn = await model.next({ system: "Be careful.", messages: [{ role: "user", text: "hi" }], tools: toolSpecs() });

    expect(turn).toEqual({ text: "Done.", toolCalls: [], usage: { inputTokens: 5, outputTokens: 2 } });
    const input = sent[0]!.input;
    expect(input.modelId).toBe("apac.amazon.nova-lite-v1:0");
    expect(input.system).toEqual([{ text: "Be careful." }]);
    expect(input.toolConfig!.tools).toHaveLength(8);
  });
});
