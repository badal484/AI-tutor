/**
 * Skill mastery (LLD learner memory): a bounded Elo-style step per observation.
 *   expected = 1 / (1 + exp(-(mastery - item_difficulty) * 4))
 *   mastery += k * (outcome - expected), clipped to 0 and 1
 * The first observations move faster so a new learner's estimate settles in a few sessions.
 */
export const ELO_SCALE = 4;

export function eloStep(
  mastery: number,
  itemDifficulty: number,
  outcome: number,
  observations: number,
): number {
  const k = observations < 3 ? 0.2 : observations < 10 ? 0.12 : 0.08;
  const expected = 1 / (1 + Math.exp(-(mastery - itemDifficulty) * ELO_SCALE));
  const next = mastery + k * (Math.min(1, Math.max(0, outcome)) - expected);
  return Math.round(Math.min(1, Math.max(0, next)) * 1000) / 1000;
}

export const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type Cefr = (typeof CEFR_LEVELS)[number];

/** Starting mastery before any observation or cohort prior, from the learner's level. */
export const CEFR_START: Record<Cefr, number> = { A1: 0.15, A2: 0.3, B1: 0.45, B2: 0.6, C1: 0.75, C2: 0.88 };

/** Question difficulty (0 to 1) that suits each level; the planner aims for it. */
export const CEFR_TARGET: Record<Cefr, number> = { A1: 0.2, A2: 0.3, B1: 0.4, B2: 0.5, C1: 0.62, C2: 0.72 };

export const isCefr = (v: unknown): v is Cefr =>
  typeof v === "string" && (CEFR_LEVELS as readonly string[]).includes(v);

/** One step toward `toward`, never more (the one-step-a-day rule is checked by the caller). */
export function stepToward(level: Cefr, toward: Cefr): Cefr {
  const a = CEFR_LEVELS.indexOf(level);
  const b = CEFR_LEVELS.indexOf(toward);
  return CEFR_LEVELS[a + Math.sign(b - a)]!;
}

/** Cohort for priors: first language, level and goal (LLD population patterns). */
export const cohortKey = (firstLanguage: string | null, cefr: string | null, goal: string | null): string =>
  `${(firstLanguage ?? "unknown").toLowerCase()}|${cefr ?? "unknown"}|${goal ?? "unknown"}`;

/** Cohorts smaller than this never produce a prior (and the table's check enforces it). */
export const MIN_COHORT = 50;

/** A prior stands in until the learner has three observations of that skill. */
export const PRIOR_UNTIL_OBSERVATIONS = 3;

/**
 * The outcome one answer gives a skill: 1 with no error of that skill, 0.5 per minor and 0 for any major
 * error, so a single slip doesn't count as failing the skill.
 */
export function answerOutcome(errors: { severity: "minor" | "major" }[]): number {
  if (errors.some((e) => e.severity === "major")) return 0;
  return Math.max(0, 1 - 0.5 * errors.length);
}
