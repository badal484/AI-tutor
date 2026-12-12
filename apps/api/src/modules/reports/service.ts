import { z } from "zod";
import { one, type Db } from "../../db/db.js";
import { ApiError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { emit } from "../../platform/outbox.js";

export const DisputeSchema = z
  .object({
    turn_id: z.uuid(),
    reason: z.enum(["score_too_low", "score_too_high", "wrong_transcript", "misheard_accent", "other"]),
    note: z.string().max(1000).optional(),
  })
  .strict();

export const CorrectionFeedbackSchema = z
  .object({
    helpful: z.boolean(),
    reason: z.enum(["not_an_error", "regional_variety", "wrong_fix", "unclear", "other"]).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

export const SessionRatingSchema = z.object({ helpful: z.boolean() }).strict();

export const MAX_OPEN_DISPUTES = 5;

/** Progress over time, the home screen and learner feedback on scores and corrections. */
export class ReportsService {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** GET /v1/progress: band per criterion per session, from the reports (never recomputed here). */
  async progress(userId: string, from: Date | null, to: Date | null) {
    const { rows } = await this.db.query<{
      session_id: string;
      mode: string;
      created_at: Date;
      body: Record<string, unknown>;
    }>(
      `select r.session_id, s.mode, s.created_at, r.body from session_reports r join sessions s on s.id = r.session_id
       where r.user_id = $1 and ($2::timestamptz is null or s.created_at >= $2) and ($3::timestamptz is null or s.created_at < $3)
       order by s.created_at`,
      [userId, from, to],
    );
    return {
      points: rows.map((r) => {
        const body = r.body as {
          overall?: { band: number | null; range: [number, number] };
          criteria?: Record<string, { band: number }>;
          scored_seconds?: number;
        };
        return {
          session_id: r.session_id,
          mode: r.mode,
          at: new Date(r.created_at).toISOString(),
          overall: body.overall?.band ?? null,
          range: body.overall?.range ?? null,
          criteria: Object.fromEntries(Object.entries(body.criteria ?? {}).map(([k, v]) => [k, v.band])),
          scored_seconds: body.scored_seconds ?? 0,
        };
      }),
    };
  }

  /** A learner disputes one answer's score; staff resolve it in the admin console. */
  async dispute(userId: string, input: z.infer<typeof DisputeSchema>) {
    return this.db.tx(async (q) => {
      const a = await one<{ id: string; session_id: string }>(
        q,
        `select a.id, a.session_id from assessments a where a.turn_id = $1 and a.user_id = $2 and a.status = 'done'
         order by a.created_at desc limit 1`,
        [input.turn_id, userId],
      );
      if (!a) throw new ApiError(404, "assessment_not_found", "That answer has no score to dispute");
      const open = await one<{ n: number }>(
        q,
        "select count(*)::int as n from disputes where user_id = $1 and kind = 'score' and status = 'open'",
        [userId],
      );
      if (Number(open?.n ?? 0) >= MAX_OPEN_DISPUTES) {
        throw new ApiError(
          429,
          "too_many_disputes",
          "You have several disputes waiting already; we'll get to them soon",
        );
      }
      const dup = await one<{ id: string }>(
        q,
        "select id from disputes where user_id = $1 and kind = 'score' and turn_id = $2 and status = 'open'",
        [userId, input.turn_id],
      );
      if (dup) return { dispute_id: dup.id, status: "open", duplicate: true };
      const id = newId();
      await q.query(
        "insert into disputes (id, user_id, kind, assessment_id, turn_id, reason, note) values ($1,$2,'score',$3,$4,$5,$6)",
        [id, userId, a.id, input.turn_id, input.reason, input.note ?? null],
      );
      await emit(q, "assessment.disputed", a.id, {
        dispute_id: id,
        user_id: userId,
        session_id: a.session_id,
        turn_id: input.turn_id,
      });
      return { dispute_id: id, status: "open", duplicate: false };
    });
  }

  /** Thumbs up or down on one correction; a thumbs down with "regional_variety" feeds the variety review. */
  async correctionFeedback(
    userId: string,
    turnId: string,
    idx: number,
    input: z.infer<typeof CorrectionFeedbackSchema>,
  ) {
    const owns = await one<{ id: string; session_id: string }>(
      this.db,
      "select id, session_id from turns where id = $1 and user_id = $2",
      [turnId, userId],
    );
    if (!owns) throw new ApiError(404, "turn_not_found", "Answer not found");
    const reason = input.helpful ? "helpful" : (input.reason ?? "other");
    await this.db.tx(async (q) => {
      await q.query(
        `insert into disputes (id, user_id, kind, turn_id, correction_idx, reason, note, status)
         values ($1,$2,'correction',$3,$4,$5,$6,$7)
         on conflict (user_id, turn_id, correction_idx) where kind = 'correction'
         do update set reason = excluded.reason, note = excluded.note, status = excluded.status`,
        [newId(), userId, turnId, idx, reason, input.note ?? null, input.helpful ? "rejected" : "open"],
      );
      // "That wasn't wrong" per correction, for product analytics (the row above is what the guard reads).
      await emit(q, "correction.feedback", turnId, {
        user_id: userId,
        session_id: owns.session_id,
        helpful: input.helpful,
        reason,
      });
    });
    return { ok: true };
  }

  /** PUT /v1/sessions/:id/rating: was this lesson helpful? The latest answer wins (the canary guard reads it). */
  async rateSession(userId: string, sessionId: string, input: z.infer<typeof SessionRatingSchema>) {
    const s = await one<{ status: string }>(
      this.db,
      "select status from sessions where id = $1 and user_id = $2",
      [sessionId, userId],
    );
    if (!s) throw new ApiError(404, "session_not_found", "Lesson not found");
    if (s.status !== "ended") throw new ApiError(409, "session_not_ended", "Rate a lesson once it has ended");
    await this.db.query(
      `insert into session_ratings (session_id, user_id, helpful) values ($1, $2, $3)
       on conflict (session_id) do update set helpful = excluded.helpful, updated_at = now()`,
      [sessionId, userId, input.helpful],
    );
    return { session_id: sessionId, helpful: input.helpful };
  }

  /** GET /v1/home: what the app's first screen needs in one call. */
  async home(userId: string) {
    const last = await one<{
      session_id: string;
      status: string;
      body: { overall?: unknown };
      created_at: Date;
    }>(
      this.db,
      "select session_id, status, body, created_at from session_reports where user_id = $1 order by created_at desc limit 1",
      [userId],
    );
    // Learner days roll over at 04:00 in the learner's own time zone (LLD streaks).
    const { rows } = await this.db.query<{ day: string; today: string }>(
      `select distinct to_char(((s.ended_at at time zone coalesce(u.timezone, 'UTC')) - interval '4 hours')::date, 'YYYY-MM-DD') as day,
              to_char((($2::timestamptz at time zone coalesce(u.timezone, 'UTC')) - interval '4 hours')::date, 'YYYY-MM-DD') as today
       from sessions s join users u on u.id = s.user_id
       where s.user_id = $1 and s.status = 'ended' and s.billable_s >= 60 order by day desc limit 400`,
      [userId, this.now()],
    );
    const streakDays = countStreak(
      rows.map((r) => r.day),
      rows[0]?.today ?? null,
    );
    return {
      last_report: last
        ? {
            session_id: last.session_id,
            status: last.status,
            overall: last.body.overall ?? null,
            at: new Date(last.created_at).toISOString(),
          }
        : null,
      streak_days: streakDays,
      now: this.now().toISOString(),
    };
  }
}

/** Consecutive learner days ending today or yesterday (a streak survives until the day is over). */
export function countStreak(daysDesc: string[], today: string | null): number {
  if (!today || daysDesc.length === 0) return 0;
  const dayMs = 86_400_000;
  const t = Date.parse(`${today}T00:00:00Z`);
  let expect = Date.parse(`${daysDesc[0]}T00:00:00Z`);
  if (t - expect > dayMs) return 0;
  let n = 0;
  for (const d of daysDesc) {
    const v = Date.parse(`${d}T00:00:00Z`);
    if (v !== expect) break;
    n += 1;
    expect -= dayMs;
  }
  return n;
}
