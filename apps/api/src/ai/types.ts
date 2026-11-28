import type { AgentMessage, ToolCall, Usage } from "../domain/types.js";

/** A tool as the model sees it: name, description and a JSON Schema for its input. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelRequest {
  system: string;
  messages: AgentMessage[];
  tools: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
}

/** One model turn: optional reasoning text plus zero or more tool calls. No tool calls = finished. */
export interface ModelTurn {
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
}

export interface AgentModel {
  readonly provider: "mock" | "bedrock";
  readonly modelId: string;
  next(req: ModelRequest, signal?: AbortSignal): Promise<ModelTurn>;
}
