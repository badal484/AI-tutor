import {
  firstAudio,
  providerErrors,
  providerFallbacks,
  tutorCutoffs,
  tutorTurns,
} from "../../platform/metrics.js";
import { json, must, one, type Db, type Queryable } from "../../db/db.js";
import { ApiError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { logger } from "../../lib/logger.js";
import { emit } from "../../platform/outbox.js";
import { signServiceToken } from "../../http/serviceToken.js";
import type { ConfigRegistry, AgentRegion } from "../config/registry.js";
import { DEFAULT_REGIONS, pickRegion } from "../config/registry.js";
import type { Mode, RuntimeConfig } from "../config/runtime.js";
import type { LessonPlan, LessonPlanner } from "../content/planner.js";
import type { StorageProvider } from "../storage/types.js";
import { metered, type UsageService } from "../usage/service.js";
import type { UsageBatch } from "./schemas.js";
import type { UsersService } from "../users/service.js";
import type { LearnerCards } from "./card.js";
import type { LiveKitGateway } from "./livekit.js";
import type { CreateSession, Signal, TurnIn } from "./schemas.js";

export interface SessionRow {
  id: string;
  user_id: string;
  mode: Mode;
  lesson_id: string | null;
  status: "created" | "live" | "ended" | "failed";
  end_reason: string | null;
  region: string;
  agent_name: string;
  livekit_room: string;
  device: string | null;
  release_variant: string;
  runtime_config: RuntimeConfig;
  engine_version: string | null;
  plan: LessonPlan | null;
  agent_epoch: number;
  fsm_seq: number;
  hb_seq: number;
  fsm_state: Record<string, unknown> | null;
  billable_s: number;
  last_heartbeat_at: Date | null;
  started_at: Date | null;
  ended_at: Date | null;
  created_at: Date;
}

export const MIN_START_SECONDS = 60; // refuse a session with less than a minute left
export const JOIN_TOKEN_TTL_S = 600; // LiveKit token: 10 minutes to join
export const STALE_CREATED_MS = 2 * 60_000; // created and never live for 2 minutes
export const STALE_HEARTBEAT_MS = 45_000; // live with no heartbeat for 45 s
export const PLAN_CACHE_MS = 24 * 3600_000; // a cached next_plan older than a day is rebuilt
const AGENT_FAIL_REASONS = new Set(["never_joined", "agent_lost", "stale", "agent_error"]);

export interface SessionsDeps {
  db: Db;
  usage: UsageService;
  users: UsersService;
  config: ConfigRegistry;
  planner: LessonPlanner;
  cards: LearnerCards;
  livekit: LiveKitGateway;
  storage: StorageProvider;
  serviceSecret: string | undefined;
  agentName: string;
  engineVersion: () => string | null; // the scoring engine version new sessions freeze
  now?: () => Date;
}

export function isStale(
  s: Pick<SessionRow, "status" | "created_at" | "last_heartbeat_at" | "started_at">,
  now: Date,
): boolean {
  if (s.status === "created") return now.getTime() - new Date(s.created_at).getTime() > STALE_CREATED_MS;
  const last = s.last_heartbeat_at ?? s.started_at ?? s.created_at;
  return now.getTime() - new Date(last).getTime() > STALE_HEARTBEAT_MS;
}

/**
 * Ends a session. Every path goes through here (agent /end, the app, LiveKit room_finished, takeover,
 * the sweeper): a conditional update on status, so only the first caller writes the final state and
 * the outbox event. Billing never moves here; billable_s only moves forward on heartbeats and /end.
 */
export async function endSession(
  q: Queryable,
  sessionId: string,
  reason: string,
  now: Date,
): Promise<{ ended: boolean; status?: string; room?: string }> {
  const turns = await one<{ n: number; scoreable: number }>(
    q,
    "select count(*)::int as n, count(*) filter (where scoreable)::int as scoreable from turns where session_id = $1",
    [sessionId],
  );
  const hasTurns = Number(turns?.n ?? 0) > 0;
  const status = hasTurns || !AGENT_FAIL_REASONS.has(reason) ? "ended" : "failed";
  const row = await one<{ id: string; user_id: string; livekit_room: string; mode: string }>(
    q,
    `update sessions set status = $2, end_reason = $3, ended_at = $4
     where id = $1 and status in ('created','live') returning id, user_id, livekit_room, mode`,
    [sessionId, status, reason, now],
  );
  if (!row) return { ended: false };
  if (hasTurns) {
    await emit(q, "session.ended", sessionId, {
      session_id: sessionId,
      user_id: row.user_id,
      mode: row.mode,
      reason,
      scoreable_turns: Number(turns?.scoreable ?? 0),
    });
  }
  return { ended: true, status, room: row.livekit_room };
}

export class SessionsService {
  private readonly now: () => Date;

  constructor(private readonly d: SessionsDeps) {
    this.now = d.now ?? (() => new Date());
  }

  private async regions(): Promise<AgentRegion[]> {
    return this.d.config.get<AgentRegion[]>("agent_regions", DEFAULT_REGIONS(this.d.agentName));
  }

  /** POST /v1/sessions (LLD session start and Edge-case review 1). */
  async create(userId: string, input: CreateSession) {
    if (this.d.livekit.id === "disabled") await this.d.livekit.joinToken({} as never);
    if (await this.d.config.kill("sessions")) {
      throw new ApiError(
        503,
        "sessions_paused",
        "Live sessions are paused for a moment. Please try again soon.",
        true,
      );
    }
    const now = this.now();
    const user = await this.d.users.get(userId);
    if (!user.adult_confirmed)
      throw new ApiError(403, "age_not_confirmed", "Confirm you are 18 or over first");
    const resolved = await this.d.config.resolve(userId, input.mode);
    // The learner's own correction strictness (Settings) wins over the mode default (LLD correction policy).
    const strict = await one<{ value: unknown }>(
      this.d.db,
      "select value from learner_params where user_id = $1 and key = 'strictness'",
      [userId],
    );
    const runtime: RuntimeConfig =
      strict && (strict.value === 0 || strict.value === 1 || strict.value === 2)
        ? { ...resolved, correction_policy: { ...resolved.correction_policy, strictness: strict.value } }
        : resolved;
    const region = pickRegion(await this.regions(), user.country);
    const toDelete: string[] = [];

    const created = await this.d.db.tx(async (q) => {
      await q.query("select pg_advisory_xact_lock(hashtextextended($1::text, 7))", [userId]);
      const open = await one<SessionRow>(
        q,
        "select * from sessions where user_id = $1 and status in ('created','live') for update",
        [userId],
      );
      if (open) {
        const stale = isStale(open, now);
        if (!stale && !input.takeover) {
          throw new ApiError(409, "session_active", "You already have a session open", false, {
            session_id: open.id,
            device: open.device,
          });
        }
        const ended = await endSession(q, open.id, stale ? "stale" : "replaced", now);
        if (ended.room) toDelete.push(ended.room);
      }
      // Balance read after the lock, inside the transaction, so two starts can't both see it unspent.
      const bal = await this.d.usage.balance(q, userId);
      if (bal.remainingSeconds < MIN_START_SECONDS) {
        throw new ApiError(402, "minutes_exhausted", "You've used this period's speaking minutes", false, {
          remaining_s: bal.remainingSeconds,
          period_end: bal.period.end.toISOString(),
        });
      }
      if (input.mode === "ielts_mock") {
        const used = await this.d.usage.mockTestsUsed(q, userId, bal.period.start);
        if (used >= bal.entitlement.mock_tests) {
          throw new ApiError(402, "mock_limit", "You've used this period's mock tests", false, {
            allowed: bal.entitlement.mock_tests,
            used,
          });
        }
      }
      const lesson = input.lesson_code
        ? await one<{ id: string; mode: Mode }>(
            q,
            "select id, mode from lessons where code = $1 and status = 'active'",
            [input.lesson_code],
          )
        : await one<{ id: string; mode: Mode }>(
            q,
            "select id, mode from lessons where mode = $1 and status = 'active' order by code limit 1",
            [input.mode],
          );
      if (input.lesson_code && (!lesson || lesson.mode !== input.mode)) {
        throw new ApiError(404, "lesson_not_found", "That lesson isn't available");
      }
      const plan = await metered(this.d.usage, q, { userId, reason: "lesson_plan" }, () =>
        this.planFor(q, userId, input.mode, now),
      );
      const id = newId();
      const room = `s_${id}`;
      const row = await must<SessionRow>(
        q,
        `insert into sessions (id, user_id, mode, lesson_id, status, region, agent_name, livekit_room, device,
           release_variant, runtime_config, engine_version, plan, created_at)
         values ($1,$2,$3,$4,'created',$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13) returning *`,
        [
          id,
          userId,
          input.mode,
          lesson?.id ?? null,
          region.region,
          region.agent_name,
          room,
          input.device ?? null,
          runtime.release_variant,
          json(runtime),
          this.d.engineVersion(),
          json(plan),
          now,
        ],
      );
      // For product analytics only: no workflow listens to it.
      await emit(q, "session.started", id, {
        session_id: id,
        user_id: userId,
        mode: input.mode,
        release_variant: runtime.release_variant,
        device: input.device ?? null,
      });
      return { row, remaining: bal.remainingSeconds, plan };
    });

    for (const room of toDelete) await this.d.livekit.deleteRoom(room);
    const card = await this.d.cards.card(this.d.db, userId);
    const token = await this.d.livekit.joinToken({
      room: created.row.livekit_room,
      identity: userId,
      agentName: created.row.agent_name,
      metadata: { session_id: created.row.id },
      ttlS: JOIN_TOKEN_TTL_S,
    });
    return {
      session: this.publicSession(created.row),
      livekit: {
        url: this.d.livekit.url,
        room: created.row.livekit_room,
        token,
        expires_at: new Date(now.getTime() + JOIN_TOKEN_TTL_S * 1000).toISOString(),
      },
      plan: {
        minutes: created.plan.minutes,
        questions: created.plan.questions.length,
        intro_line: created.plan.intro_line,
      },
      remaining_s: created.remaining,
      learner_card: card,
    };
  }

  /** Cached next_plan when it is fresh and for this mode; otherwise a new plan from the planner. */
  private async planFor(q: Queryable, userId: string, mode: Mode, now: Date): Promise<LessonPlan> {
    const cached = await one<{ next_plan: LessonPlan | null; next_plan_at: Date | null }>(
      q,
      "select next_plan, next_plan_at from learner_profiles where user_id = $1",
      [userId],
    );
    if (
      cached?.next_plan?.mode === mode &&
      cached.next_plan_at &&
      now.getTime() - new Date(cached.next_plan_at).getTime() < PLAN_CACHE_MS
    ) {
      await q.query("update learner_profiles set next_plan = null, next_plan_at = null where user_id = $1", [
        userId,
      ]);
      return cached.next_plan;
    }
    return this.d.planner.plan(q, userId, mode, { seed: `${userId}:${now.toISOString()}` });
  }

  publicSession(s: SessionRow) {
    return {
      id: s.id,
      mode: s.mode,
      status: s.status,
      end_reason: s.end_reason,
      region: s.region,
      release_variant: s.release_variant,
      billable_s: s.billable_s,
      created_at: new Date(s.created_at).toISOString(),
      started_at: s.started_at ? new Date(s.started_at).toISOString() : null,
      ended_at: s.ended_at ? new Date(s.ended_at).toISOString() : null,
    };
  }

  async getOwned(userId: string, sessionId: string): Promise<SessionRow> {
    const s = await one<SessionRow>(this.d.db, "select * from sessions where id = $1 and user_id = $2", [
      sessionId,
      userId,
    ]);
    if (!s) throw new ApiError(404, "session_not_found", "Session not found");
    return s;
  }

  async list(userId: string, limit: number, before: string | null) {
    const { rows } = await this.d.db.query<SessionRow & { report_status: string | null }>(
      `select s.*, r.status as report_status from sessions s left join session_reports r on r.session_id = s.id
       where s.user_id = $1 and ($2::timestamptz is null or s.created_at < $2) and s.status in ('live','ended')
       order by s.created_at desc limit $3`,
      [userId, before, limit],
    );
    return {
      items: rows.map((r) => ({ ...this.publicSession(r), report_status: r.report_status })),
      next_before: rows.length === limit ? new Date(rows[rows.length - 1]!.created_at).toISOString() : null,
    };
  }

  /** The learner or the app ends a session. */
  async endByUser(userId: string, sessionId: string) {
    await this.getOwned(userId, sessionId);
    const r = await this.d.db.tx((q) => endSession(q, sessionId, "user_ended", this.now()));
    if (r.room) await this.d.livekit.deleteRoom(r.room);
    return this.publicSession(await this.getOwned(userId, sessionId));
  }

  async report(userId: string, sessionId: string) {
    const s = await this.getOwned(userId, sessionId);
    const r = await one<{ status: string; report_version: number; body: unknown; updated_at: Date }>(
      this.d.db,
      "select status, report_version, body, updated_at from session_reports where session_id = $1",
      [sessionId],
    );
    if (!r) return { status: s.status === "ended" ? "pending" : s.status, report: null };
    const rating = await one<{ helpful: boolean }>(
      this.d.db,
      "select helpful from session_ratings where session_id = $1",
      [sessionId],
    );
    return {
      status: r.status,
      report_version: r.report_version,
      report: r.body,
      rating: rating?.helpful ?? null,
    };
  }

  // ---- Agent (/internal) ------------------------------------------------------------------

  private async load(sessionId: string, q: Queryable = this.d.db): Promise<SessionRow> {
    const s = await one<SessionRow>(q, "select * from sessions where id = $1", [sessionId]);
    if (!s) throw new ApiError(404, "session_not_found", "Session not found");
    return s;
  }

  /** An /internal write from an agent whose epoch is behind is refused, so the old agent stops. */
  private fence(s: SessionRow, epoch: number | null): void {
    if (epoch === null || epoch !== s.agent_epoch) {
      throw new ApiError(409, "stale_agent", "A newer agent owns this session", false, {
        epoch: s.agent_epoch,
      });
    }
  }

  /**
   * GET /internal/sessions/:id/bootstrap: the agent's first call. Increments the epoch (fencing any
   * earlier agent), marks the session live and returns everything the agent needs to run or resume.
   */
  async bootstrap(sessionId: string) {
    const now = this.now();
    const s = await one<SessionRow>(
      this.d.db,
      `update sessions set agent_epoch = agent_epoch + 1,
         status = 'live', started_at = coalesce(started_at, $2), last_heartbeat_at = $2
       where id = $1 and status in ('created','live') returning *`,
      [sessionId, now],
    );
    if (!s) {
      const old = await this.load(sessionId);
      throw new ApiError(409, "session_closed", "This session has ended", false, {
        status: old.status,
        reason: old.end_reason,
      });
    }
    const [card, consents, bal, recent, last, prior] = await Promise.all([
      this.d.cards.card(this.d.db, s.user_id),
      this.d.users.consents(s.user_id),
      this.d.usage.balance(this.d.db, s.user_id),
      this.d.db.query<{
        idx: number;
        speaker: string;
        text: string;
        question_id: string | null;
        part: number | null;
      }>(
        "select idx, speaker, text, question_id, part from turns where session_id = $1 order by idx desc limit 6",
        [sessionId],
      ),
      one<{ idx: number | null }>(this.d.db, "select max(idx) as idx from turns where session_id = $1", [
        sessionId,
      ]),
      // The recording-and-scoring notice is spoken in a learner's first session (Global-readiness review).
      one<{ n: number }>(
        this.d.db,
        "select count(*)::int as n from sessions where user_id = $1 and id <> $2 and status = 'ended'",
        [s.user_id, sessionId],
      ),
    ]);
    const serviceToken = this.d.serviceSecret
      ? signServiceToken(this.d.serviceSecret, { sid: s.id, epoch: s.agent_epoch })
      : null;
    return {
      session_id: s.id,
      user_id: s.user_id,
      mode: s.mode,
      epoch: s.agent_epoch,
      service_token: serviceToken,
      fsm_seq: Number(s.fsm_seq),
      hb_seq: Number(s.hb_seq),
      fsm_state: s.fsm_state,
      resume_idx: last?.idx === null || last?.idx === undefined ? 0 : Number(last.idx) + 1,
      recent_turns: recent.rows.reverse(),
      runtime_config: s.runtime_config,
      plan: s.plan,
      learner_card: card,
      // Without audio_storage consent, audio is kept only until its answer is scored (Edge-case 6).
      audio_mode: consents.audio_storage ? "stored" : "transient",
      billable_s: s.billable_s,
      remaining_s: bal.remainingSeconds,
      max_session_s: s.runtime_config.max_session_s,
      first_session: Number(prior?.n ?? 0) === 0,
    };
  }

  /** Where a turn's audio is kept: under the user's prefix, or tmp/ when audio is not to be kept. */
  audioKey(s: SessionRow, idx: number, transient: boolean, ext: string): string {
    const base = `${s.user_id}/${s.id}/${idx}.${ext}`;
    return transient ? `tmp/${base}` : `audio/${base}`;
  }

  /** POST /internal/sessions/:id/turns/:idx/audio: the agent sends the turn's audio; we store it. */
  async uploadTurnAudio(
    sessionId: string,
    epoch: number | null,
    idx: number,
    body: Buffer,
    contentType: string,
  ) {
    const s = await this.load(sessionId);
    this.fence(s, epoch);
    if (s.status !== "live") throw new ApiError(409, "session_closed", "This session has ended");
    if (body.length === 0) throw new ApiError(422, "audio_missing", "Empty audio body");
    const consents = await this.d.users.consents(s.user_id);
    const ext = contentType.includes("wav")
      ? "wav"
      : contentType.includes("mp4") || contentType.includes("m4a")
        ? "m4a"
        : "webm";
    const key = this.audioKey(s, idx, !consents.audio_storage, ext);
    const obj = await this.d.storage.put(key, body, contentType);
    return { audio_key: obj.key, audio_file_id: obj.fileId ?? null, bytes: obj.bytes };
  }

  /** POST /internal/sessions/:id/turns: idempotent on (session, idx); the first write wins. */
  /** A health signal from the agent: counted in metrics; a cut-off is also counted on the session. */
  async signal(sessionId: string, epoch: number | null, sig: Signal): Promise<void> {
    const s = await this.load(sessionId);
    this.fence(s, epoch);
    if (sig.kind === "turn_cutoff") {
      tutorCutoffs.inc({ mode: s.mode, cefr: sig.cefr, variant: s.release_variant });
      // Per session as well, for the canary guard's cut-off rate.
      await this.d.db.query("update sessions set cutoffs = cutoffs + 1 where id = $1", [sessionId]);
    } else if (sig.kind === "fallback") {
      providerFallbacks.inc({ adapter: sig.adapter, provider: sig.provider ?? "unknown" });
    } else {
      providerErrors.inc({ provider: sig.provider, kind: sig.error_kind });
    }
  }

  async saveTurn(sessionId: string, epoch: number | null, t: TurnIn) {
    return this.d.db.tx(async (q) => {
      const s = await this.load(sessionId, q);
      this.fence(s, epoch);
      if (t.audio_key && !t.audio_key.includes(`${s.user_id}/${s.id}/`)) {
        throw new ApiError(422, "audio_key_mismatch", "audio_key belongs to another session");
      }
      const id = newId();
      const ins = await one<{ id: string }>(
        q,
        `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, audio_key, audio_file_id,
           start_ms, end_ms, words, question_id, question_text, part, scoreable, interrupted, latency)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18::jsonb)
         on conflict (session_id, idx, session_created_at) do nothing returning id`,
        [
          id,
          s.id,
          s.created_at,
          s.user_id,
          t.idx,
          t.speaker,
          t.text,
          t.audio_key,
          t.audio_file_id,
          t.start_ms,
          t.end_ms,
          json(t.words),
          t.question_id,
          t.question_text,
          t.part,
          t.scoreable,
          t.interrupted,
          t.latency ? json(t.latency) : null,
        ],
      );
      if (!ins) {
        const existing = await must<{ id: string }>(
          q,
          "select id from turns where session_id = $1 and idx = $2",
          [s.id, t.idx],
        );
        return { turn_id: existing.id, created: false };
      }
      if (t.speaker === "tutor") observeTutorTurn(s, t.interrupted, t.latency);
      if (t.speaker === "student") {
        await emit(q, "turn.completed", s.id, {
          session_id: s.id,
          user_id: s.user_id,
          turn_id: id,
          idx: t.idx,
          scoreable: t.scoreable && !!t.audio_key,
        });
      }
      return { turn_id: id, created: true };
    });
  }

  /**
   * POST /internal/sessions/:id/heartbeat every 15 s. Applies only a higher hb_seq from the current
   * epoch; bills the forward movement of billable_s, capped by wall time; answers continue or stop.
   */
  async heartbeat(
    sessionId: string,
    epoch: number | null,
    hbSeq: number,
    billableS: number,
    usage?: UsageBatch,
  ) {
    const now = this.now();
    return this.d.db.tx(async (q) => {
      const s = await this.load(sessionId, q);
      this.fence(s, epoch);
      if (usage) await this.recordAgentUsage(q, s, [usage]);
      if (s.status !== "live") {
        return { applied: false, continue: false, reason: s.end_reason ?? s.status, remaining_s: 0 };
      }
      const wall = s.started_at
        ? Math.floor((now.getTime() - new Date(s.started_at).getTime()) / 1000) + 5
        : 0;
      const billable = Math.max(s.billable_s, Math.min(billableS, wall));
      const upd = await one<{ id: string }>(
        q,
        `update sessions set hb_seq = $3, billable_s = $4, last_heartbeat_at = $5
         where id = $1 and agent_epoch = $2 and hb_seq < $3 and status = 'live'
         returning id`,
        [sessionId, epoch, hbSeq, billable, now],
      );
      if (!upd) {
        const bal = await this.d.usage.balance(q, s.user_id);
        return { applied: false, continue: bal.remainingSeconds > 0, remaining_s: bal.remainingSeconds };
      }
      const delta = billable - s.billable_s;
      if (delta > 0) {
        await this.d.usage.record(q, {
          userId: s.user_id,
          sessionId: s.id,
          kind: "voice_s",
          quantity: delta,
          provider: "livekit",
          model: "agent",
          idemKey: `${s.id}:hb:${s.agent_epoch}:${hbSeq}`,
          at: now,
        });
      }
      const bal = await this.d.usage.balance(q, s.user_id);
      const warn = bal.allowanceSeconds > 0 && bal.usedSeconds >= 0.8 * bal.allowanceSeconds;
      if (bal.remainingSeconds <= 0) {
        return {
          applied: true,
          continue: false,
          reason: "minutes_exhausted",
          remaining_s: 0,
          warn_low_minutes: true,
        };
      }
      if (billable >= s.runtime_config.max_session_s) {
        return {
          applied: true,
          continue: false,
          reason: "max_duration",
          remaining_s: bal.remainingSeconds,
          warn_low_minutes: warn,
        };
      }
      return { applied: true, continue: true, remaining_s: bal.remainingSeconds, warn_low_minutes: warn };
    });
  }

  /** POST /internal/sessions/:id/events: state-machine snapshots, ordered by fsm_seq within an epoch. */
  async event(
    sessionId: string,
    epoch: number | null,
    fsmSeq: number,
    kind: string,
    state: Record<string, unknown>,
    data?: Record<string, unknown>,
  ) {
    const s = await this.load(sessionId);
    this.fence(s, epoch);
    const r = await this.d.db.tx(async (q) => {
      const u = await q.query(
        `update sessions set fsm_seq = $3, fsm_state = $4::jsonb
         where id = $1 and agent_epoch = $2 and fsm_seq < $3 and status = 'live'`,
        [sessionId, epoch, fsmSeq, json({ ...state, last_event: kind })],
      );
      // Learner memory reads drills, retries and live corrections back at wrap-up (LLD apply_session).
      if (u.rowCount > 0 && kind !== "state") {
        await q.query(
          `insert into session_events (id, session_id, user_id, epoch, fsm_seq, kind, data)
           values ($1,$2,$3,$4,$5,$6,$7::jsonb) on conflict (session_id, epoch, fsm_seq) do nothing`,
          [newId(), sessionId, s.user_id, epoch ?? 0, fsmSeq, kind, json(data ?? {})],
        );
      }
      return u;
    });
    if (r.rowCount === 0) {
      const cur = await this.load(sessionId);
      this.fence(cur, epoch); // the epoch moved between the read and the write
      return { applied: false };
    }
    return { applied: true };
  }

  /** The agent's provider usage, written once per (epoch, batch) even if the agent sends it again. */
  private async recordAgentUsage(
    q: Queryable,
    s: { id: string; user_id: string; agent_epoch: number | null },
    batches: UsageBatch[],
  ) {
    for (const b of batches) {
      await this.d.usage.recordUses(
        q,
        { userId: s.user_id, sessionId: s.id, reason: "live_lesson" },
        `${s.id}:agent:${s.agent_epoch ?? 0}:${b.batch}`,
        b.items,
      );
    }
  }

  /** POST /internal/sessions/:id/end: the agent's final billable seconds, then the shared end path. */
  async endByAgent(
    sessionId: string,
    epoch: number | null,
    reason: string,
    billableS?: number,
    usage?: UsageBatch[],
  ) {
    const now = this.now();
    const r = await this.d.db.tx(async (q) => {
      const s = await this.load(sessionId, q);
      this.fence(s, epoch);
      if (usage?.length) await this.recordAgentUsage(q, s, usage);
      if (billableS !== undefined && s.status === "live") {
        const wall = s.started_at
          ? Math.floor((now.getTime() - new Date(s.started_at).getTime()) / 1000) + 5
          : 0;
        const billable = Math.max(s.billable_s, Math.min(billableS, wall));
        if (billable > s.billable_s) {
          await q.query("update sessions set billable_s = $2 where id = $1", [s.id, billable]);
          await this.d.usage.record(q, {
            userId: s.user_id,
            sessionId: s.id,
            kind: "voice_s",
            quantity: billable - s.billable_s,
            provider: "livekit",
            model: "agent",
            idemKey: `${s.id}:end`,
            at: now,
          });
        }
      }
      return endSession(q, sessionId, reason, now);
    });
    return { ended: r.ended, status: r.status ?? (await this.load(sessionId)).status };
  }

  /** POST /webhooks/livekit: room_finished is the fast path for a session nobody ended. */
  async onLiveKitEvent(event: string, room: string | null) {
    if (event !== "room_finished" || !room) return { handled: false };
    const s = await one<{ id: string }>(this.d.db, "select id from sessions where livekit_room = $1", [room]);
    if (!s) return { handled: false };
    const r = await this.d.db.tx((q) => endSession(q, s.id, "room_finished", this.now()));
    return { handled: r.ended };
  }

  /** Playback of one of the learner's own answers, if the audio is kept. */
  async turnAudio(userId: string, sessionId: string, idx: number) {
    await this.getOwned(userId, sessionId);
    const t = await one<{ audio_key: string | null; audio_file_id: string | null }>(
      this.d.db,
      "select audio_key, audio_file_id from turns where session_id = $1 and idx = $2 and speaker = 'student'",
      [sessionId, idx],
    );
    if (!t?.audio_key || t.audio_key.startsWith("tmp/")) {
      throw new ApiError(404, "audio_not_kept", "The recording of this answer isn't kept");
    }
    const obj = { key: t.audio_key, fileId: t.audio_file_id ?? undefined };
    const url = await this.d.storage.signedUrl(obj, 300);
    if (url) return { url };
    return { body: await this.d.storage.get(obj), contentType: audioType(t.audio_key) };
  }
}

/** The playback type for a stored answer, from the extension uploadTurnAudio gave its key. */
export function audioType(key: string): string {
  if (key.endsWith(".wav")) return "audio/wav";
  if (key.endsWith(".m4a")) return "audio/mp4";
  return "audio/webm";
}

/**
 * stuck_session_sweeper (Edge-case review 3), every 5 minutes: never-joined sessions fail, lost agents
 * end, and ended sessions with scoreable turns but no report get their session.ended event again.
 */
export async function sweepSessions(db: Db, now: Date, limit = 200) {
  const out = { never_joined: 0, agent_lost: 0, reemitted: 0 };
  await db.tx(async (q) => {
    const { rows: stuck } = await q.query<{ id: string; status: string }>(
      `select id, status from sessions
       where (status = 'created' and started_at is null and created_at < $1)
          or (status = 'live' and coalesce(last_heartbeat_at, started_at, created_at) < $2)
       order by created_at limit $3 for update skip locked`,
      [new Date(now.getTime() - 10 * 60_000), new Date(now.getTime() - 90_000), limit],
    );
    for (const s of stuck) {
      const reason = s.status === "created" ? "never_joined" : "agent_lost";
      const r = await endSession(q, s.id, reason, now);
      if (r.ended) out[reason] += 1;
    }
    const { rows: orphans } = await q.query<{
      id: string;
      user_id: string;
      mode: string;
      end_reason: string;
    }>(
      `select s.id, s.user_id, s.mode, s.end_reason from sessions s
       where s.status = 'ended' and s.ended_at < $1 and s.ended_at > $2
         and exists (select 1 from turns t where t.session_id = s.id and t.scoreable)
         and not exists (select 1 from session_reports r where r.session_id = s.id)
         and not exists (select 1 from outbox o where o.aggregate_id = s.id::text and o.event = 'session.ended'
                         and (o.dispatched_at is null or o.created_at > $1))
       limit $3`,
      [new Date(now.getTime() - 30 * 60_000), new Date(now.getTime() - 7 * 86_400_000), limit],
    );
    for (const s of orphans) {
      await emit(q, "session.ended", s.id, {
        session_id: s.id,
        user_id: s.user_id,
        mode: s.mode,
        reason: s.end_reason,
        resweep: true,
      });
      out.reemitted += 1;
    }
  });
  if (out.never_joined + out.agent_lost + out.reemitted > 0) logger.info(out, "session sweeper");
  return out;
}

const HOPS: Record<string, string> = {
  eot_ms: "eot",
  transcription_ms: "stt",
  llm_ttft_ms: "llm_ttft",
  tts_ttfb_ms: "tts_ttfb",
  e2e_ms: "e2e",
};

/** Feeds tutor_first_audio_ms and tutor_turns_total from the hops the agent measured for this turn. */
function observeTutorTurn(
  s: { mode: string; release_variant: string; region: string },
  interrupted: boolean | undefined,
  latency: Record<string, number> | null | undefined,
): void {
  const labels = { mode: s.mode, variant: s.release_variant, region: s.region };
  tutorTurns.inc({ mode: s.mode, variant: s.release_variant, interrupted: interrupted ? "yes" : "no" });
  for (const [k, v] of Object.entries(latency ?? {})) {
    const hop = HOPS[k];
    if (hop && Number.isFinite(v) && v >= 0) firstAudio.observe({ ...labels, hop }, v);
  }
}
