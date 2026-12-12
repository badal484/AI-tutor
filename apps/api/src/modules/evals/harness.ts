import { roundHalf } from "../../lib/bands.js";
import { unitHash } from "../../lib/hash.js";
import { CRITERIA, type AnswerScore, type Criterion } from "../assessment/types.js";
import type { HumanLabel, PilotItem } from "../pilot/types.js";
import { pairMetrics, stdev, wordErrorRate, type PairMetrics } from "./metrics.js";

export type Split = "all" | "locked" | "train";
export const LOCKED_SHARE = 0.2;

/**
 * Deterministic split: 20% of items form the locked test set (never used for fitting), chosen by a
 * hash of the speaker code so one speaker's answers never sit on both sides.
 */
export function isLocked(item: Pick<PilotItem, "speakerCode">): boolean {
  return unitHash(`locked:${item.speakerCode}`) < LOCKED_SHARE;
}

export function inSplit(item: Pick<PilotItem, "speakerCode">, split: Split): boolean {
  if (split === "all") return true;
  return split === "locked" ? isLocked(item) : !isLocked(item);
}

/** Minimum graded answers in a group before its gate check counts (Global-readiness review). */
export const MIN_GROUP_N = 30;

export interface GroupRow extends PairMetrics {
  group: string;
  countsForGate: boolean;
}

export interface CriterionReport {
  ai: PairMetrics; // AI band vs the human average
  humanCeiling: PairMetrics; // first grader vs second grader on doubly graded items
  lowBand: PairMetrics; // items with human average ≤ 5, to catch score compression
  aiStdev: number | null;
  humanStdev: number | null;
  byAccentGroup: GroupRow[];
  byFirstLanguage: GroupRow[];
  byHumanBand: GroupRow[];
}

export interface GateCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface EvalReport {
  generatedAt: string;
  split: Split;
  engineVersion: string | null;
  items: {
    total: number;
    scored: number;
    graded: number;
    doublyGraded: number;
    failed: number;
    uncalibrated: number;
  };
  criteria: Record<Criterion, CriterionReport>;
  overall: PairMetrics;
  werByAccentGroup: { group: string; n: number; meanWer: number | null }[];
  gate: { passed: boolean; checks: GateCheck[] };
  /** Within-half agreement per criterion, the input to the public gate in the scoring module. */
  publishedAgreement: Partial<Record<Criterion, number>>;
}

export interface EvalOptions {
  split?: Split;
  minWithinHalf?: number; // blueprint bar: 0.75
  maxGroupMaeGap?: number; // Global-readiness: 0.25
  baseline?: EvalReport | null; // offline gate: candidate vs stable
  maxWithinHalfDrop?: number; // blueprint: 0.10
  transcripts?: Map<string, string>; // item id → AI transcript, for WER
  now?: Date;
}

interface Row {
  item: PilotItem;
  ai: AnswerScore;
  humanAvg: Record<Criterion, number>;
  pair: [Record<Criterion, number>, Record<Criterion, number>] | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function groupRows(rows: Row[], crit: Criterion, key: (r: Row) => string): GroupRow[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups.entries()]
    .map(([group, rs]) => ({
      group,
      countsForGate: rs.length >= MIN_GROUP_N,
      ...pairMetrics(
        rs.map((r) => r.ai.criteria[crit]!.band),
        rs.map((r) => r.humanAvg[crit]),
      ),
    }))
    .sort((a, b) => b.n - a.n || a.group.localeCompare(b.group));
}

/**
 * The scoring gate (blueprint "Validating against humans" and LLD validation metrics): exact, within
 * half a band, MAE and QWK per criterion, the human-human ceiling, a low-band slice, and error by
 * accent group, first language and band.
 */
