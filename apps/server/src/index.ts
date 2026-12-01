import { query } from "@anthropic-ai/claude-agent-sdk";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createRateLimit, limitAsk } from "./limits.ts";
import { createAsk } from "./pipeline/llm.ts";

const config = loadConfig(process.env);
const app = createApp({
  ask: limitAsk(createAsk(query), config.PARALLEL_CALLS),
  allow: createRateLimit(config.DOCS_PER_HOUR),
  webDist: config.WEB_DIST,
});

serve({ fetch: app.fetch, port: config.PORT }, (info) => {
  console.info(`Humanizer écoute sur le port ${info.port}`);
});
