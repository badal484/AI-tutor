import { metered, UsageService } from "../modules/usage/service.js";
import { logger } from "../lib/logger.js";
import { calibrationIds } from "../modules/assessment/calibration/model.js";
import { json, one, type Queryable } from "../db/db.js";
import { normalizeAudio } from "../lib/audio.js";
import { NonRetryableError } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { DEFAULT_GATE, overall, type PublishedAgreement } from "../modules/assessment/aggregate.js";
import {
  engineVersions,
  scoreAnswer,
  type PipelineDeps,
  type StepStore,
} from "../modules/assessment/pipeline.js";
import {
  CRITERIA,
  type AnswerScore,
  type FlaggedItem,
  type PatternCheck,
  type RubricResult,
} from "../modules/assessment/types.js";
import type { Mode } from "../modules/config/runtime.js";
import { TAXONOMY_BY_KEY } from "../modules/content/taxonomy.js";
import { emit } from "../platform/outbox.js";
import { RetryLater, type JobInput, type WorkflowDef } from "../platform/jobs.js";
import type { WorkflowDeps } from "./deps.js";
import { annotate, withTraceTags } from "../platform/tracing.js";
import { shortHash, unitHash } from "../lib/hash.js";
import { SHADOW } from "../modules/releases/shadow.js";

/** assessment_steps as the pipeline's step store, so a retried score_answer skips finished steps. */
export class PgStepStore implements StepStore {
  constructor(private readonly q: Queryable) {}
  async get<T>(answerId: string, stepKey: string): Promise<T | null> {
    const r = await one<{ output: T }>(
      this.q,
      "select output from assessment_steps where answer_id = $1 and step_key = $2",
      [answerId, stepKey],
    );
    return r ? r.output : null;
  }
  async save(answerId: string, stepKey: string, output: unknown): Promise<void> {
    await this.q.query(
      `insert into assessment_steps (answer_id, step_key, output) values ($1, $2, $3::jsonb)
       on conflict (answer_id, step_key) do update set output = excluded.output`,
      [answerId, stepKey, json(output)],
    );
  }
}

interface TurnForScoring {
  id: string;
  session_id: string;
  user_id: string;
  idx: number;
  scoreable: boolean;
  audio_key: string | null;
  audio_file_id: string | null;
  question_text: string | null;
  part: number | null;
}

export interface StoredScore extends AnswerScore {
  corrections: FlaggedItem[]; // kind "error" only: variety and style differences are never corrected
  pattern_checks?: PatternCheck[]; // rubric v2, for the learner's open mistakes only
}

/** Score one turn with the current pipeline; returns the stored assessment. */
const fallbackUsage = new WeakMap<WorkflowDeps, UsageService>();
function usageOf(d: WorkflowDeps): UsageService {
  if (d.usage) return d.usage;
  let u = fallbackUsage.get(d);
  if (!u) fallbackUsage.set(d, (u = new UsageService(d.now)));
  return u;
}

export async function scoreTurn(d: WorkflowDeps, turnId: string, opts: { supersede?: boolean } = {}) {
  const turn = await one<TurnForScoring>(
    d.db,
    "select id, session_id, user_id, idx, scoreable, audio_key, audio_file_id, question_text, part from turns where id = $1",
    [turnId],
  );
  if (!turn) throw new NonRetryableError(`turn ${turnId} not found`);
  // The rubric's llm.call span carries the learner's hash, so deleting the learner finds it in Langfuse.
  return withTraceTags({ sessionId: turn.session_id, userIdHash: shortHash(turn.user_id) }, () =>
    metered(
      usageOf(d),
      d.db,
      { userId: turn.user_id, sessionId: turn.session_id, reason: "score_answer" },
      () => scoreLoadedTurn(d, turn, opts),
    ),
  );
}

