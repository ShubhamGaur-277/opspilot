import { join } from "node:path";
import { AgentRunner } from "./agent/runner.js";
import { createAgentModel } from "./ai/index.js";
import { loadConfig } from "./config.js";
import { KnowledgeBase } from "./kb/index.js";
import { buildServer } from "./server.js";
import { createStore } from "./store/index.js";
import { UsageGuard } from "./usage/guard.js";

const config = loadConfig();
// In mock mode, pause briefly per step so the live timeline is watchable in the UI.
const model = createAgentModel(config, { mockDelayMs: 450 });
const store = createStore(config);
await store.init();
const kb = await KnowledgeBase.fromDirectory(config.KB_DIR);
const guard = new UsageGuard(config.DAILY_TOKEN_LIMIT, join(config.DATA_DIR, `usage.${config.AI_PROVIDER}.json`));
await guard.init();

let logError: (err: unknown, runId: string) => void = (err) => console.error(err);
const runner = new AgentRunner({
  store,
  model,
  kb,
  guard,
  policy: { maxSteps: config.AGENT_MAX_STEPS, refundLimitUsd: config.REFUND_LIMIT_USD },
  onError: (err, run) => logError(err, run.id),
});

const app = await buildServer({
  store,
  runner,
  guard,
  corsOrigin: config.CORS_ORIGIN,
  webDir: config.WEB_DIST_DIR,
  info: {
    provider: config.AI_PROVIDER,
    model: model.modelId,
    maxSteps: config.AGENT_MAX_STEPS,
    refundLimitUsd: config.REFUND_LIMIT_USD,
  },
});
logError = (err, runId) => app.log.error({ err, runId }, "agent run failed");

const shutdown = async () => {
  await app.close();
  await store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
app.log.info(`AI provider: ${config.AI_PROVIDER} (${model.modelId}), ${kb.articles.length} KB articles, refund limit $${config.REFUND_LIMIT_USD}`);
