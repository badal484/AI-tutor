import { loadEnv } from "./config/env.js";
import { buildContainer } from "./container.js";
import { buildCore } from "./core.js";
import { logger } from "./lib/logger.js";
import { flushErrors, initErrorReporting, reportError } from "./platform/errors.js";
import { initTracing } from "./platform/tracing.js";
import { startHatchetWorker } from "./platform/hatchet.js";
import { serveMetrics, startDefaultMetrics } from "./platform/metrics.js";

/**
 * The background worker (LLD deployment: one process next to the API). Runs the Hatchet worker with
 * every workflow, and the outbox dispatcher that turns committed events into Hatchet runs.
 */
const env = loadEnv();
if (env.JOB_RUNNER !== "hatchet") {
  logger.error("worker needs JOB_RUNNER=hatchet; with JOB_RUNNER=inline the API process runs the jobs");
  process.exit(2);
}
if (!env.HATCHET_CLIENT_TOKEN) {
  logger.error("HATCHET_CLIENT_TOKEN is not set");
  process.exit(2);
}
startDefaultMetrics("worker");
const stopTracing = await initTracing(env, "worker");
await initErrorReporting(env, "worker");
process.on("unhandledRejection", (err) => {
  logger.error({ err }, "unhandled rejection");
  reportError(err, { kind: "unhandled_rejection" });
});
const metricsServer = env.METRICS_PORT
  ? serveMetrics(env.METRICS_PORT, env.METRICS_TOKEN, env.NODE_ENV)
  : null;
const container = buildContainer(env);
const core = await buildCore(env, container);
const hatchet = await startHatchetWorker(core.db, core.workflows, {
  workerName: "tutor-worker",
  slots: env.WORKER_SLOTS,
});
const stopDispatcher = core.dispatcher.withQueue(hatchet.queue).start(500);
logger.info({ workflows: core.workflows.map((w) => w.name) }, "worker started");

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    logger.info({ sig }, "worker shutting down");
    stopDispatcher();
    metricsServer?.close();
    void hatchet
      .stop()
      .catch(() => undefined)
      .finally(
        () => void Promise.all([core.close(), flushErrors(), stopTracing()]).finally(() => process.exit(0)),
      );
    setTimeout(() => process.exit(1), 20_000).unref();
  });
}
