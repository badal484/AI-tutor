import { unitHash } from "../../lib/hash.js";
import type { Queryable } from "../../db/db.js";
import type { Mode } from "../config/runtime.js";
import { questionsIn, type QuestionRow } from "./repo.js";

/** What a session works on, decided by code before the session (LLD lesson planner). */
export interface PlannedQuestion {
  id: string;
  part: 1 | 2 | 3 | null;
  text: string;
  cue: string[] | null;
  topic: string;
  skills: string[];
}

export interface LessonPlan {
  mode: Mode;
  minutes: number;
  objectives: string[];
  questions: PlannedQuestion[];
  /** FSRS reviews for the end of the session; said and better let the tutor judge the drill. */
  review_items: { mistake_key: string; prompt: string; said?: string; better?: string }[];
  target_structures: string[];
  intro_line: string;
}

/** The learner-memory module's MemoryPlanner is the product planner; FormatPlanner is the plain fallback. */
export interface LessonPlanner {
  plan(
    q: Queryable,
    userId: string,
    mode: Mode,
    opts?: { seed?: string; minutes?: number },
  ): Promise<LessonPlan>;
  /** Optional: one LLM call that rewords the plan's intro line, run outside any transaction. */
  phrase?(plan: LessonPlan): Promise<string>;
}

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

/** Deterministic shuffle by a seed, so a plan can be rebuilt exactly. */
function pick<T extends { id: string }>(items: T[], n: number, seed: string): T[] {
  return [...items].sort((a, b) => unitHash(`${seed}:${a.id}`) - unitHash(`${seed}:${b.id}`)).slice(0, n);
}

/**
 * The format-only planner: picks questions in the shape each mode needs (IELTS mock: Part 1 on two
 * topics, one cue card, Part 3 on the cue card's topic). It knows nothing about the learner yet.
 */
export class FormatPlanner implements LessonPlanner {
  async plan(
    q: Queryable,
    userId: string,
    mode: Mode,
    opts: { seed?: string; minutes?: number } = {},
  ): Promise<LessonPlan> {
    const seed = opts.seed ?? `${userId}:${new Date().toISOString().slice(0, 10)}`;
    let questions: PlannedQuestion[];
    if (mode === "ielts_mock" || mode === "ielts_coach") {
      const all = await questionsIn(q, ["ielts_p1", "ielts_p2", "ielts_p3"]);
      const p1Topics = pick(
        [...new Set(all.filter((r) => r.bank === "ielts_p1").map((r) => r.topic))].map((t) => ({ id: t })),
        2,
        seed,
      ).map((t) => t.id);
      const p1 = p1Topics.flatMap((t) =>
        all.filter((r) => r.bank === "ielts_p1" && r.topic === t).slice(0, mode === "ielts_mock" ? 3 : 2),
      );
      const cue = pick(
        all.filter((r) => r.bank === "ielts_p2"),
        1,
        seed,
      );
      const p3 = all.filter((r) => r.bank === "ielts_p3" && r.topic === cue[0]?.topic);
      questions = [
        ...p1,
        ...cue,
        ...(p3.length
          ? p3
          : pick(
              all.filter((r) => r.bank === "ielts_p3"),
              2,
              seed,
            )),
      ].map(toPlanned);
      if (mode === "ielts_coach") questions = questions.slice(0, 6);
    } else if (mode === "interview") {
      const all = await questionsIn(q, ["interview"]);
      const intro = all.filter((r) => r.topic === "introduction");
      questions = [
        ...intro,
        ...pick(
          all.filter((r) => r.topic !== "introduction"),
          4,
          seed,
        ),
      ].map(toPlanned);
    } else if (mode === "everyday") {
      questions = pick(await questionsIn(q, ["everyday"]), 2, seed).map(toPlanned);
    } else {
      const all = await questionsIn(q, ["placement"]);
      questions = [...all.filter((r) => r.cue_card === null), ...all.filter((r) => r.cue_card !== null)].map(
        toPlanned,
      );
    }
    const minutes = opts.minutes ?? (mode === "ielts_mock" ? 14 : mode === "placement" ? 5 : 10);
    return {
      mode,
      minutes,
      objectives:
        mode === "placement" ? ["find your starting level"] : ["speak at length on familiar topics"],
      questions,
      review_items: [],
      target_structures: [],
      intro_line:
        mode === "ielts_mock"
          ? "This is a full IELTS Speaking practice test in three parts."
          : mode === "placement"
            ? "This short chat helps me find your starting level."
            : "Let's practise speaking together.",
    };
  }
}
