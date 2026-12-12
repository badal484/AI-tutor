import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { buildContainer } from "./container.js";
import { logger } from "./lib/logger.js";

const env = loadEnv();
const app = createApp(buildContainer(env));
const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, storage: env.STORAGE_PROVIDER, dataDir: env.DATA_DIR }, "api listening");
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    logger.info({ sig }, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
