import { join } from "node:path";
import type { Config } from "../config.js";
import { JsonFileStore } from "./json.js";
import type { SupportStore } from "./types.js";

export function createStore(config: Config): SupportStore {
  // One file per provider so mock-mode demo runs never mix with real Bedrock runs.
  return new JsonFileStore(join(config.DATA_DIR, `opspilot.${config.AI_PROVIDER}.json`));
}

export type * from "./types.js";
