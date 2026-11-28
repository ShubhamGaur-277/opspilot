import { fileURLToPath } from "node:url";
import { z } from "zod";

/** apps/api/kb, resolved the same way from src/ (tsx) and dist/ (compiled). */
const DEFAULT_KB_DIR = fileURLToPath(new URL("../kb", import.meta.url));

const schema = z.object({
  AI_PROVIDER: z.enum(["mock", "bedrock"]).default("mock"),
  AWS_REGION: z.string().default("ap-southeast-2"),
  /** Any Converse-compatible model that supports tool use (Amazon Nova, Claude, ...). */
  BEDROCK_MODEL_ID: z.string().default("apac.amazon.nova-lite-v1:0"),

  DATA_DIR: z.string().default("data"),
  KB_DIR: z.string().default(DEFAULT_KB_DIR),

  PORT: z.coerce.number().int().default(3002),
  /** 127.0.0.1 for local dev; set 0.0.0.0 inside a container. */
  HOST: z.string().default("127.0.0.1"),
  /** Built web app to serve from the API (production single-service deploys). */
  WEB_DIST_DIR: z.string().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:5174"),

  /** Hard cap on model turns per run, so a confused model can't loop forever. */
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(30).default(8),
  /** Refunds above this amount (USD) are always blocked, even with human approval. */
  REFUND_LIMIT_USD: z.coerce.number().min(0).default(200),
  /** Max model tokens per UTC day. 0 disables. 300k is a few US cents on Nova Lite. */
  DAILY_TOKEN_LIMIT: z.coerce.number().int().min(0).default(300_000),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return parsed.data;
}