export function evaluate(
  items: PilotItem[],
  labels: HumanLabel[],
  scores: Map<string, AnswerScore>,
  opts: EvalOptions = {},
): EvalReport {
  const split = opts.split ?? "all";
  const minWithinHalf = opts.minWithinHalf ?? 0.75;
  const maxGap = opts.maxGroupMaeGap ?? 0.25;
  const inSet = items.filter((i) => inSplit(i, split));

  const labelsByItem = new Map<string, HumanLabel[]>();
  for (const l of labels) labelsByItem.set(l.itemId, [...(labelsByItem.get(l.itemId) ?? []), l]);

  let failed = 0;
  let uncalibrated = 0;
  let scored = 0;
  const rows: Row[] = [];
  for (const item of inSet) {
    const ai = scores.get(item.id);
    if (ai?.status === "failed") failed += 1;
    if (ai?.status === "done") {
      scored += 1;
      if (ai.flags.includes("uncalibrated")) uncalibrated += 1;
    }
    const ls = (labelsByItem.get(item.id) ?? [])
      .filter((l) => l.blind)
      .sort((a, b) => a.graderId.localeCompare(b.graderId));
    if (!ai || ai.status !== "done" || ls.length === 0) continue;
    if (!CRITERIA.every((c) => ai.criteria[c])) continue;
    const humanAvg = Object.fromEntries(CRITERIA.map((c) => [c, mean(ls.map((l) => l.bands[c]))])) as Record<
      Criterion,
      number
    >;
    rows.push({ item, ai, humanAvg, pair: ls.length >= 2 ? [ls[0]!.bands, ls[1]!.bands] : null });
  }

  const criteria = {} as Record<Criterion, CriterionReport>;
  for (const c of CRITERIA) {
    const pairs = rows.filter((r) => r.pair);
    const low = rows.filter((r) => r.humanAvg[c] <= 5);
    criteria[c] = {
      ai: pairMetrics(
        rows.map((r) => r.ai.criteria[c]!.band),
        rows.map((r) => r.humanAvg[c]),
      ),
      humanCeiling: pairMetrics(
        pairs.map((r) => r.pair![0][c]),
        pairs.map((r) => r.pair![1][c]),
      ),
      lowBand: pairMetrics(
        low.map((r) => r.ai.criteria[c]!.band),
        low.map((r) => r.humanAvg[c]),
      ),
      aiStdev: stdev(rows.map((r) => r.ai.criteria[c]!.band)),
      humanStdev: stdev(rows.map((r) => r.humanAvg[c])),
      byAccentGroup: groupRows(rows, c, (r) => r.item.accentGroup),
      byFirstLanguage: groupRows(rows, c, (r) => r.item.firstLanguage.toLowerCase()),
      byHumanBand: groupRows(rows, c, (r) => {
        const b = Math.floor(roundHalf(r.humanAvg[c]));
        return b <= 4 ? "≤4" : b >= 8 ? "8+" : String(b);
      }),
    };
  }

  const overall = pairMetrics(
    rows.map((r) => roundHalf(mean(CRITERIA.map((c) => r.ai.criteria[c]!.band)))),
    rows.map((r) => mean(CRITERIA.map((c) => r.humanAvg[c]))),
  );

  // STT word error rate per accent group, where a human reference transcript exists.
  const werGroups = new Map<string, number[]>();
  for (const item of inSet) {
    const hyp = opts.transcripts?.get(item.id);
    if (!item.referenceTranscript || !hyp) continue;
    const wer = wordErrorRate(item.referenceTranscript, hyp);
    if (wer !== null) werGroups.set(item.accentGroup, [...(werGroups.get(item.accentGroup) ?? []), wer]);
  }
  const werByAccentGroup = [...werGroups.entries()].map(([group, ws]) => ({
    group,
    n: ws.length,
    meanWer: Math.round(mean(ws) * 1000) / 1000,
  }));

  // ---- Gate ----
  const checks: GateCheck[] = [];
  for (const c of CRITERIA) {
    const m = criteria[c];
    const wh = m.ai.withinHalf;
    checks.push({
      name: `${c}: within half a band ≥ ${minWithinHalf}`,
      passed: wh !== null && wh >= minWithinHalf,
      detail: wh === null ? "no graded answers" : `${wh} over ${m.ai.n} answers`,
    });
    const ceil = m.humanCeiling.withinHalf;
    checks.push({
      name: `${c}: no worse than the two humans are with each other`,
      passed: wh !== null && ceil !== null && wh >= ceil,
      detail:
        ceil === null
          ? "no doubly graded answers yet"
          : `AI ${wh} vs humans ${ceil} over ${m.humanCeiling.n} pairs`,
    });
    for (const g of m.byAccentGroup.filter((g) => g.countsForGate)) {
      const gap = g.mae! - m.ai.mae!;
      checks.push({
        name: `${c}: ${g.group} error within ${maxGap} of overall`,
        passed: gap <= maxGap + 1e-9,
        detail: `MAE ${g.mae} vs ${m.ai.mae} (n=${g.n})`,
      });
    }
    if (opts.baseline) {
      const base = opts.baseline.criteria[c]?.ai.withinHalf;
      const drop = opts.maxWithinHalfDrop ?? 0.1;
      checks.push({
        name: `${c}: within-half drop vs baseline ≤ ${drop}`,
        passed: wh !== null && base !== null && base !== undefined && wh - base >= -drop - 1e-9,
        detail: `candidate ${wh} vs baseline ${base ?? "n/a"}`,
      });
    }
  }

  const publishedAgreement: Partial<Record<Criterion, number>> = {};
  for (const c of CRITERIA) {
    const wh = criteria[c].ai.withinHalf;
    if (wh !== null) publishedAgreement[c] = wh;
  }

  return {
    generatedAt: (opts.now ?? new Date()).toISOString(),
    split,
    engineVersion: rows[0]?.ai.engineVersion ?? null,
    items: {
      total: inSet.length,
      scored,
      graded: rows.length,
      doublyGraded: rows.filter((r) => r.pair).length,
      failed,
      uncalibrated,
    },
    criteria,
    overall,
    werByAccentGroup,
    gate: { passed: checks.length > 0 && checks.every((c) => c.passed), checks },
    publishedAgreement,
  };
}