async function scoreLoadedTurn(d: WorkflowDeps, turn: TurnForScoring, opts: { supersede?: boolean }) {
  if (!turn.scoreable) return { skipped: "not_scoreable" };
  const steps = new PgStepStore(d.db);
  const deps: PipelineDeps = { ...(await d.pipeline()), steps };
  const { engineVersion, stepKeys } = engineVersions(deps);
  const existing = await one<{ status: string }>(
    d.db,
    "select status from assessments where turn_id = $1 and engine_version = $2",
    [turn.id, engineVersion],
  );
  if (existing?.status === "done") return { skipped: "already_scored", engine_version: engineVersion };

  const upsert = async (
    status: string,
    score: StoredScore | null,
    error: string | null,
    durationS: number | null,
  ) => {
    await d.db.tx(async (q) => {
      if (opts.supersede && status !== "pending") {
        await q.query(
          "update assessments set status = 'superseded' where turn_id = $1 and engine_version <> $2 and status in ('done','failed')",
          [turn.id, engineVersion],
        );
      }
      await q.query(
        `insert into assessments (id, turn_id, session_id, user_id, engine_version, status, duration_s, score, error)
         values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
         on conflict (turn_id, engine_version) do update set status = excluded.status, duration_s = excluded.duration_s,
           score = excluded.score, error = excluded.error`,
        [
          newId(),
          turn.id,
          turn.session_id,
          turn.user_id,
          engineVersion,
          status,
          durationS,
          score ? json(score) : null,
          error,
        ],
      );
    });
  };

  if (!turn.audio_key) {
    await upsert("failed", null, "audio_missing", null);
    return { status: "failed", reason: "audio_missing" };
  }
  await upsert("pending", null, null, null);
  const raw = await d.storage.get({ key: turn.audio_key, fileId: turn.audio_file_id ?? undefined });
  const { wav } = await normalizeAudio(raw, d.ffmpegPath);
  const part = (turn.part === 1 || turn.part === 2 || turn.part === 3 ? turn.part : 1) as 1 | 2 | 3;
  // The learner's top five open mistakes, so the rubric can see correct use (LLD FSRS evidence).
  const { rows: open } = await d.db.query<{ mistake_key: string }>(
    `select mistake_key from mistakes where user_id = $1 and status in ('open','practising')
     order by occurrences desc, last_seen_at desc limit 5`,
    [turn.user_id],
  );
  const openPatterns = open
    .map((m) => ({ key: m.mistake_key, description: TAXONOMY_BY_KEY.get(m.mistake_key)?.description ?? "" }))
    .filter((p) => p.description && !p.key.endsWith(":other"));
  const score = await scoreAnswer(deps, {
    answerId: turn.id,
    wav,
    context: { part, question: turn.question_text ?? "", openPatterns },
  });
  const rubric = await steps.get<RubricResult>(turn.id, stepKeys.rubric);
  const stored: StoredScore = {
    ...score,
    corrections: (rubric?.out.errors ?? []).filter((e) => e.kind === "error"),
    pattern_checks: (rubric?.out.pattern_checks ?? []).filter((c) =>
      openPatterns.some((p) => p.key === c.mistake_key),
    ),
  };
  await upsert(
    score.status,
    stored,
    score.failure ? `${score.failure.step}: ${score.failure.message}` : null,
    score.durationS,
  );
  if (score.status === "done") {
    await shadowScore(
      d,
      turn,
      deps,
      engineVersion,
      {
        answerId: turn.id,
        wav,
        context: { part, question: turn.question_text ?? "", openPatterns },
      },
      stored,
    );
  }

  // Without audio_storage consent the recording lives only until its answer is scored (Edge-case 6).
  if (turn.audio_key.startsWith("tmp/")) {
    await d.storage
      .delete({ key: turn.audio_key, fileId: turn.audio_file_id ?? undefined })
      .catch(() => undefined);
    await d.db.query("update turns set audio_key = null, audio_file_id = null where id = $1", [turn.id]);
  }
  return { status: score.status, engine_version: engineVersion };
}

/**
 * A calibration release in shadow scores every live answer in parallel (LLD shadow and canary). Its row
 * has its own engine version and status superseded, so the learner sees only the stable score. The
 * transcript, pronunciation and rubric steps are already stored for this answer, so only the
 * calibration step runs again and no provider is called. A failure here never touches the stable score.
 */
