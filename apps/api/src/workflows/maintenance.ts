import { sweepSessions } from "../modules/sessions/service.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";

const minuteKey = (d: Date) => d.toISOString().slice(0, 16);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Scheduled jobs. Crons are UTC (Hatchet runs crons in UTC); the IST time is in each comment. */
export function maintenanceWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  return [
    {
      name: "stuck_session_sweeper",
      idemKey: () => minuteKey(d.now()),
      retries: 1,
      timeoutSeconds: 120,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["*/5 * * * *"],
      run: () => sweepSessions(d.db, d.now()),
    },
    {
      // 02:00 IST: keep three months of turns and usage_ledger partitions ahead.
      name: "partition_maintenance",
      idemKey: () => dayKey(d.now()),
      retries: 3,
      timeoutSeconds: 300,
      crons: ["30 20 * * *"],
      run: async () => {
        await d.db.query("select create_month_partitions(date_trunc('month', now())::date, 3)");
        return { ok: true };
      },
    },
    {
      // 02:30 IST: expire idempotency keys, old outbox rows, finished job guards and old exports.
      name: "cleanup",
      idemKey: () => dayKey(d.now()),
      retries: 3,
      timeoutSeconds: 600,
      crons: ["0 21 * * *"],
      run: async () => {
        const now = d.now();
        const keys = await d.db.query("delete from idempotency_keys where created_at < $1", [
          new Date(now.getTime() - 86_400_000),
        ]);
        const outbox = await d.db.query(
          "delete from outbox where result_at is not null and created_at < $1",
          [new Date(now.getTime() - 14 * 86_400_000)],
        );
        const runs = await d.db.query(
          "delete from job_runs where status = 'succeeded' and finished_at < $1",
          [new Date(now.getTime() - 30 * 86_400_000)],
        );
        const { rows: expired } = await d.db.query<{
          id: string;
          object_key: string;
          file_id: string | null;
        }>(
          "select id, object_key, file_id from data_exports where object_key is not null and expires_at < $1",
          [now],
        );
        for (const e of expired) {
          await d.storage.delete({ key: e.object_key, fileId: e.file_id ?? undefined });
          await d.db.query("update data_exports set object_key = null, file_id = null where id = $1", [e.id]);
        }
        return {
          keys: keys.rowCount,
          outbox: outbox.rowCount,
          job_runs: runs.rowCount,
          exports: expired.length,
        };
      },
    },
    {
      // Work the engine lost: dispatched more than 30 minutes ago and never finished. Sent again up to
      // five times; every workflow is idempotent, so a duplicate is harmless.
      name: "outbox_recovery",
      idemKey: () => minuteKey(d.now()),
      retries: 1,
      timeoutSeconds: 120,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["*/10 * * * *"],
      run: async () => {
        const r = await d.db.query(
          `update outbox set dispatched_at = null, attempts = attempts + 1, last_error = 'recovered: no result'
           where result_at is null and dispatched_at < $1 and attempts < 5 and event in (select unnest($2::text[]))`,
          [new Date(d.now().getTime() - 30 * 60_000), RECOVERABLE],
        );
        return { requeued: r.rowCount };
      },
    },
  ];
}

/** Events whose workflows mark result_at, so a missing result means lost work. */
export const RECOVERABLE = [
  "turn.completed",
  "session.ended",
  "report.ready",
  "report.partial",
  "consent.changed",
  "user.deletion_requested",
  "user.export_requested",
  "dispute.resolved",
];
