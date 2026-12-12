import type { EventRoutes } from "../platform/dispatcher.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { OutboxRow } from "../platform/outbox.js";
import { assessmentWorkflows } from "./assessment.js";
import { billingWorkflows } from "./billing.js";
import type { WorkflowDeps } from "./deps.js";
import { maintenanceWorkflows } from "./maintenance.js";
import { privacyWorkflows } from "./privacy.js";
import { releaseWorkflows } from "./releases.js";

export function buildWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  return [
    ...assessmentWorkflows(d),
    ...privacyWorkflows(d),
    ...maintenanceWorkflows(d),
    ...billingWorkflows(d),
    ...releaseWorkflows(d),
  ];
}

const withEvent = (row: OutboxRow) => ({ ...row.payload, event_id: row.id });

/** Which workflows each outbox event starts (LLD event catalogue). */
export const EVENT_ROUTES: EventRoutes = {
  "turn.completed": (row) =>
    row.payload.scoreable ? [{ workflow: "score_answer", input: withEvent(row) }] : [],
  "session.ended": (row) => [{ workflow: "session_wrapup", input: withEvent(row) }],
  "report.partial": (row) => [{ workflow: "report_refresh", input: withEvent(row) }],
  "report.ready": (row) => [{ workflow: "notify_report", input: withEvent(row) }],
  "consent.changed": (row) => [{ workflow: "apply_consent_change", input: withEvent(row) }],
  "user.deletion_requested": (row) => [{ workflow: "delete_user", input: withEvent(row) }],
  "user.export_requested": (row) => [{ workflow: "export_user", input: withEvent(row) }],
  "webhook.received": (row) => [{ workflow: "billing_event", input: withEvent(row) }],
  "dispute.resolved": (row) =>
    row.payload.status === "upheld" && row.payload.session_id
      ? [
          {
            workflow: "rescore_session",
            input: { ...withEvent(row), reason: `dispute:${String(row.payload.dispute_id)}` },
          },
        ]
      : [],
};
