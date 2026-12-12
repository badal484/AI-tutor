import { clampBand, roundHalf, roundHalfDown, roundHalfUp } from "../../lib/bands.js";
import { CRITERIA, type AnswerScore, type Criterion } from "./types.js";

export interface CriterionScore {
  criterion: Criterion;
  band: number;
  ciLow: number;
  ciHigh: number;
  evidence: string[];
  answers: number;
  calibrated: boolean;
}

/** Published agreement per criterion, written by the evaluation harness (share within half a band). */
export type PublishedAgreement = Partial<Record<Criterion, number>>;

export interface PublicGate {
  /** Within half a band of the human average at least this often (blueprint: 75%). */
  minWithinHalf: number;
  /** Scored speech in the session, in seconds (LLD: 90 s). */
  minScoredSeconds: number;
  published: PublishedAgreement;
}

export const DEFAULT_GATE: Omit<PublicGate, "published"> = { minWithinHalf: 0.75, minScoredSeconds: 90 };

/**
 * Session band for one criterion (LLD aggregation): duration-weighted mean of the answer bands, and
 * an interval whose half-width shrinks as answers are added, sqrt(Σ w²h²) / Σ w, never below half a band.
 */
export function sessionBand(answers: AnswerScore[], crit: Criterion): CriterionScore | null {
  const ok = answers.filter((a) => a.status === "done" && a.criteria[crit] && a.durationS > 0);
  if (ok.length === 0) return null;
  const w = ok.map((a) => a.durationS);
  const sw = w.reduce((a, b) => a + b, 0);
  const bands = ok.map((a) => a.criteria[crit]!.band);
  const mu = bands.reduce((s, b, i) => s + b * w[i]!, 0) / sw;
  const hws = ok.map((a) => (a.criteria[crit]!.ciHigh - a.criteria[crit]!.ciLow) / 2);
  const hw = Math.sqrt(hws.reduce((s, h, i) => s + (w[i]! * h) ** 2, 0)) / sw;
  const band = roundHalf(mu);
  const half = Math.max(0.5, roundHalfUp(hw));
  const evidence = ok
    .map((a, i) => ({ q: a.criteria[crit]!.evidence, w: w[i]! }))
    .sort((a, b) => b.w - a.w)
    .flatMap((x) => x.q)
    .slice(0, 5);
  return {
    criterion: crit,
    band,
    ciLow: clampBand(roundHalfDown(mu - half)),
    ciHigh: clampBand(roundHalfUp(mu + half)),
    evidence,
    answers: ok.length,
    calibrated: ok.every((a) => a.criteria[crit]!.calibrated),
  };
}

export interface OverallResult {
  overallBand: number | null; // null below the public bar: show the range only
  range: [number, number];
  gatePassed: boolean;
  gateReasons: string[];
  scoredSeconds: number;
}

export function gateReasons(
  c: Partial<Record<Criterion, CriterionScore>>,
  scoredSeconds: number,
  gate: PublicGate,
): string[] {
  const reasons: string[] = [];
  for (const crit of CRITERIA) {
    const cs = c[crit];
    if (!cs) reasons.push(`${crit}: no scored answers`);
    else if (!cs.calibrated) reasons.push(`${crit}: not calibrated against human grades yet`);
    const pub = gate.published[crit];
    if (pub === undefined) reasons.push(`${crit}: no published agreement`);
    else if (pub < gate.minWithinHalf)
      reasons.push(`${crit}: agreement ${pub.toFixed(2)} below ${gate.minWithinHalf}`);
  }
  if (scoredSeconds < gate.minScoredSeconds) {
    reasons.push(`only ${Math.round(scoredSeconds)} s of scored speech (needs ${gate.minScoredSeconds})`);
  }
  return reasons;
}

/**
 * Overall band: equal-weight mean of the four criteria, rounded to the nearest half band as IELTS
 * does. The range uses the spread of the four intervals, sqrt(Σ h²) / 4. The band itself appears
 * only when the gate passes.
 */
export function overall(
  answers: AnswerScore[],
  gate: PublicGate,
): { criteria: Partial<Record<Criterion, CriterionScore>>; result: OverallResult } {
  const criteria: Partial<Record<Criterion, CriterionScore>> = {};
  for (const crit of CRITERIA) {
    const s = sessionBand(answers, crit);
    if (s) criteria[crit] = s;
  }
  const scoredSeconds = answers.filter((a) => a.status === "done").reduce((s, a) => s + a.durationS, 0);
  const present = CRITERIA.map((c) => criteria[c]).filter((x): x is CriterionScore => !!x);
  if (present.length < 4) {
    return {
      criteria,
      result: {
        overallBand: null,
        range: [0, 0],
        gatePassed: false,
        gateReasons: gateReasons(criteria, scoredSeconds, gate),
        scoredSeconds,
      },
    };
  }
  const mean = present.reduce((s, c) => s + c.band, 0) / 4;
  const spread = Math.sqrt(present.reduce((s, c) => s + ((c.ciHigh - c.ciLow) / 2) ** 2, 0)) / 4;
  const range: [number, number] = [
    roundHalfDown(mean - Math.max(0.25, spread)),
    roundHalfUp(mean + Math.max(0.25, spread)),
  ];
  const reasons = gateReasons(criteria, scoredSeconds, gate);
  return {
    criteria,
    result: {
      overallBand: reasons.length === 0 ? roundHalf(mean) : null,
      range,
      gatePassed: reasons.length === 0,
      gateReasons: reasons,
      scoredSeconds,
    },
  };
}
