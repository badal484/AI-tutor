import { one, type Queryable } from "../db/db.js";
import { audit } from "../platform/audit.js";
import { logger } from "../lib/logger.js";
import { emit } from "../platform/outbox.js";
import type { JobInput, WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";
import { shortHash } from "../lib/hash.js";

const TWO_HOURS_MS = 2 * 3600_000;
/**
 * delete_user erases PostHog and Langfuse again this long after the first pass. Every worker stops
 * capturing for the learner once deleted_at is set, but an event another worker had already queued
 * can still be sent (within about 20 seconds) and land after the first erasure, as both services
 * ingest asynchronously. The second pass removes anything that arrived late.
 */
const SECOND_ERASURE_MS = 15 * 60_000;
export const EXPORT_TTL_MS = 7 * 86_400_000;

/** Delete every stored recording of a user's answers and clear the keys (consent withdrawal, deletion). */
async function deleteUserAudio(d: WorkflowDeps, userId: string): Promise<number> {
  const { rows } = await d.db.query<{ id: string; audio_key: string; audio_file_id: string | null }>(
    "select id, audio_key, audio_file_id from turns where user_id = $1 and audio_key is not null",
    [userId],
  );
  for (const t of rows) {
    await d.storage.delete({ key: t.audio_key, fileId: t.audio_file_id ?? undefined });
    await d.db.query("update turns set audio_key = null, audio_file_id = null where id = $1", [t.id]);
  }
  return rows.length;
}

async function latestConsent(q: Queryable, userId: string, kind: string): Promise<boolean> {
  const r = await one<{ granted: boolean }>(
    q,
    "select granted from consents where user_id = $1 and kind = $2 order by created_at desc limit 1",
    [userId, kind],
  );
  return r?.granted ?? false;
}

/** Tables keyed by user_id that are kept after deletion: billing records the law requires, the audit trail. */
const KEEP_ON_DELETE = new Set([
  "users",
  "idempotency_keys",
  "subscriptions",
  "payments",
  "refunds",
  "audit_log",
  "webhook_events",
  "cost_daily",
]);

export function privacyWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  /**
   * apply_consent_change (Edge-case review 6): runs at once and again 2 hours later, the longest a
   * session lasts, to catch audio a live session uploaded after the withdrawal. Per user max 1, so it
   * serialises with delete_user.
   */
  const consent: WorkflowDef<JobInput> = {
    name: "apply_consent_change",
    idemKey: (i) => `${String(i.consent_id)}:${String(i.pass ?? 1)}`,
    retries: 5,
    backoff: { factor: 2, maxSeconds: 300 },
    timeoutSeconds: 600,
    concurrency: { expression: "input.user_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const userId = String(i.user_id);
      const kind = String(i.kind);
      if (await latestConsent(d.db, userId, kind)) return { skipped: "granted_again" };
      let deleted = 0;
      if (kind === "audio_storage") deleted = await deleteUserAudio(d, userId);
      // Answers kept for graders (audit samples and disputes) leave with model_improvement, and their
      // labels with them, so neither grading nor the shadow guard uses them again. Sampling and
      // marketing sends read the current consent, so they need nothing more.
      if (kind === "model_improvement") {
        const r = await d.db.query("delete from eval_items where user_id = $1", [userId]);
        deleted = r.rowCount;
      }
      if (Number(i.pass ?? 1) === 1 && kind === "audio_storage") {
        await emit(
          d.db,
          "consent.changed",
          userId,
          { ...i, event_id: undefined, pass: 2 },
          {
            availableAt: new Date(d.now().getTime() + TWO_HOURS_MS),
          },
        );
      }
      return { kind, deleted };
    },
  };

  /**
   * delete_user: cancel subscriptions, delete recordings and exports, delete every personal row, and
   * keep only an anonymised users row for the billing records that must stay.
   */
  const deleteUser: WorkflowDef<JobInput> = {
    name: "delete_user",
    idemKey: (i) => `${String(i.user_id)}:${String(i.pass ?? 1)}`,
    retries: 8,
    backoff: { factor: 2, maxSeconds: 900 },
    timeoutSeconds: 1800,
    concurrency: { expression: "input.user_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const userId = String(i.user_id);
      const u = await one<{ deleted_at: Date | null }>(d.db, "select deleted_at from users where id = $1", [
        userId,
      ]);
      if (!u?.deleted_at) return { skipped: "not_requested" };
      if (Number(i.pass ?? 1) === 2) {
        const late = d.traces ? await d.traces.deleteUser(shortHash(userId)) : 0;
        await d.events?.deleteUser(userId);
        return { second_erasure: true, traces: late };
      }
      await d.payments.cancelAllForUser(userId);
      const audio = await deleteUserAudio(d, userId);
      const { rows: exports } = await d.db.query<{ object_key: string; file_id: string | null }>(
        "select object_key, file_id from data_exports where user_id = $1 and object_key is not null",
        [userId],
      );
      for (const e of exports) await d.storage.delete({ key: e.object_key, fileId: e.file_id ?? undefined });
      // LLM traces are tagged with the same short hash the logs use, never the raw id.
      const traces = d.traces ? await d.traces.deleteUser(shortHash(userId)) : 0;
      await d.events?.deleteUser(userId);

      const { rows: tables } = await d.db.query<{ table_name: string }>(
        `select c.table_name from information_schema.columns c
         join pg_class k on k.relname = c.table_name and k.relkind in ('r','p') and not k.relispartition
         where c.table_schema = 'public' and c.column_name = 'user_id' order by c.table_name`,
      );
      const removed: Record<string, number> = {};
      await d.db.tx(async (q) => {
        await d.memory.forgetUser(q, userId);
        await q.query(
          "delete from assessment_steps where answer_id in (select id::text from turns where user_id = $1)",
          [userId],
        );
        const ordered = tables
          .map((t) => t.table_name)
          .filter((t) => !KEEP_ON_DELETE.has(t) && t !== "sessions");
        for (const t of [...ordered, "sessions"]) {
          const r = await q.query(`delete from ${t} where user_id::text = $1`, [userId]);
          removed[t] = r.rowCount;
        }
        await q.query(
          `update users set email = null, display_name = null, timezone = null, country = null, voice_accent = null,
             reminder_hour = null where id = $1`,
          [userId],
        );
        await q.query("delete from idempotency_keys where user_id like '%:' || $1", [userId]);
        await audit(q, {
          actor: null,
          role: "system",
          action: "user.deleted",
          target: userId,
          after: { audio_deleted: audio, traces_deleted: traces },
        });
      });
      await emit(
        d.db,
        "user.deletion_requested",
        userId,
        { ...i, event_id: undefined, pass: 2 },
        { availableAt: new Date(d.now().getTime() + SECOND_ERASURE_MS) },
      );
      logger.info({ userId, audio, removed }, "user deleted");
      return { audio, traces, removed };
    },
  };

  /** export_user: everything we hold about the learner as one JSON file, kept for 7 days. */
  const exportUser: WorkflowDef<JobInput> = {
    name: "export_user",
    idemKey: (i) => String(i.export_id),
    retries: 5,
    backoff: { factor: 2, maxSeconds: 300 },
    timeoutSeconds: 900,
    concurrency: { expression: "input.user_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const userId = String(i.user_id);
      const exportId = String(i.export_id);
      const q = d.db;
      const pick = async (sql: string) => (await q.query(sql, [userId])).rows;
      const data = {
        exported_at: d.now().toISOString(),
        user:
          (
            await pick(
              "select id, email, display_name, timezone, country, target_variety, voice_accent, created_at from users where id = $1",
            )
          )[0] ?? null,
        profile:
          (
            await pick(
              "select goal, exam_date, target_band, cefr, first_language, accent_group, preferences, daily_minutes from learner_profiles where user_id = $1",
            )
          )[0] ?? null,
        consents: await pick(
          "select kind, granted, policy_version, created_at from consents where user_id = $1 order by created_at",
        ),
        sessions: await pick(
          "select id, mode, status, end_reason, billable_s, created_at, started_at, ended_at from sessions where user_id = $1 order by created_at",
        ),
        turns: await pick(
          "select session_id, idx, speaker, text, question_text, part, created_at from turns where user_id = $1 order by session_id, idx",
        ),
        reports: await pick(
          "select session_id, report_version, status, body, created_at from session_reports where user_id = $1",
        ),
        mistakes: await pick(
          "select mistake_key, status, occurrences, examples, first_seen_at, last_seen_at from mistakes where user_id = $1",
        ),
        memory: await pick("select kind, text, quote, created_at from memory_items where user_id = $1"),
        skills: await pick(
          "select skill, mastery, observations, updated_at from skill_mastery where user_id = $1",
        ),
        disputes: await pick(
          "select kind, reason, note, status, resolution, created_at from disputes where user_id = $1",
        ),
        ratings: await pick(
          "select session_id, helpful, created_at, updated_at from session_ratings where user_id = $1",
        ),
        usage: await pick(
          "select kind, quantity, at from usage_ledger where user_id = $1 and kind in ('voice_s','grant_s','topup_s') order by at",
        ),
      };
      const body = Buffer.from(JSON.stringify(data, null, 2));
      const obj = await d.storage.put(`exports/${userId}/${exportId}.json`, body, "application/json");
      const expires = new Date(d.now().getTime() + EXPORT_TTL_MS);
      await q.query(
        "update data_exports set status = 'ready', object_key = $2, file_id = $3, expires_at = $4 where id = $1",
        [exportId, obj.key, obj.fileId ?? null, expires],
      );
      const email =
        data.user && typeof (data.user as { email?: unknown }).email === "string"
          ? (data.user as { email: string }).email
          : null;
      if (email) {
        await d.notifier.email({
          to: email,
          subject: "Your data export is ready",
          text: `Your data export is ready to download in the app until ${expires.toUTCString()}.\n\n${d.appUrl}/settings/privacy`,
        });
      }
      return { bytes: body.length, expires_at: expires.toISOString() };
    },
  };

  return [consent, deleteUser, exportUser];
}

