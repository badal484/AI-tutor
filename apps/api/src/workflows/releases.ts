import { runNightlyEval } from "../modules/evals/nightly.js";
import { GateService } from "../modules/releases/gate.js";
import { runCanaryGuard } from "../modules/releases/guard.js";
import { runProposeChanges } from "../modules/releases/propose.js";
import { runShadowGuard } from "../modules/releases/shadow.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";

const hourKey = (d: Date) => d.toISOString().slice(0, 13);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** The release loop's scheduled jobs (LLD release loop and canary guard). */
export function releaseWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  return [
    {
      // 02:00 IST: grade a 5% sample of yesterday's consented lessons against the tutor checklist.
      name: "nightly_eval",
      idemKey: () => dayKey(d.now()),
      retries: 2,
      timeoutSeconds: 3 * 3600,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["30 20 * * *"],
      run: () => runNightlyEval({ db: d.db, llm: d.evaluator ?? null, usage: d.usage, now: d.now }),
    },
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
    {
      // Every hour at :15: compare each scoring release in shadow with stable; after 7 days promote it
      // (live.json points at its models) or roll it back.
      name: "shadow_guard",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 600,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["15 * * * *"],
      run: () =>
        runShadowGuard({
          db: d.db,
          notifier: d.notifier,
          now: d.now,
          calibrations: d.calibrations,
          alertEmail: d.opsAlertEmail,
          onPromoted: d.reloadScoring,
        }),
    },
    {
      // Mondays 03:30 IST: group last week's failed checks and disliked corrections, and draft a
      // release for each group big enough to matter. A person finishes and sends each draft to the gate.
      name: "propose_changes",
      idemKey: () => dayKey(d.now()),
      retries: 2,
      timeoutSeconds: 1800,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["0 22 * * 0"],
      run: () =>
        runProposeChanges({
          db: d.db,
          llm: d.evaluator ?? null,
          notifier: d.notifier,
          alertEmail: d.opsAlertEmail,
          now: d.now,
        }),
    },
    {
      // Every hour at :35: a release that has waited a day for its offline gate result becomes gate_error.
      name: "gate_timeout",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 120,
      crons: ["35 * * * *"],
      run: () =>
        new GateService({
          db: d.db,
          notifier: d.notifier,
          now: d.now,
          alertEmail: d.opsAlertEmail,
        }).timeOut(),
    },
  ];
}
