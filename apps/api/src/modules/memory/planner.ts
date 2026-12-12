import { z } from "zod";
import { one, type Queryable } from "../../db/db.js";
import { unitHash } from "../../lib/hash.js";
import { logger } from "../../lib/logger.js";
import type { JsonLlm } from "../assessment/providers/types.js";
import type { Mode } from "../config/runtime.js";
import type { LessonPlan, LessonPlanner, PlannedQuestion } from "../content/planner.js";
import { questionsIn, type QuestionRow } from "../content/repo.js";
import { SKILL_LABELS, SKILL_STRUCTURES, SKILLS, TAXONOMY_BY_KEY, type Skill } from "../content/taxonomy.js";
import { learnerDay } from "./day.js";
import {
  CEFR_START,
  CEFR_TARGET,
  cohortKey,
  isCefr,
  PRIOR_UNTIL_OBSERVATIONS,
  type Cefr,
} from "./mastery.js";
import { loadParams } from "./params.js";
import type { LearnerMemory } from "./service.js";

/**
 * The lesson planner (LLD, no LLM in the decision): code picks what a session works on from mastery,
 * due FSRS cards, goal and exam date, mode and recent topics. Only the intro line may be phrased by an LLM,
 * after the plan is decided.
 */
const BANK_OFFSET: Record<QuestionRow["bank"], number> = {
  ielts_p1: 0,
  ielts_p2: 0.15,
  ielts_p3: 0.3,
  interview: 0.1,
  everyday: 0,
  placement: 0,
};
const DRILL_MODES = new Set<Mode>(["ielts_coach", "everyday", "interview"]);
const RECENT_SESSIONS = 5;
export const EXAM_SOON_DAYS = 21;

const partOf = (r: QuestionRow): 1 | 2 | 3 | null =>
  r.bank === "ielts_p1" ? 1 : r.bank === "ielts_p2" ? 2 : r.bank === "ielts_p3" ? 3 : null;
const toPlanned = (r: QuestionRow): PlannedQuestion => ({
  id: r.id,
  part: partOf(r),
  text: r.text,
  cue: r.cue_card,
  topic: r.topic,
  skills: r.skills,
});

export interface PlanContext {
  level: Cefr;
  target: number;
  mastery: Map<Skill, number>;
  weakest: Skill[];
  topicWeights: Record<string, number>;
  recentTopics: Set<string>;
  daysToExam: number | null;
  dailyMinutes: number;
  goal: string | null;
}

/** How well a question suits this learner today: right difficulty, weak skills, liked and fresh topics. */
export function questionScore(r: QuestionRow, c: PlanContext, seed: string): number {
  const want =
    c.target + BANK_OFFSET[r.bank] + (c.daysToExam !== null && c.daysToExam <= EXAM_SOON_DAYS ? 0.05 : 0);
  const overlap = r.skills.filter((s) => c.weakest.includes(s as Skill)).length;
  return (
    -2 * Math.abs(Number(r.difficulty) - want) +
    (0.6 * overlap) / Math.max(1, c.weakest.length) +
    0.4 * ((c.topicWeights[r.topic] ?? 1) - 1) -
    (c.recentTopics.has(r.topic) ? 0.8 : 0) +
    0.05 * unitHash(`${seed}:${r.id}`)
  );
}

