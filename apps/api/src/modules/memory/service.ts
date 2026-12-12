import { json, one, type Db, type Queryable } from "../../db/db.js";
import { ApiError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { logger } from "../../lib/logger.js";
import type { FlaggedItem, PatternCheck } from "../assessment/types.js";
import { SKILL_LABELS, SKILLS, TAXONOMY_BY_KEY, type Skill } from "../content/taxonomy.js";
import { ProfileCards, type LearnerCard, type LearnerCards } from "../sessions/card.js";
import { mistakeKeyFor } from "./classify.js";
import { learnerDay, learnerDayEnd } from "./day.js";
import {
  evictions,
  filterFacts,
  normalizeFact,
  noCurator,
  type FactCurator,
  type ProposedFact,
} from "./facts.js";
import {
  newCard,
  noEvidence,
  ratingFor,
  retrievability,
  review,
  type Evidence,
  type MistakeStatus,
  type StoredCard,
} from "./fsrs.js";
import { answerOutcome, CEFR_START, cohortKey, eloStep, isCefr, stepToward, type Cefr } from "./mastery.js";
import { clampWeights, loadParams, setParam, type ParamsPatch } from "./params.js";

/** Skills every scored answer gives evidence on, error or not (grammar a learner uses in any answer). */
const ALWAYS_OBSERVED: Skill[] = [
  "articles_determiners",
  "agreement",
  "prepositions",
  "word_choice",
  "word_form",
];
const MIN_WORDS_FOR_GENERAL = 30;
const EXAMPLES_KEPT = 3;

export interface PreparedMemory {
  facts: ProposedFact[];
}

export interface MemoryDelta {
  applied: boolean;
  already?: boolean;
  mistakes?: { created: number; seen: number; reviewed: number; fixed: number; unplaced: number };
  reviews?: { mistake_key: string; rating: number; status: MistakeStatus; due: string }[];
  skills?: Record<string, [number, number]>;
  level?: { from: string | null; to: string } | null;
  facts?: { added: number; dropped: number };
}

interface SessionForMemory {
  id: string;
  user_id: string;
  mode: string;
  timezone: string | null;
  first_language: string | null;
  goal: string | null;
  cefr: string | null;
}

interface StudentTurn {
  id: string;
  idx: number;
  text: string;
  topic: string | null;
  difficulty: number | null;
  skills: string[] | null;
}

interface KeyEvidence {
  key: string;
  evidence: Evidence;
  occurrences: number;
  examples: { said: string; better: string; turn_id: string | null; source: string }[];
  sources: string[];
}

const toSkill = (s: string): Skill | null =>
  (SKILLS as readonly string[]).includes(s) ? (s as Skill) : null;

/** The session's band as the report has it: the published band, else the middle of the range. */
function sessionBand(
  body: { overall?: { band: number | null; range: [number, number] } } | null,
): number | null {
  const o = body?.overall;
  if (!o) return null;
  if (o.band !== null && o.band !== undefined) return o.band;
  if (o.range && o.range[1] > 0 && o.range[1] - o.range[0] <= 2) return (o.range[0] + o.range[1]) / 2;
  return null;
}

const BAND_TO_CEFR: [number, Cefr][] = [
  [8.5, "C2"],
  [7, "C1"],
  [5.5, "B2"],
  [4, "B1"],
  [3, "A2"],
  [0, "A1"],
];
export const cefrForBand = (band: number): Cefr => BAND_TO_CEFR.find(([min]) => band >= min)![1];

/**
 * Learner memory (LLD): four typed stores, written only from the learner's own sessions and only
 * through applySession, so every change is replayable from the session's assessments and events.
 */
export class LearnerMemory implements LearnerCards {
  private readonly profiles = new ProfileCards();

  constructor(
    private readonly db: Db,
    private readonly curator: FactCurator = noCurator,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- session_wrapup step 5 ------------------------------------------------------------------

  /** The one LLM call (fact proposals), outside the transaction and cached so a retry doesn't repeat it. */
  async prepare(sessionId: string): Promise<PreparedMemory> {
    const cacheKey = "memory:facts:v1";
    const cached = await one<{ output: PreparedMemory }>(
      this.db,
      "select output from assessment_steps where answer_id = $1 and step_key = $2",
      [`session:${sessionId}`, cacheKey],
    );
    if (cached) return cached.output;
    const s = await one<{ user_id: string; mode: string }>(
      this.db,
      "select user_id, mode from sessions where id = $1",
      [sessionId],
    );
    if (!s || s.mode === "placement") return { facts: [] };
    const applied = await one(this.db, "select 1 from memory_applied where session_id = $1", [sessionId]);
    if (applied) return { facts: [] };
    const consent = await this.memoryConsent(this.db, s.user_id);
    if (!consent) return { facts: [] };
    const text = await this.learnerText(this.db, sessionId);
    const { rows: existing } = await this.db.query<{ text: string }>(
      "select text from memory_items where user_id = $1 order by confidence desc limit 30",
      [s.user_id],
    );
    let facts: ProposedFact[];
    try {
      facts = await this.curator.propose(
        text,
        existing.map((e) => e.text),
      );
    } catch (err) {
      // Facts are a nicety: a failed call leaves them for next time and never blocks the session's memory.
      logger.warn({ err, sessionId }, "memory curator failed; no new facts from this session");
      return { facts: [] };
    }
    const out = { facts };
    await this.db.query(
      `insert into assessment_steps (answer_id, step_key, output) values ($1, $2, $3::jsonb)
       on conflict (answer_id, step_key) do nothing`,
      [`session:${sessionId}`, cacheKey, json(out)],
    );
    return out;
  }

  /** Personal facts are learned unless the learner switched it off (preferences.remember_facts = false). */
  private async memoryConsent(q: Queryable, userId: string): Promise<boolean> {
    const p = await one<{ off: boolean }>(
      q,
      "select coalesce(preferences->>'remember_facts', 'true') = 'false' as off from learner_profiles where user_id = $1",
      [userId],
    );
    return !p?.off;
  }

  private async learnerText(q: Queryable, sessionId: string): Promise<string> {
    const { rows } = await q.query<{ text: string }>(
      "select text from turns where session_id = $1 and speaker = 'student' order by idx",
      [sessionId],
    );
    return rows.map((r) => r.text).join("\n");
  }

  /** apply_session: one transaction, guarded by memory_applied so FSRS rates a session once. */
  async applySession(
    q: Queryable,
    sessionId: string,
    prepared: PreparedMemory = { facts: [] },
  ): Promise<MemoryDelta> {
    const done = await one<{ delta: MemoryDelta }>(
      q,
      "select delta from memory_applied where session_id = $1",
      [sessionId],
    );
    if (done) return { ...done.delta, already: true };
    const s = await one<SessionForMemory>(
      q,
      `select s.id, s.user_id, s.mode, u.timezone, p.first_language, p.goal, p.cefr
       from sessions s join users u on u.id = s.user_id left join learner_profiles p on p.user_id = s.user_id
       where s.id = $1`,
      [sessionId],
    );
    if (!s) return { applied: false };
    const now = this.now();
    const params = await loadParams(q, s.user_id);

    const { rows: turns } = await q.query<StudentTurn>(
      `select t.id, t.idx, t.text, qn.topic, qn.difficulty::float8 as difficulty, qn.skills
       from turns t left join questions qn on qn.id = t.question_id
       where t.session_id = $1 and t.speaker = 'student' order by t.idx`,
      [sessionId],
    );
    const { rows: scored } = await q.query<{
      turn_id: string;
      score: { corrections?: FlaggedItem[]; pattern_checks?: PatternCheck[] } | null;
    }>(
      `select distinct on (turn_id) turn_id, score from assessments
       where session_id = $1 and status = 'done' order by turn_id, created_at desc`,
      [sessionId],
    );
    const { rows: events } = await q.query<{ kind: string; data: Record<string, unknown> }>(
      "select kind, data from session_events where session_id = $1 order by epoch, fsm_seq",
      [sessionId],
    );
    const turnByIdx = new Map(turns.map((t) => [t.idx, t]));
    const turnById = new Map(turns.map((t) => [t.id, t]));

    // 1. Evidence per mistake key: rubric errors, live corrections, retries, drills, correct use.
    const byKey = new Map<string, KeyEvidence>();
    const seenAt = new Set<string>(); // key@turn, so the rubric and the live tutor count an error once
    let unplaced = 0;
    const entry = (key: string): KeyEvidence => {
      let e = byKey.get(key);
      if (!e) {
        e = { key, evidence: noEvidence(), occurrences: 0, examples: [], sources: [] };
        byKey.set(key, e);
      }
      return e;
    };
    const occurred = (key: string, said: string, better: string, turnId: string | null, source: string) => {
      const e = entry(key);
      e.evidence.recurred_spontaneously = true;
      e.sources.push(source);
      const at = `${key}@${turnId ?? source}`;
      if (turnId && seenAt.has(at)) return;
      seenAt.add(at);
      e.occurrences += 1;
      if (said && better)
        e.examples.push({ said: said.slice(0, 200), better: better.slice(0, 200), turn_id: turnId, source });
    };
    const errorsByTurn = new Map<string, { key: string; severity: "minor" | "major" }[]>();
    for (const a of scored) {
      for (const c of a.score?.corrections ?? []) {
        if (c.kind !== "error") continue;
        const key = mistakeKeyFor({ key: c.mistake_key, category: c.category, said: c.quote, better: c.fix });
        if (!key) {
          unplaced++;
          continue;
        }
        occurred(key, c.quote, c.fix, a.turn_id, "rubric");
        const list = errorsByTurn.get(a.turn_id) ?? [];
        list.push({ key, severity: c.severity });
        errorsByTurn.set(a.turn_id, list);
      }
    }
    const drillOutcomes: { key: string; ok: boolean }[] = [];
    for (const ev of events) {
      const d = ev.data ?? {};
      const said = typeof d.said === "string" ? d.said : "";
      const better = typeof d.better === "string" ? d.better : "";
      const hint = typeof d.mistake_key === "string" ? d.mistake_key : null;
      const turnIdx = typeof d.turn_idx === "number" ? d.turn_idx : null;
      const turnId = turnIdx === null ? null : (turnByIdx.get(turnIdx)?.id ?? null);
      if (ev.kind === "flag_error") {
        if (d.kind !== "error") continue; // variety and style are never mistakes
        const key = mistakeKeyFor({ key: hint, said, better });
        if (!key) {
          unplaced++;
          continue;
        }
        occurred(key, said, better, turnId, "live");
      } else if (ev.kind === "retry_result") {
        const key = mistakeKeyFor({ key: hint, said, better });
        if (!key) continue;
        if (d.ok === true) {
          entry(key).evidence.correct_after_hint = true;
          entry(key).sources.push("retry_ok");
        } else {
          occurred(key, said, better, turnId, "retry_failed");
        }
      } else if (ev.kind === "drill_result") {
        const key = hint && TAXONOMY_BY_KEY.has(hint) ? hint : mistakeKeyFor({ key: hint, said, better });
        if (!key) continue;
        if (d.ok === true) {
          entry(key).evidence.correct_in_drill = true;
          entry(key).sources.push("drill_ok");
        } else {
          entry(key).evidence.recurred_spontaneously = true;
          entry(key).sources.push("drill_failed");
        }
        drillOutcomes.push({ key, ok: d.ok === true });
      }
    }
    for (const a of scored) {
      for (const p of a.score?.pattern_checks ?? []) {
        if (!TAXONOMY_BY_KEY.has(p.mistake_key)) continue;
        if (p.used_correctly) {
          entry(p.mistake_key).evidence.correct_spontaneous_use = true;
          entry(p.mistake_key).sources.push("correct_use");
        }
      }
    }

    // 2. Mistakes and their FSRS cards: at most one review per card per session.
    const reviews: NonNullable<MemoryDelta["reviews"]> = [];
    let created = 0;
    let fixed = 0;
    for (const e of byKey.values()) {
      const existing = await one<{ id: string; status: MistakeStatus; examples: KeyEvidence["examples"] }>(
        q,
        "select id, status, examples from mistakes where user_id = $1 and mistake_key = $2 for update",
        [s.user_id, e.key],
      );
      // Evidence about a pattern the learner never got wrong (a pattern check on a mistake that is gone) is ignored.
      if (!existing && e.occurrences === 0) continue;
      let mistakeId: string;
      let status: MistakeStatus;
      if (existing) {
        mistakeId = existing.id;
        status = existing.status;
        if (e.occurrences > 0) {
          await q.query(
            `update mistakes set occurrences = occurrences + $2, last_seen_at = $3,
               examples = $4::jsonb where id = $1`,
            [
              mistakeId,
              e.occurrences,
              now,
              json([...e.examples, ...(existing.examples ?? [])].slice(0, EXAMPLES_KEPT)),
            ],
          );
        }
      } else {
        mistakeId = newId();
        status = "open";
        created++;
        await q.query(
          `insert into mistakes (id, user_id, mistake_key, status, occurrences, examples, first_seen_at, last_seen_at)
           values ($1,$2,$3,'open',$4,$5::jsonb,$6,$6)`,
          [mistakeId, s.user_id, e.key, e.occurrences, json(e.examples.slice(0, EXAMPLES_KEPT)), now],
        );
      }
      const rating = ratingFor(e.evidence);
      if (rating === null) continue;
      const card = await one<{ card: StoredCard; good_streak: number }>(
        q,
        "select card, good_streak from review_cards where mistake_id = $1 for update",
        [mistakeId],
      );
      const out = review(
        card?.card ?? newCard(now),
        rating,
        now,
        card?.good_streak ?? 0,
        status,
        params.desired_retention,
      );
      await q.query(
        `insert into review_cards (mistake_id, user_id, card, due, stability, good_streak, last_review)
         values ($1,$2,$3::jsonb,$4,$5,$6,$7)
         on conflict (mistake_id) do update set card = excluded.card, due = excluded.due, stability = excluded.stability,
           good_streak = excluded.good_streak, last_review = excluded.last_review`,
        [mistakeId, s.user_id, json(out.card), out.card.due, out.card.stability, out.goodStreak, now],
      );
      await q.query(
        `insert into review_logs (id, mistake_id, user_id, session_id, rating, evidence, reviewed_at)
         values ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [
          newId(),
          mistakeId,
          s.user_id,
          sessionId,
          rating,
          json({
            ...e.evidence,
            sources: [...new Set(e.sources)],
            turn_ids: e.examples.map((x) => x.turn_id).filter(Boolean),
          }),
          now,
        ],
      );
      if (out.status !== status)
        await q.query("update mistakes set status = $2 where id = $1", [mistakeId, out.status]);
      if (out.status === "fixed" && status !== "fixed") fixed++;
      reviews.push({ mistake_key: e.key, rating, status: out.status, due: out.card.due });
    }

    // 3. Skill mastery: a bounded Elo step per observation; priors stand in for a new learner.
    const level: Cefr = params.level ?? (isCefr(s.cefr) ? s.cefr : "B1");
    const observations: { skill: Skill; difficulty: number; outcome: number }[] = [];
    for (const a of scored) {
      const t = turnById.get(a.turn_id);
      if (!t) continue;
      const errs = errorsByTurn.get(a.turn_id) ?? [];
      const errSkills = errs.map((x) => ({ ...x, skill: TAXONOMY_BY_KEY.get(x.key)?.skill ?? null }));
      const skills = new Set<Skill>();
      for (const sk of t.skills ?? []) {
        const v = toSkill(sk);
        if (v) skills.add(v);
      }
      if (t.text.split(/\s+/).filter(Boolean).length >= MIN_WORDS_FOR_GENERAL)
        for (const sk of ALWAYS_OBSERVED) skills.add(sk);
      for (const x of errSkills) if (x.skill) skills.add(x.skill);
      for (const sk of skills) {
        observations.push({
          skill: sk,
          difficulty: t.difficulty ?? 0.5,
          outcome: answerOutcome(errSkills.filter((x) => x.skill === sk)),
        });
      }
    }
    for (const dr of drillOutcomes) {
      const sk = TAXONOMY_BY_KEY.get(dr.key)?.skill;
      if (sk) observations.push({ skill: sk, difficulty: 0.5, outcome: dr.ok ? 1 : 0 });
    }
    const skills: Record<string, [number, number]> = {};
    if (observations.length > 0) {
      const { rows: priors } = await q.query<{ skill: string; mastery: string }>(
        "select skill, mastery from cohort_priors where cohort_key = $1",
        [cohortKey(s.first_language, level, s.goal)],
      );
      const prior = new Map(priors.map((p) => [p.skill, Number(p.mastery)]));
      const { rows: current } = await q.query<{ skill: string; mastery: string; observations: number }>(
        "select skill, mastery, observations from skill_mastery where user_id = $1 for update",
        [s.user_id],
      );
      const state = new Map(current.map((c) => [c.skill, { m: Number(c.mastery), n: c.observations }]));
      for (const o of observations) {
        const cur = state.get(o.skill) ?? { m: prior.get(o.skill) ?? CEFR_START[level], n: 0 };
        const before = skills[o.skill]?.[0] ?? cur.m;
        const next = { m: eloStep(cur.m, o.difficulty, o.outcome, cur.n), n: cur.n + 1 };
        state.set(o.skill, next);
        skills[o.skill] = [before, next.m];
      }
      for (const sk of Object.keys(skills)) {
        const v = state.get(sk)!;
        await q.query(
          `insert into skill_mastery (user_id, skill, mastery, observations, updated_at) values ($1,$2,$3,$4,$5)
           on conflict (user_id, skill) do update set mastery = excluded.mastery, observations = excluded.observations,
             updated_at = excluded.updated_at`,
          [s.user_id, sk, v.m, v.n, now],
        );
      }
    }

    // 4. Level: placement sets it; otherwise one CEFR step toward the session's estimate per learner day.
    let levelChange: MemoryDelta["level"] = null;
    const rep = await one<{ body: { overall?: { band: number | null; range: [number, number] } } }>(
      q,
      "select body from session_reports where session_id = $1",
      [sessionId],
    );
    const band = sessionBand(rep?.body ?? null);
    if (band !== null && scored.length >= 2) {
      const estimate = cefrForBand(band);
      const today = learnerDay(now, s.timezone);
      const lastChange = params.changed_at.level;
      if (s.mode === "placement") {
        if (params.level !== estimate) {
          await setParam(q, s.user_id, "level", estimate, now);
          levelChange = { from: params.level, to: estimate };
        }
      } else if (estimate !== level && (!lastChange || learnerDay(lastChange, s.timezone) !== today)) {
        const to = stepToward(level, estimate);
        await setParam(q, s.user_id, "level", to, now);
        levelChange = { from: params.level ?? level, to };
      }
    }

    // 5. Topic weights: topics the learner talks about at length come up a little more often.
    const answered = turns.filter((t) => t.topic && scored.some((a) => a.turn_id === t.id));
    if (answered.length >= 3) {
      const lens = answered.map((t) => t.text.split(/\s+/).filter(Boolean).length).sort((a, b) => a - b);
      const median = lens[Math.floor(lens.length / 2)]!;
      const w = { ...params.topic_weights };
      for (const t of answered) {
        const n = t.text.split(/\s+/).filter(Boolean).length;
        const cur = w[t.topic!] ?? 1;
        if (n >= median * 1.3) w[t.topic!] = cur + 0.1;
        else if (n <= median * 0.6) w[t.topic!] = cur - 0.05;
      }
      const next = clampWeights(w);
      if (JSON.stringify(next) !== JSON.stringify(params.topic_weights))
        await setParam(q, s.user_id, "topic_weights", next, now);
    }

    // 6. Facts: only what the learner said, nothing sensitive, no near duplicates, at most 30 kept.
    let factsAdded = 0;
    let factsDropped = 0;
    if (prepared.facts.length > 0) {
      const { rows: existing } = await q.query<{ normalized: string; text: string }>(
        "select normalized, text from memory_items where user_id = $1",
        [s.user_id],
      );
      const { rows: supp } = await q.query<{ normalized: string }>(
        "select normalized from memory_suppressions where user_id = $1",
        [s.user_id],
      );
      const decision = filterFacts({
        proposed: prepared.facts,
        learnerText: turns.map((t) => t.text).join("\n"),
        existing,
        suppressed: new Set(supp.map((x) => x.normalized)),
      });
      factsDropped = decision.dropped.length;
      for (const f of decision.kept) {
        const quoteTurn = turns.find((t) => normalizeFact(t.text).includes(normalizeFact(f.quote)));
        const r = await q.query(
          `insert into memory_items (id, user_id, kind, text, normalized, quote, source_turn_id, confidence)
           values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (user_id, normalized) do nothing`,
          [
            newId(),
            s.user_id,
            f.kind,
            f.text,
            normalizeFact(f.text),
            f.quote.slice(0, 300),
            quoteTurn?.id ?? null,
            f.confidence,
          ],
        );
        factsAdded += r.rowCount;
      }
      const { rows: all } = await q.query<{ id: string; confidence: string; updated_at: Date }>(
        "select id, confidence, updated_at from memory_items where user_id = $1",
        [s.user_id],
      );
      const evict = evictions(
        all.map((a) => ({ id: a.id, confidence: Number(a.confidence), updated_at: new Date(a.updated_at) })),
        now,
      );
      if (evict.length) await q.query("delete from memory_items where id = any($1)", [evict]);
    }

    const delta: MemoryDelta = {
      applied: true,
      mistakes: {
        created,
        seen: [...byKey.values()].filter((e) => e.occurrences > 0).length,
        reviewed: reviews.length,
        fixed,
        unplaced,
      },
      reviews,
      skills,
      level: levelChange,
      facts: { added: factsAdded, dropped: factsDropped },
    };
    await q.query(
      "insert into memory_applied (session_id, user_id, delta, applied_at) values ($1,$2,$3::jsonb,$4)",
      [sessionId, s.user_id, json(delta), now],
    );
    return delta;
  }

  /** Account deletion removes every user_id table generically; nothing here is cached outside Postgres. */
  async forgetUser(_q: Queryable, _userId: string): Promise<void> {}

  // ---- reads for the planner, the tutor and the app -------------------------------------------

  /** Cards due by the end of the learner's day, least likely to be remembered first. */
  async dueReviews(q: Queryable, userId: string, now = this.now()) {
    const tz = await one<{ timezone: string | null }>(q, "select timezone from users where id = $1", [
      userId,
    ]);
    const end = learnerDayEnd(now, tz?.timezone ?? null);
    const { rows } = await q.query<{
      mistake_key: string;
      status: MistakeStatus;
      examples: KeyEvidence["examples"];
      card: StoredCard;
      due: Date;
    }>(
      `select m.mistake_key, m.status, m.examples, c.card, c.due from review_cards c join mistakes m on m.id = c.mistake_id
       where c.user_id = $1 and m.status <> 'fixed' and c.due <= $2 order by c.due limit 50`,
      [userId, end],
    );
    return rows
      .map((r) => ({
        mistake_key: r.mistake_key,
        description: TAXONOMY_BY_KEY.get(r.mistake_key)?.description ?? r.mistake_key,
        skill: TAXONOMY_BY_KEY.get(r.mistake_key)?.skill ?? null,
        example: r.examples?.[0] ? { said: r.examples[0].said, better: r.examples[0].better } : null,
        due: new Date(r.due).toISOString(),
        retrievability: Math.round(retrievability(r.card, now) * 1000) / 1000,
      }))
      .sort((a, b) => a.retrievability - b.retrievability);
  }

  /** The learner card for a session: profile, adaptive level, top facts and focus mistakes. */
  async card(q: Queryable, userId: string): Promise<LearnerCard> {
    const base = await this.profiles.card(q, userId);
    const level = await one<{ value: unknown }>(
      q,
      "select value from learner_params where user_id = $1 and key = 'level'",
      [userId],
    );
    const useFacts = await this.memoryConsent(q, userId);
    const { rows: facts } = useFacts
      ? await q.query<{ kind: string; text: string }>(
          "select kind, text from memory_items where user_id = $1 order by confidence desc, updated_at desc limit 10",
          [userId],
        )
      : { rows: [] as { kind: string; text: string }[] };
    const { rows: mistakes } = await q.query<{ mistake_key: string; examples: KeyEvidence["examples"] }>(
      `select mistake_key, examples from mistakes where user_id = $1 and status in ('open','practising')
       order by occurrences desc, last_seen_at desc limit 5`,
      [userId],
    );
    return {
      ...base,
      cefr: isCefr(level?.value) ? level.value : base.cefr,
      facts,
      focus_mistakes: mistakes.map((m) => ({
        key: m.mistake_key,
        example: m.examples?.[0] ? `${m.examples[0].said} -> ${m.examples[0].better}` : null,
      })),
    };
  }

  /** GET /v1/me/memory: everything remembered, so the learner can see and correct it. */
  async view(userId: string) {
    const q = this.db;
    const [facts, mistakes, skills, params, due] = await Promise.all([
      q.query<{
        id: string;
        kind: string;
        text: string;
        quote: string | null;
        confidence: string;
        created_at: Date;
      }>(
        "select id, kind, text, quote, confidence, created_at from memory_items where user_id = $1 order by created_at desc",
        [userId],
      ),
      q.query<{
        mistake_key: string;
        status: MistakeStatus;
        occurrences: number;
        examples: KeyEvidence["examples"];
        last_seen_at: Date;
        due: Date | null;
      }>(
        `select m.mistake_key, m.status, m.occurrences, m.examples, m.last_seen_at, c.due from mistakes m
         left join review_cards c on c.mistake_id = m.id where m.user_id = $1 order by m.status, m.occurrences desc limit 100`,
        [userId],
      ),
      q.query<{ skill: string; mastery: string; observations: number }>(
        "select skill, mastery, observations from skill_mastery where user_id = $1 order by mastery",
        [userId],
      ),
      loadParams(q, userId),
      this.dueReviews(q, userId),
    ]);
    return {
      facts: facts.rows.map((f) => ({
        id: f.id,
        kind: f.kind,
        text: f.text,
        quote: f.quote,
        confidence: Number(f.confidence),
        created_at: new Date(f.created_at).toISOString(),
      })),
      mistakes: mistakes.rows.map((m) => ({
        key: m.mistake_key,
        description: TAXONOMY_BY_KEY.get(m.mistake_key)?.description ?? m.mistake_key,
        status: m.status,
        occurrences: m.occurrences,
        example: m.examples?.[0] ? { said: m.examples[0].said, better: m.examples[0].better } : null,
        last_seen_at: new Date(m.last_seen_at).toISOString(),
        next_review_at: m.due ? new Date(m.due).toISOString() : null,
      })),
      skills: skills.rows.map((s) => ({
        skill: s.skill,
        label: SKILL_LABELS[s.skill as Skill] ?? s.skill,
        mastery: Number(s.mastery),
        observations: s.observations,
      })),
      settings: {
        level: params.level,
        strictness: params.strictness,
        desired_retention: params.desired_retention,
        remember_facts: await this.memoryConsent(q, userId),
      },
      due_reviews: due.length,
    };
  }

  /** PATCH /v1/me/memory/facts/:id: the learner rewrites a fact in their own words. */
  async editFact(userId: string, id: string, text: string) {
    const t = text.trim();
    if (!t || t.length > 80) throw new ApiError(400, "invalid_fact", "A fact is 1 to 80 characters");
    const cur = await one<{ normalized: string }>(
      this.db,
      "select normalized from memory_items where id = $1 and user_id = $2",
      [id, userId],
    );
    if (!cur) throw new ApiError(404, "fact_not_found", "That fact isn't in your memory");
    await this.db.tx(async (q) => {
      const clash = await one(
        q,
        "select 1 from memory_items where user_id = $1 and normalized = $2 and id <> $3",
        [userId, normalizeFact(t), id],
      );
      if (clash) throw new ApiError(409, "fact_exists", "You already have that fact");
      // The old wording is suppressed, so the curator doesn't learn it back.
      await q.query(
        "insert into memory_suppressions (user_id, normalized) values ($1, $2) on conflict do nothing",
        [userId, cur.normalized],
      );
      await q.query(
        "update memory_items set text = $3, normalized = $4, confidence = 1, quote = null where id = $1 and user_id = $2",
        [id, userId, t, normalizeFact(t)],
      );
      await q.query("delete from memory_suppressions where user_id = $1 and normalized = $2", [
        userId,
        normalizeFact(t),
      ]);
    });
    return { id, text: t };
  }

  /** DELETE /v1/me/memory/facts/:id: gone, and kept out of memory from now on. */
  async deleteFact(userId: string, id: string) {
    await this.db.tx(async (q) => {
      const cur = await one<{ normalized: string }>(
        q,
        "delete from memory_items where id = $1 and user_id = $2 returning normalized",
        [id, userId],
      );
      if (!cur) throw new ApiError(404, "fact_not_found", "That fact isn't in your memory");
      await q.query(
        "insert into memory_suppressions (user_id, normalized) values ($1, $2) on conflict do nothing",
        [userId, cur.normalized],
      );
    });
    return { deleted: true };
  }

  /** PATCH /v1/me/settings/learning: correction strictness and review spacing, within bounds. */
  async patchSettings(userId: string, patch: ParamsPatch) {
    const now = this.now();
    await this.db.tx(async (q) => {
      if (patch.strictness !== undefined) await setParam(q, userId, "strictness", patch.strictness, now);
      if (patch.desired_retention !== undefined)
        await setParam(q, userId, "desired_retention", Math.round(patch.desired_retention * 100) / 100, now);
      if (patch.remember_facts !== undefined) {
        await q.query(
          `insert into learner_profiles (user_id, preferences) values ($1, jsonb_build_object('remember_facts', $2::boolean))
           on conflict (user_id) do update
           set preferences = learner_profiles.preferences || excluded.preferences, updated_at = now()`,
          [userId, patch.remember_facts],
        );
      }
    });
    const p = await loadParams(this.db, userId);
    return {
      level: p.level,
      strictness: p.strictness,
      desired_retention: p.desired_retention,
      remember_facts: await this.memoryConsent(this.db, userId),
    };
  }
}
