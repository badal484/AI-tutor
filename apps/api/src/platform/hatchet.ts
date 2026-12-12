import type { Db } from "../db/db.js";
import { NonRetryableError } from "../lib/errors.js";
import { logger } from "../lib/logger.js";
import { RetryLater, runGuarded, sessionOf, type JobInput, type JobQueue, type WorkflowDef } from "./jobs.js";
import { reportError } from "./errors.js";
import { workflowFailures } from "./metrics.js";

/**
 * Hatchet engine adapter. Each WorkflowDef becomes one Hatchet task with the same retries, backoff,
 * timeout, concurrency and crons; the task body runs the same runGuarded as the inline runner, so the
 * job_runs idempotency guard holds whichever engine runs it. Loaded only when JOB_RUNNER=hatchet, with
 * HATCHET_CLIENT_TOKEN (and HATCHET_CLIENT_HOST_PORT for self-hosted) in the environment.
 */
export async function startHatchetWorker(
  db: Db,
  defs: WorkflowDef<JobInput>[],
  opts: { workerName: string; slots: number; now?: () => Date },
): Promise<{ queue: JobQueue; stop: () => Promise<void> }> {
  const sdk = await import("@hatchet-dev/typescript-sdk/v1");
  const hatchet = sdk.HatchetClient.init();
  const strategy = {
    GROUP_ROUND_ROBIN: sdk.ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN,
    CANCEL_IN_PROGRESS: sdk.ConcurrencyLimitStrategy.CANCEL_IN_PROGRESS,
  };
  const tasks = defs.map((def) =>
    hatchet.task({
      name: def.name,
      retries: def.retries,
      backoff: def.backoff ?? { factor: 2, maxSeconds: 60 },
      executionTimeout: `${def.timeoutSeconds}s`,
      ...(def.concurrency
        ? {
            concurrency: {
              expression: def.concurrency.expression,
              maxRuns: def.concurrency.maxRuns,
              limitStrategy: strategy[def.concurrency.strategy],
            },
          }
        : {}),
      ...(def.crons ? { onCrons: def.crons } : {}),
      fn: async (input: JobInput, ctx) => {
        try {
          const out = await runGuarded(def, input ?? {}, {
            db,
            now: opts.now ?? (() => new Date()),
            attempt: ctx.retryCount(),
            log: logger,
          });
          return { skipped: out.skipped };
        } catch (err) {
          if (err instanceof RetryLater) return { rescheduled: true }; // re-emitted through the outbox
          if (err instanceof NonRetryableError || ctx.retryCount() >= def.retries) {
            workflowFailures.inc({ workflow: def.name });
            reportError(err, { workflow: def.name, session_id: sessionOf(input ?? {}) });
          }
          if (err instanceof NonRetryableError) throw new sdk.NonRetryableError(err.message);
          throw err;
        }
      },
    }),
  );
  const byName = new Map(tasks.map((t) => [t.name, t]));
  const worker = await hatchet.worker(opts.workerName, { slots: opts.slots, workflows: tasks });
  void worker.start();
  return {
    queue: {
      async enqueue(workflow: string, input: JobInput): Promise<void> {
        const t = byName.get(workflow);
        if (!t) throw new Error(`unknown workflow ${workflow}`);
        // Inputs are JSON already: they come from outbox payloads.
        await hatchet.runNoWait(
          t,
          JSON.parse(JSON.stringify(input)) as Parameters<typeof hatchet.runNoWait>[1],
          {},
        );
      },
    },
    stop: () => worker.stop(),
  };
}