const best = <T>(items: T[], score: (t: T) => number, n: number): T[] =>
  [...items]
    .map((t) => ({ t, s: score(t) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.t);

function topicsBy(rows: QuestionRow[], score: (r: QuestionRow) => number, n: number): string[] {
  const byTopic = new Map<string, number[]>();
  for (const r of rows) byTopic.set(r.topic, [...(byTopic.get(r.topic) ?? []), score(r)]);
  return [...byTopic.entries()]
    .map(([t, xs]) => ({ t, s: xs.reduce((a, b) => a + b, 0) / xs.length }))
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map((x) => x.t);
}

/** Pick questions in the shape each mode needs, ranked for this learner. */
export function pickQuestions(
  mode: Mode,
  all: QuestionRow[],
  c: PlanContext,
  seed: string,
): PlannedQuestion[] {
  const score = (r: QuestionRow) => questionScore(r, c, seed);
  const byDifficulty = (a: QuestionRow, b: QuestionRow) => Number(a.difficulty) - Number(b.difficulty);
  if (mode === "ielts_mock" || mode === "ielts_coach") {
    const per = mode === "ielts_mock" ? 3 : 2;
    const p1All = all.filter((r) => r.bank === "ielts_p1");
    const p1 = topicsBy(p1All, score, 2).flatMap((t) =>
      best(
        p1All.filter((r) => r.topic === t),
        score,
        per,
      ).sort(byDifficulty),
    );
    const cue = best(
      all.filter((r) => r.bank === "ielts_p2"),
      score,
      1,
    );
    const p3Same = all.filter((r) => r.bank === "ielts_p3" && r.topic === cue[0]?.topic);
    const p3 = (
      p3Same.length
        ? p3Same
        : best(
            all.filter((r) => r.bank === "ielts_p3"),
            score,
            2,
          )
    ).sort(byDifficulty);
    let qs = [...p1, ...cue, ...p3];
    // Close to an exam the coach spends its time on the long turn and discussion, the parts that move bands.
    if (mode === "ielts_coach") {
      qs =
        c.daysToExam !== null && c.daysToExam <= EXAM_SOON_DAYS
          ? [...p1.slice(0, 2), ...cue, ...p3].slice(0, 6)
          : qs.slice(0, 6);
    }
    return qs.map(toPlanned);
  }
  if (mode === "interview") {
    const intro = all.filter((r) => r.bank === "interview" && r.topic === "introduction");
    const rest = best(
      all.filter((r) => r.bank === "interview" && r.topic !== "introduction"),
      score,
      4,
    ).sort(byDifficulty);
    return [...intro, ...rest].map(toPlanned);
  }
  if (mode === "everyday") {
    return best(
      all.filter((r) => r.bank === "everyday"),
      score,
      2,
    ).map(toPlanned);
  }
  const placement = all.filter((r) => r.bank === "placement");
  return [
    ...placement.filter((r) => r.cue_card === null),
    ...placement.filter((r) => r.cue_card !== null),
  ].map(toPlanned);
}

const BANKS: Record<Mode, QuestionRow["bank"][]> = {
  ielts_mock: ["ielts_p1", "ielts_p2", "ielts_p3"],
  ielts_coach: ["ielts_p1", "ielts_p2", "ielts_p3"],
  interview: ["interview"],
  everyday: ["everyday"],
  placement: ["placement"],
};

/** A learner's own words inside a tutor instruction: one line, no quote marks, short. */
const quoteSafe = (s: string): string =>
  s
    .replace(/["“”\n\r\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

const list = (xs: string[]): string =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

/** The intro line from code: always available, and the fallback when phrasing fails. */
export function templateIntro(plan: Pick<LessonPlan, "mode" | "review_items">, weakest: Skill[]): string {
  if (plan.mode === "ielts_mock") return "This is a full IELTS Speaking practice test in three parts.";
  if (plan.mode === "placement") return "This short chat helps me find your starting level.";
  const focus = weakest.slice(0, 2).map((s) => SKILL_LABELS[s]);
  const head = focus.length
    ? `Today we'll practise ${list(focus)}`
    : "Today we'll practise speaking at length";
  const n = plan.review_items.length;
  return n ? `${head}, and look again at ${n === 1 ? "one thing" : `${n} things`} from before.` : `${head}.`;
}

export interface PlanPhraser {
  phrase(plan: LessonPlan): Promise<string>;
}

const PhraseOut = z.object({ intro_line: z.string().min(10).max(200) });

/** One Flash call rewords the intro line; the plan itself is already decided. */
export class LlmPlanPhraser implements PlanPhraser {
  constructor(
    private readonly llm: JsonLlm,
    private readonly timeoutMs = 4000,
  ) {}

  async phrase(plan: LessonPlan): Promise<string> {
    const user = JSON.stringify({
      mode: plan.mode,
      minutes: plan.minutes,
      objectives: plan.objectives,
      review_count: plan.review_items.length,
      draft: plan.intro_line,
    });
    const call = this.llm.generateJson({
      system:
        "You write the one sentence an English speaking tutor says to open today's lesson. Rewrite the draft so it sounds warm and natural, in plain words, under 25 words, using only the plan you are given. One sentence, no quotation marks, no questions.",
      user,
      schemaName: "plan_intro",
      jsonSchema: {
        type: "object",
        additionalProperties: false,
        required: ["intro_line"],
        properties: { intro_line: { type: "string" } },
      },
    });
    const timeout = new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Error("phrase timeout")), this.timeoutMs).unref(),
    );
    const out = PhraseOut.parse(await Promise.race([call, timeout]));
    return out.intro_line;
  }
}

/** A phrased line is used only if it is one plain sentence, so it can't carry anything into the live prompt. */
export function cleanIntro(line: string, fallback: string): string {
  const t = line.replace(/\s+/g, " ").trim();
  if (
    t.length < 10 ||
    t.length > 200 ||
    /["“”<>{}\\]|https?:/i.test(t) ||
    /[.!?].+[.!?]/.test(t.slice(0, -1))
  )
    return fallback;
  return /[.!]$/.test(t) ? t : `${t}.`;
}

export class MemoryPlanner implements LessonPlanner {
  constructor(
    private readonly memory: Pick<LearnerMemory, "dueReviews">,
    private readonly phraser: PlanPhraser | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async context(q: Queryable, userId: string, mode: Mode): Promise<PlanContext> {
    const now = this.now();
    const profile = await one<{
      cefr: string | null;
      goal: string | null;
      exam_date: string | Date | null;
      first_language: string | null;
      daily_minutes: number;
      timezone: string | null;
    }>(
      q,
      `select p.cefr, p.goal, p.exam_date, p.first_language, coalesce(p.daily_minutes, 10) as daily_minutes, u.timezone
       from users u left join learner_profiles p on p.user_id = u.id where u.id = $1`,
      [userId],
    );
    const params = await loadParams(q, userId);
    const level: Cefr = params.level ?? (isCefr(profile?.cefr) ? profile.cefr : "B1");
    const [{ rows: mastery }, { rows: priors }, { rows: recent }] = await Promise.all([
      q.query<{ skill: string; mastery: string; observations: number }>(
        "select skill, mastery, observations from skill_mastery where user_id = $1",
        [userId],
      ),
      q.query<{ skill: string; mastery: string }>(
        "select skill, mastery from cohort_priors where cohort_key = $1",
        [cohortKey(profile?.first_language ?? null, level, profile?.goal ?? null)],
      ),
      q.query<{ plan: LessonPlan | null }>(
        "select plan from sessions where user_id = $1 and status = 'ended' order by created_at desc limit $2",
        [userId, RECENT_SESSIONS],
      ),
    ]);
    const prior = new Map(priors.map((p) => [p.skill, Number(p.mastery)]));
    const own = new Map(mastery.map((m) => [m.skill, m]));
    const m = new Map<Skill, number>();
    for (const sk of SKILLS) {
      const o = own.get(sk);
      // A cohort prior stands in until the learner's own estimate has three observations behind it.
      const v =
        o && o.observations >= PRIOR_UNTIL_OBSERVATIONS
          ? Number(o.mastery)
          : (prior.get(sk) ?? (o ? Number(o.mastery) : CEFR_START[level]));
      m.set(sk, v);
    }
    const modeSkills = new Set(
      (await questionsIn(q, BANKS[mode]))
        .flatMap((r) => r.skills)
        .filter((s): s is Skill => m.has(s as Skill)),
    );
    // Weakest first among skills the learner has evidence on; with no evidence there is no "weakest" yet.
    const observed = [...modeSkills].filter((s) => own.has(s) || prior.has(s));
    const weakest = observed.sort((a, b) => m.get(a)! - m.get(b)!).slice(0, 3);
    const exam =
      profile?.exam_date instanceof Date
        ? profile.exam_date.toISOString().slice(0, 10)
        : (profile?.exam_date ?? null);
    const today = learnerDay(now, profile?.timezone ?? null);
    const daysToExam = exam
      ? Math.round((Date.parse(`${exam}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
      : null;
    return {
      level,
      target: CEFR_TARGET[level],
      mastery: m,
      weakest,
      topicWeights: params.topic_weights,
      recentTopics: new Set(recent.flatMap((r) => (r.plan?.questions ?? []).map((x) => x.topic))),
      daysToExam: daysToExam !== null && daysToExam >= 0 ? daysToExam : null,
      dailyMinutes: Math.min(30, Math.max(5, profile?.daily_minutes ?? 10)),
      goal: profile?.goal ?? null,
    };
  }

  async plan(
    q: Queryable,
    userId: string,
    mode: Mode,
    opts: { seed?: string; minutes?: number } = {},
  ): Promise<LessonPlan> {
    const now = this.now();
    const seed = opts.seed ?? `${userId}:${now.toISOString().slice(0, 10)}`;
    const c = await this.context(q, userId, mode);
    const all = await questionsIn(q, BANKS[mode]);
    const questions = pickQuestions(mode, all, c, seed);
    const minutes = opts.minutes ?? (mode === "ielts_mock" ? 14 : mode === "placement" ? 5 : c.dailyMinutes);

    // Reviews take about 30% of a lesson: two cards, least likely to be remembered first (one if short).
    let review_items: LessonPlan["review_items"] = [];
    if (DRILL_MODES.has(mode)) {
      const due = await this.memory.dueReviews(q, userId, now);
      review_items = due.slice(0, minutes >= 8 ? 2 : 1).map((d) => {
        const t = TAXONOMY_BY_KEY.get(d.mistake_key);
        if (d.example) {
          const said = quoteSafe(d.example.said);
          const better = quoteSafe(d.example.better);
          return {
            mistake_key: d.mistake_key,
            said,
            better,
            prompt: `Earlier they said "${said}" (${t?.description.toLowerCase() ?? "a mistake"}). Read that sentence back to them and ask them to say it the better way, "${better}", without giving the answer first.`,
          };
        }
        return {
          mistake_key: d.mistake_key,
          prompt: `Practise this point: ${t?.description ?? d.mistake_key} (for example ${t?.example ?? ""}). Give them one short sentence to fix.`,
        };
      });
    }

    const examSoon = c.goal === "ielts" && c.daysToExam !== null && c.daysToExam <= EXAM_SOON_DAYS;
    const objectives =
      mode === "placement"
        ? ["find your starting level"]
        : mode === "ielts_mock"
          ? ["answer all three parts as you would in the test"]
          : [
              ...c.weakest.map((s) => SKILL_LABELS[s]),
              ...(examSoon ? [`rehearse Part 2 and Part 3: ${c.daysToExam} days to the exam`] : []),
              ...(review_items.length ? ["fix earlier mistakes"] : []),
            ];
    const plan: LessonPlan = {
      mode,
      minutes,
      objectives: objectives.length ? objectives : ["speak at length on familiar topics"],
      questions,
      review_items,
      target_structures:
        mode === "ielts_mock" || mode === "placement"
          ? []
          : c.weakest.map((s) => SKILL_STRUCTURES[s]).filter((x): x is string => Boolean(x)),
      intro_line: "",
    };
    plan.intro_line = templateIntro(plan, c.weakest);
    return plan;
  }

  /** The LLM rewording, or the template line if it fails or says anything odd. */
  async phrase(plan: LessonPlan): Promise<string> {
    if (!this.phraser || plan.mode === "ielts_mock" || plan.mode === "placement") return plan.intro_line;
    try {
      return cleanIntro(await this.phraser.phrase(plan), plan.intro_line);
    } catch (err) {
      logger.warn({ err }, "plan phrasing failed; using the template line");
      return plan.intro_line;
    }
  }
}
