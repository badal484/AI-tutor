import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const hourKey = (d: Date) => d.toISOString().slice(0, 13);

/** Billing jobs: apply stored webhooks, reconcile nightly, and end grace periods (LLD payment webhooks). */
export function billingWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  return [
    {
      name: "billing_event",
      idemKey: (i) => String(i.webhook_event_id),
      retries: 6,
      backoff: { factor: 2, maxSeconds: 600 },
      timeoutSeconds: 120,
      // One provider's events run one at a time, so two events for one subscription never race.
      concurrency: { expression: "input.provider", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
      run: (i) => d.billing.processWebhook(String(i.webhook_event_id), Number(i.attempt ?? 0)),
    },
    {
      // 03:30 IST: compare every paid or recently changed subscription with its provider's API.
      name: "reconcile_billing",
      idemKey: () => dayKey(d.now()),
      retries: 2,
      timeoutSeconds: 1800,
      crons: ["0 22 * * *"],
      run: () => d.billing.reconcile(),
    },
    {
      // Hourly: grace periods that ran out move the learner to Free (all their data is kept).
      name: "billing_grace_expiry",
      idemKey: () => hourKey(d.now()),
      retries: 3,
      timeoutSeconds: 120,
      crons: ["5 * * * *"],
      run: () => d.billing.expireGrace(),
    },
  ];
}
