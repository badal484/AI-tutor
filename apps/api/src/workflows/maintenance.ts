import { sweepSessions } from "../modules/sessions/service.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { Db } from "../db/db.js";
import { MIN_COHORT } from "../modules/memory/mastery.js";
import type { WorkflowDeps } from "./deps.js";
import { sendPracticeReminders, sendTrialReminders } from "../modules/notifications/reminders.js";
import { enforceAudioRetention } from "./privacy.js";

const minuteKey = (d: Date) => d.toISOString().slice(0, 16);
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const hourKey = (d: Date) => d.toISOString().slice(0, 13);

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
      // Every hour on the hour: practice reminders at each learner's chosen local hour.
      name: "practice_reminders",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 900,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["0 * * * *"],
      run: () => sendPracticeReminders({ db: d.db, notifier: d.notifier, now: d.now, appUrl: d.appUrl }),
    },
    {
      // Every hour at :10: tell learners two days ahead that their free trial ends.
      name: "trial_reminders",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 600,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["10 * * * *"],
      run: () => sendTrialReminders({ db: d.db, notifier: d.notifier, now: d.now, appUrl: d.appUrl }),
    },
    {
      // Every hour at :40: delete recordings past 90 days and temporary ones scoring left behind.
      name: "audio_retention",
      idemKey: () => hourKey(d.now()),
      retries: 2,
      timeoutSeconds: 900,
      concurrency: { expression: "'global'", maxRuns: 1, strategy: "CANCEL_IN_PROGRESS" },
      crons: ["40 * * * *"],
      run: () => enforceAudioRetention(d),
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
      // 03:00 IST: cohort priors by first language, level and goal, only for groups of 50 or more learners
      // (LLD population patterns). Priors seed a new learner's mastery; they never write into anyone's own rows.
      name: "cohort_priors",
      idemKey: () => dayKey(d.now()),
      retries: 2,
      timeoutSeconds: 600,
      crons: ["30 21 * * *"],
      run: () => refreshCohortPriors(d.db, d.now()),
    },
    {
      // 01:30 IST: daily cost totals by provider, kind and plan (LLD usage_costs), for the last two UTC
      // days so a late ledger row is still counted. Rebuilding a day replaces its totals.
      name: "cost_rollup",
      idemKey: () => dayKey(d.now()),
      retries: 3,
      timeoutSeconds: 300,
      crons: ["0 20 * * *"],
      run: () => rollupCosts(d.db, d.now()),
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
        const usageKeys = await d.db.query("delete from usage_idem where at < $1", [
          new Date(now.getTime() - 35 * 86_400_000),
        ]);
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
          usage_keys: usageKeys.rowCount,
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
  "webhook.received",
];

/** Totals for each UTC day from `days` days before now to today, one row per plan and one for 'all'. */
export async function rollupCosts(db: Db, now: Date, days = 1) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days));
  const r = await db.query(
    `insert into cost_daily (day, provider, kind, plan_code, quantity, cost_usd)
     select (l.at at time zone 'UTC')::date, coalesce(l.provider, 'unknown'), l.kind, p.plan_code,
            sum(l.quantity), coalesce(sum(l.quantity * l.unit_cost_usd), 0)
       from usage_ledger l
       left join entitlements e on e.user_id = l.user_id
       cross join lateral (values (coalesce(e.plan_code, 'free')), ('all')) as p(plan_code)
      where l.at >= $1 and l.at < $2 and l.kind not in ('grant_s', 'topup_s')
      group by 1, 2, 3, 4
     on conflict (day, provider, kind, plan_code)
       do update set quantity = excluded.quantity, cost_usd = excluded.cost_usd`,
    [start, now],
  );
  return { rows: r.rowCount, from: dayKey(start) };
}

/** Rebuild cohort_priors from learners' own estimates (three or more observations of a skill). */
export async function refreshCohortPriors(db: Db, now: Date) {
  return db.tx(async (q) => {
    const { rows } = await q.query<{ cohort_key: string; skill: string; mastery: string; learners: number }>(
      `with learners as (
         select p.user_id,
                lower(coalesce(p.first_language, 'unknown')) || '|' || coalesce(lp.value #>> '{}', p.cefr, 'unknown')
                  || '|' || coalesce(p.goal, 'unknown') as cohort_key
         from learner_profiles p
         join users u on u.id = p.user_id and u.deleted_at is null
         left join learner_params lp on lp.user_id = p.user_id and lp.key = 'level')
       select l.cohort_key, m.skill, round(avg(m.mastery), 3)::text as mastery, count(distinct m.user_id)::int as learners
       from skill_mastery m join learners l on l.user_id = m.user_id
       where m.observations >= 3
       group by l.cohort_key, m.skill having count(distinct m.user_id) >= $1`,
      [MIN_COHORT],
    );
    await q.query("delete from cohort_priors");
    for (const r of rows) {
      await q.query(
        "insert into cohort_priors (cohort_key, skill, mastery, learners, computed_at) values ($1,$2,$3,$4,$5)",
        [r.cohort_key, r.skill, Number(r.mastery), r.learners, now],
      );
    }
    return { priors: rows.length };
  });
}
