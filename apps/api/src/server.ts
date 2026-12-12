import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { buildContainer } from "./container.js";
import { buildCore } from "./core.js";
import { logger } from "./lib/logger.js";
import { startCrons } from "./platform/cron.js";
import { flushErrors, initErrorReporting, reportError } from "./platform/errors.js";
import { initTracing } from "./platform/tracing.js";
import { startDefaultMetrics } from "./platform/metrics.js";

const env = loadEnv();
startDefaultMetrics("api");
const stopTracing = await initTracing(env, "api");
await initErrorReporting(env, "api");
process.on("unhandledRejection", (err) => {
  logger.error({ err }, "unhandled rejection");
  reportError(err, { kind: "unhandled_rejection" });
});
const container = buildContainer(env);
const core = await buildCore(env, container);
const app = createApp(container, core);

// Local and single-box runs do the background work in this process; with Hatchet the worker does it.
const stops: (() => void)[] = [];
if (env.JOB_RUNNER === "inline") {
  stops.push(core.dispatcher.start(1000));
  stops.push(startCrons(core.workflows, (name) => core.queue.enqueue(name, {})));
}

const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, storage: env.STORAGE_PROVIDER, jobs: env.JOB_RUNNER, livekit: core.livekit.id },
    "api listening",
  );
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    logger.info({ sig }, "shutting down");
    for (const s of stops) s();
    server.close(
      () => void Promise.all([core.close(), flushErrors(), stopTracing()]).finally(() => process.exit(0)),
    );
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