async function shadowScore(
  d: WorkflowDeps,
  turn: TurnForScoring,
  deps: PipelineDeps,
  stableEngine: string,
  input: Parameters<typeof scoreAnswer>[1],
  stable: StoredScore,
) {
  if (!d.calibrations) return;
  try {
    const { rows } = await d.db.query<{ id: string; to_version: string }>(
      "select id, to_version from releases where status = 'shadow' and kind = 'calibration' order by started_at",
    );
    for (const rel of rows) {
      const ids = calibrationIds(rel.to_version);
      if (!ids) continue;
      const models = await d.calibrations.models(ids);
      const candidate: PipelineDeps = { ...deps, calibration: { ...deps.calibration, ...models } };
      const { engineVersion } = engineVersions(candidate);
      if (engineVersion === stableEngine) continue;
      const score = await scoreAnswer(candidate, input);
      if (score.status !== "done") continue;
      const row: StoredScore & { shadow_release: string } = {
        ...score,
        corrections: stable.corrections,
        pattern_checks: stable.pattern_checks,
        shadow_release: rel.id,
      };
      // If this engine version is already live for the turn (promoted, then rescored), leave that row alone.
      await d.db.query(
        `insert into assessments (id, turn_id, session_id, user_id, engine_version, status, duration_s, score)
         values ($1,$2,$3,$4,$5,'superseded',$6,$7::jsonb)
         on conflict (turn_id, engine_version) do update set score = excluded.score, duration_s = excluded.duration_s
         where assessments.status = 'superseded'`,
        [newId(), turn.id, turn.session_id, turn.user_id, engineVersion, score.durationS, json(row)],
      );
      await sampleForAudit(d, turn, rel.id);
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message, turn: turn.id }, "shadow scoring failed");
  }
}

/**
 * A few shadow-scored answers go to the Grading page, so the shadow guard can compare both versions
 * with human grades. Only answers whose audio is kept and whose learner allows model improvement.
 */
export async function sampleForAudit(
  d: Pick<WorkflowDeps, "db">,
  turn: Pick<TurnForScoring, "id" | "user_id" | "audio_key" | "audio_file_id" | "question_text" | "part">,
  releaseId: string,
  rate: number = SHADOW.auditRate,
) {
  if (!turn.audio_key || turn.audio_key.startsWith("tmp/")) return false;
  if (unitHash(`audit:${releaseId}:${turn.id}`) >= rate) return false;
  const consent = await one<{ granted: boolean }>(
    d.db,
    "select granted from consents where user_id = $1 and kind = 'model_improvement' order by created_at desc limit 1",
    [turn.user_id],
  );
  if (!consent?.granted) return false;
  const t = await one<{ text: string }>(d.db, "select text from turns where id = $1", [turn.id]);
  await d.db.query(
    `insert into eval_items (id, kind, source, user_id, turn_id, payload)
     select $1, 'answer', 'audit', $2, $3, $4::jsonb
      where not exists (select 1 from eval_items where turn_id = $3)`,
    [
      newId(),
      turn.user_id,
      turn.id,
      json({
        audio_key: turn.audio_key,
        audio_file_id: turn.audio_file_id,
        question: turn.question_text,
        part: turn.part,
        transcript: t?.text ?? "",
        release_id: releaseId,
      }),
    ],
  );
  return true;
}

const IELTS_TO_CEFR: [number, string][] = [
  [8.5, "C2"],
  [7, "C1"],
  [5.5, "B2"],
  [4, "B1"],
  [3, "A2"],
  [0, "A1"],
];
export const cefrFromBand = (band: number): string => IELTS_TO_CEFR.find(([min]) => band >= min)![1];

interface ReportInput {
  session: {
    id: string;
    mode: Mode;
    user_id: string;
    ended_at: Date | null;
    created_at: Date;
    billable_s: number;
  };
  turns: { id: string; idx: number; question_text: string | null; part: number | null; text: string }[];
  scores: Map<string, { status: string; score: StoredScore | null }>;
  published: PublishedAgreement;
}

