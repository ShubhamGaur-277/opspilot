import type { Config } from "../config.js";
import { createBedrockModel } from "./bedrock.js";
import { MockPlanner } from "./mock.js";
import type { AgentModel } from "./types.js";

export function createAgentModel(config: Config, opts: { mockDelayMs?: number } = {}): AgentModel {
  if (config.AI_PROVIDER === "bedrock") {
    return createBedrockModel({ region: config.AWS_REGION, modelId: config.BEDROCK_MODEL_ID });
  }
  return new MockPlanner(opts.mockDelayMs ?? 0);
}

export type * from "./types.js";
