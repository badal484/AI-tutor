import { runCanaryGuard } from "../modules/releases/guard.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";

const hourKey = (d: Date) => d.toISOString().slice(0, 13);

/** The release loop's scheduled jobs (LLD release loop and canary guard). */
export function releaseWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  return [
    {
      // Every hour at :05: compare each canary with stable, roll back on a breach, promote after 7 clean days.
      name: "canary_guard",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 600,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["5 * * * *"],
      run: () => runCanaryGuard({ db: d.db, notifier: d.notifier, now: d.now, alertEmail: d.opsAlertEmail }),
    },
  ];
}