/** The session report the app shows: bands or a range, per-answer detail and the corrections. */
export function buildReport({ session, turns, scores, published }: ReportInput) {
  const answers: AnswerScore[] = [];
  for (const t of turns) {
    const s = scores.get(t.id);
    if (s?.score) answers.push(s.score);
  }
  const { criteria, result } = overall(answers, { ...DEFAULT_GATE, published });
  const unscored = turns.filter((t) => !scores.get(t.id) || scores.get(t.id)!.status === "pending").length;
  const failed = turns.filter((t) => scores.get(t.id)?.status === "failed").length;
  return {
    session_id: session.id,
    mode: session.mode,
    speaking_seconds: session.billable_s,
    scored_seconds: Math.round(result.scoredSeconds),
    overall: {
      band: result.overallBand,
      range: result.range,
      public: result.gatePassed,
      why_range_only: result.gatePassed ? [] : result.gateReasons,
    },
    criteria: Object.fromEntries(
      CRITERIA.filter((c) => criteria[c]).map((c) => {
        const x = criteria[c]!;
        return [
          c,
          {
            band: x.band,
            range: [x.ciLow, x.ciHigh],
            evidence: x.evidence,
            answers: x.answers,
            calibrated: x.calibrated,
          },
        ];
      }),
    ),
    answers: turns.map((t) => {
      const s = scores.get(t.id);
      return {
        turn_id: t.id,
        idx: t.idx,
        part: t.part,
        question: t.question_text,
        transcript: t.text,
        status: s?.status ?? "pending",
        bands: s?.score
          ? Object.fromEntries(CRITERIA.map((c) => [c, s.score!.criteria[c]?.band ?? null]))
          : null,
        flags: s?.score?.flags ?? [],
        corrections: s?.score?.corrections ?? [],
      };
    }),
    unscored_answers: unscored,
    failed_answers: failed,
  };
}

async function loadReportInput(
  q: Queryable,
  sessionId: string,
  published: PublishedAgreement,
): Promise<ReportInput | null> {
  const session = await one<ReportInput["session"]>(
    q,
    "select id, mode, user_id, ended_at, created_at, billable_s from sessions where id = $1",
    [sessionId],
  );
  if (!session) return null;
  const { rows: turns } = await q.query<ReportInput["turns"][number]>(
    "select id, idx, question_text, part, text from turns where session_id = $1 and scoreable order by idx",
    [sessionId],
  );
  // The newest non-superseded assessment per turn.
  const { rows } = await q.query<{ turn_id: string; status: string; score: StoredScore | null }>(
    `select distinct on (turn_id) turn_id, status, score from assessments
     where session_id = $1 and status <> 'superseded' order by turn_id, created_at desc`,
    [sessionId],
  );
  return {
    session,
    turns,
    scores: new Map(rows.map((r) => [r.turn_id, { status: r.status, score: r.score }])),
    published,
  };
}

/** Write (or rewrite) the report; returns its status and version. */
export async function writeReport(d: WorkflowDeps, q: Queryable, sessionId: string, bump: boolean) {
  const input = await loadReportInput(q, sessionId, await d.published());
  if (!input) throw new NonRetryableError(`session ${sessionId} not found`);
  const body = buildReport(input);
  const status = body.unscored_answers > 0 ? "partial" : "ready";
  const r = await one<{ report_version: number; status: string }>(
    q,
    `insert into session_reports (session_id, user_id, report_version, status, body) values ($1,$2,1,$3,$4::jsonb)
     on conflict (session_id) do update set body = excluded.body, status = excluded.status,
       report_version = session_reports.report_version + $5
     returning report_version, status`,
    [sessionId, input.session.user_id, status, json(body), bump ? 1 : 0],
  );
  annotate({ report_version: r!.report_version, partial: status === "partial" });
  return { status, version: r!.report_version, body, input };
}

const SCORE_WAIT_MS = 5 * 60_000; // wrapup waits up to 5 minutes for answers still being scored
const WAIT_STEP_MS = 20_000;
const PARTIAL_REFRESH_MS = 10 * 60_000;