/** How long a recording is kept with audio_storage consent (LLD storage lifecycle). */
export const AUDIO_RETENTION_DAYS = 90;
/** A recording without audio_storage consent lives until scoring, and never longer than this. */
const TMP_AUDIO_MAX_MS = 86_400_000;
const RETENTION_BATCH = 500;

/**
 * The audio lifecycle in the app itself, so it holds whatever storage provider is used (ImageKit has no
 * lifecycle rules). Recordings older than 90 days are deleted unless the answer is in a grading set and
 * its learner allows model improvement; a temporary recording (no audio consent) that scoring never
 * removed is deleted after a day. Each run handles one batch of each, oldest first.
 */
export async function enforceAudioRetention(d: Pick<WorkflowDeps, "db" | "storage" | "now">) {
  const now = d.now();
  const cutoff = new Date(now.getTime() - AUDIO_RETENTION_DAYS * 86_400_000);
  const { rows: old } = await d.db.query<{ id: string; audio_key: string; audio_file_id: string | null }>(
    `select t.id, t.audio_key, t.audio_file_id from turns t
      where t.audio_key is not null and t.audio_key not like 'tmp/%' and t.session_created_at < $1
        and not (
          exists (select 1 from eval_items i where i.turn_id = t.id)
          and coalesce((select c.granted from consents c where c.user_id = t.user_id and c.kind = 'model_improvement'
                         order by c.created_at desc limit 1), false))
      order by t.session_created_at limit ${RETENTION_BATCH}`,
    [cutoff],
  );
  const { rows: stray } = await d.db.query<{ id: string; audio_key: string; audio_file_id: string | null }>(
    `select id, audio_key, audio_file_id from turns
      where audio_key like 'tmp/%' and created_at < $1 order by created_at limit ${RETENTION_BATCH}`,
    [new Date(now.getTime() - TMP_AUDIO_MAX_MS)],
  );
  let failed = 0;
  for (const t of [...old, ...stray]) {
    try {
      await d.storage.delete({ key: t.audio_key, fileId: t.audio_file_id ?? undefined });
      await d.db.query("update turns set audio_key = null, audio_file_id = null where id = $1", [t.id]);
    } catch (err) {
      failed++;
      logger.warn({ err: (err as Error).message, turn: t.id }, "recording not deleted; next run retries");
    }
  }
  if (stray.length) logger.warn({ count: stray.length }, "temporary recordings outlived scoring; deleted");
  return { expired: old.length, temporary: stray.length, failed };
}