export function assessmentWorkflows(d: WorkflowDeps): WorkflowDef<JobInput>[] {
  const scoreAnswerDef: WorkflowDef<JobInput> = {
    name: "score_answer",
    idemKey: (i) => `${String(i.turn_id)}:${String(i.engine_version ?? "current")}`,
    retries: 3,
    backoff: { factor: 2, maxSeconds: 120 },
    timeoutSeconds: 600,
    concurrency: { expression: "input.session_id", maxRuns: 4, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      if (i.scoreable === false) return { skipped: "not_scoreable" };
      return scoreTurn(d, String(i.turn_id), { supersede: i.supersede === true });
    },
  };

  /**
   * session_wrapup (LLD session end): wait for scores, write the report, learn from the session, cache
   * the next plan, then announce report.ready or report.partial. Every step is idempotent per session.
   */
  const wrapup: WorkflowDef<JobInput> = {
    name: "session_wrapup",
    idemKey: (i) => String(i.session_id),
    retries: 3,
    backoff: { factor: 2, maxSeconds: 120 },
    timeoutSeconds: 300,
    concurrency: { expression: "input.user_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const sessionId = String(i.session_id);
      const now = d.now();
      const pending = await one<{ n: number; ended_at: Date | null }>(
        d.db,
        `select count(*)::int as n, (select ended_at from sessions where id = $1) as ended_at from turns t
         where t.session_id = $1 and t.scoreable and not exists (
           select 1 from assessments a where a.turn_id = t.id and a.status in ('done','failed'))`,
        [sessionId],
      );
      const endedAt = pending?.ended_at ? new Date(pending.ended_at) : now;
      if (Number(pending?.n ?? 0) > 0 && now.getTime() - endedAt.getTime() < SCORE_WAIT_MS) {
        await emit(
          d.db,
          "session.ended",
          sessionId,
          { ...i, event_id: undefined, waiting: true },
          {
            availableAt: new Date(now.getTime() + WAIT_STEP_MS),
          },
        );
        throw new RetryLater(WAIT_STEP_MS);
      }
      const who = { userId: String(i.user_id), sessionId, reason: "session_wrapup" };
      const prepared = d.memory.prepare
        ? await metered(usageOf(d), d.db, who, () => d.memory.prepare!(sessionId))
        : undefined;
      const out = await d.db.tx(async (q) => {
        const rep = await writeReport(d, q, sessionId, false);
        const s = rep.input.session;
        const delta = await d.memory.applySession(q, sessionId, prepared);
        if (s.mode === "placement" && (rep.body.overall.band !== null || rep.body.overall.range[1] > 0)) {
          const band = rep.body.overall.band ?? (rep.body.overall.range[0] + rep.body.overall.range[1]) / 2;
          const cefr = cefrFromBand(band);
          await q.query(
            `insert into placement_results (id, user_id, session_id, cefr, band, details)
             select $1, $2, $3, $4, $5, $6::jsonb where not exists (select 1 from placement_results where session_id = $3)`,
            [
              newId(),
              s.user_id,
              sessionId,
              cefr,
              Math.round(band * 2) / 2,
              json({ range: rep.body.overall.range }),
            ],
          );
          await q.query("update learner_profiles set cefr = $2 where user_id = $1", [s.user_id, cefr]);
        }
        const goal = await one<{ goal: string | null }>(
          q,
          "select goal from learner_profiles where user_id = $1",
          [s.user_id],
        );
        const nextMode: Mode =
          s.mode !== "placement"
            ? s.mode
            : goal?.goal === "interview"
              ? "interview"
              : goal?.goal === "everyday"
                ? "everyday"
                : "ielts_coach";
        const plan = await metered(usageOf(d), q, { ...who, userId: s.user_id }, () =>
          d.planner.plan(q, s.user_id, nextMode, { seed: `${sessionId}:next` }),
        );
        await q.query(
          "update learner_profiles set next_plan = $2::jsonb, next_plan_at = $3 where user_id = $1",
          [s.user_id, json(plan), now],
        );
        if (rep.status === "ready") {
          await emit(q, "report.ready", sessionId, {
            session_id: sessionId,
            user_id: s.user_id,
            version: rep.version,
          });
        } else {
          await emit(
            q,
            "report.partial",
            sessionId,
            { session_id: sessionId, user_id: s.user_id, version: rep.version, round: 1 },
            {
              availableAt: new Date(now.getTime() + PARTIAL_REFRESH_MS),
            },
          );
        }
        return { status: rep.status, version: rep.version, memory: delta, plan, userId: s.user_id };
      });
      // Step 6b: the plan is decided; one LLM call may reword its intro line, outside the transaction.
      if (d.planner.phrase) {
        const phrase = d.planner.phrase.bind(d.planner);
        const line = await metered(usageOf(d), d.db, { ...who, userId: out.userId }, () => phrase(out.plan));
        if (line !== out.plan.intro_line) {
          await d.db.query(
            `update learner_profiles set next_plan = jsonb_set(next_plan, '{intro_line}', to_jsonb($2::text))
             where user_id = $1 and next_plan_at = $3`,
            [out.userId, line, now],
          );
        }
      }
      return { status: out.status, version: out.version, memory: out.memory };
    },
  };

  /** report.partial: rebuild once late scores arrive; three rounds at most, then it stays partial. */
  const refresh: WorkflowDef<JobInput> = {
    name: "report_refresh",
    idemKey: (i) => `${String(i.session_id)}:${String(i.round ?? 1)}`,
    retries: 2,
    timeoutSeconds: 120,
    concurrency: { expression: "input.user_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const sessionId = String(i.session_id);
      const round = Number(i.round ?? 1);
      return d.db.tx(async (q) => {
        // Answers still pending after the wait are retried once more before the report is rebuilt.
        const rep = await writeReport(d, q, sessionId, true);
        if (rep.status === "ready") {
          await emit(q, "report.ready", sessionId, {
            session_id: sessionId,
            user_id: rep.input.session.user_id,
            version: rep.version,
          });
        } else if (round < 3) {
          await emit(
            q,
            "report.partial",
            sessionId,
            {
              session_id: sessionId,
              user_id: rep.input.session.user_id,
              version: rep.version,
              round: round + 1,
            },
            { availableAt: new Date(d.now().getTime() + PARTIAL_REFRESH_MS) },
          );
        }
        return { status: rep.status, version: rep.version };
      });
    },
  };

  /**
   * rescore_session (Edge-case review 4): score every scoreable turn with the current engine, supersede
   * older assessments and rebuild the report as a new version. Keyed by session + engine version, and
   * started by an upheld dispute or by staff after a calibration release.
   */
  const rescore: WorkflowDef<JobInput> = {
    name: "rescore_session",
    idemKey: (i) =>
      `${String(i.session_id)}:${String(i.engine_version ?? "current")}:${String(i.reason ?? "")}`,
    retries: 2,
    timeoutSeconds: 1800,
    concurrency: { expression: "input.session_id", maxRuns: 1, strategy: "GROUP_ROUND_ROBIN" },
    run: async (i) => {
      const sessionId = String(i.session_id);
      const { rows } = await d.db.query<{ id: string }>(
        "select id from turns where session_id = $1 and scoreable order by idx",
        [sessionId],
      );
      const results = [];
      for (const t of rows) results.push(await scoreTurn(d, t.id, { supersede: true }));
      const rep = await d.db.tx(async (q) => {
        const r = await writeReport(d, q, sessionId, true);
        await emit(q, r.status === "ready" ? "report.ready" : "report.partial", sessionId, {
          session_id: sessionId,
          user_id: r.input.session.user_id,
          version: r.version,
          rescored: true,
          round: 3,
        });
        return r;
      });
      return { turns: results.length, status: rep.status, version: rep.version };
    },
  };

  /** report.ready: one push per report version, never twice (notification_log is unique). */
  const notifyReport: WorkflowDef<JobInput> = {
    name: "notify_report",
    idemKey: (i) => `${String(i.session_id)}:${String(i.version ?? 1)}`,
    retries: 3,
    timeoutSeconds: 60,
    run: async (i) => {
      const userId = String(i.user_id);
      const sessionId = String(i.session_id);
      const ins = await d.db.query(
        `insert into notification_log (id, kind, target_id, user_id, channel) values ($1, 'report_ready', $2, $3, 'push')
         on conflict (kind, target_id) do nothing`,
        [newId(), `${sessionId}:${String(i.version ?? 1)}`, userId],
      );
      if (ins.rowCount === 0) return { sent: false, reason: "already_sent" };
      const devices = await d.notifier.push(d.db, userId, {
        title: i.rescored ? "Your report was updated" : "Your speaking report is ready",
        body: "Open it to see your scores and the corrections from this session.",
        data: { type: "report", session_id: sessionId },
      });
      return { sent: devices > 0, devices };
    },
  };

  return [scoreAnswerDef, wrapup, refresh, rescore, notifyReport];
}
