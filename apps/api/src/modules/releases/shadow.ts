import { json, one, type Db } from "../../db/db.js";
import { newId } from "../../lib/ids.js";
import { logger } from "../../lib/logger.js";
import { audit } from "../../platform/audit.js";
import { releaseGuardActions } from "../../platform/metrics.js";
import { emit } from "../../platform/outbox.js";
import {
  calibrationIds,
  type CalibrationModel,
  type CalibrationRegistry,
} from "../assessment/calibration/model.js";
import { CRITERIA, type Criterion } from "../assessment/types.js";
import type { Notifier } from "../notifications/notifier.js";

/**
 * The hourly shadow guard (LLD shadow and canary). A calibration release runs in shadow for 7 days:
 * it scores every live answer next to stable, and the learner sees only stable. After 7 days it is
 * promoted when its mean shift from stable is under a quarter band on every criterion and its
 * agreement with human audits is at least stable's; otherwise it is rolled back. With too few audits
 * it stays in shadow and the founder is told once, so a person decides.
 */
export const SHADOW = {
  days: 7,
  /** The largest mean difference from stable, per criterion, in bands. */
  maxMeanShift: 0.25,
  /** Graded answers needed before agreement counts. */
  minAudits: 30,
  /** Scored answers needed before the shift counts. */
  minAnswers: 100,
  /** Share of shadow-scored answers (with kept audio and model-improvement consent) sent for grading. */
  auditRate: 0.05,
} as const;

export interface ShadowDeps {
  db: Db;
  notifier: Notifier;
  now: () => Date;
  calibrations?: CalibrationRegistry;
  /** Promotion and rollback notices (OPS_ALERT_EMAIL); logged only when unset. */
  alertEmail?: string;
  /** Called after a promotion, so this process reads the new live.json straight away. */
  onPromoted?: () => void;
}

interface ShadowRelease {
  id: string;
  target: string;
  from_version: string;
  to_version: string;
  started_at: Date | null;
}

type Bands = Partial<Record<Criterion, number>>;

export interface ShadowStats {
  answers: number;
  meanShift: Partial<Record<Criterion, number>>;
  audits: number;
  withinHalf: { shadow: number | null; stable: number | null };
}

/** Bands per criterion from a stored score. */
function bandsOf(score: { criteria?: Partial<Record<Criterion, { band: number }>> } | null): Bands {
  const out: Bands = {};
  for (const c of CRITERIA) {
    const b = score?.criteria?.[c]?.band;
    if (typeof b === "number") out[c] = b;
  }
  return out;
}

/** Pure: the shift and the audit agreement from paired scores and human grades. */
export function shadowStats(
  pairs: { turn: string; stable: Bands; shadow: Bands }[],
  human: Map<string, Bands>,
): ShadowStats {
  const meanShift: Partial<Record<Criterion, number>> = {};
  for (const c of CRITERIA) {
    const diffs = pairs.flatMap((p) =>
      p.stable[c] !== undefined && p.shadow[c] !== undefined ? [p.shadow[c]! - p.stable[c]!] : [],
    );
    if (diffs.length) meanShift[c] = round3(diffs.reduce((s, x) => s + x, 0) / diffs.length);
  }
  let audits = 0;
  const hits = { shadow: 0, stable: 0 };
  let n = 0;
  for (const p of pairs) {
    const h = human.get(p.turn);
    if (!h) continue;
    audits++;
    for (const c of CRITERIA) {
      if (h[c] === undefined || p.stable[c] === undefined || p.shadow[c] === undefined) continue;
      n++;
      if (Math.abs(p.shadow[c]! - h[c]!) <= 0.5) hits.shadow++;
      if (Math.abs(p.stable[c]! - h[c]!) <= 0.5) hits.stable++;
    }
  }
  return {
    answers: pairs.length,
    meanShift,
    audits,
    withinHalf: { shadow: n ? round3(hits.shadow / n) : null, stable: n ? round3(hits.stable / n) : null },
  };
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

export type ShadowVerdict =
  | { action: "wait"; reason: string }
  | { action: "short"; reason: string }
  | { action: "promoted"; reason: string }
  | { action: "rolled_back"; reason: string };

/** Pure: what to do with a release in shadow, given how long it has run and its stats. */
export function shadowVerdict(days: number, s: ShadowStats): ShadowVerdict {
  if (days < SHADOW.days) return { action: "wait", reason: `${days.toFixed(1)} of ${SHADOW.days} days` };
  if (s.answers < SHADOW.minAnswers || s.audits < SHADOW.minAudits) {
    return {
      action: "short",
      reason: `${s.answers} answers scored (need ${SHADOW.minAnswers}) and ${s.audits} graded (need ${SHADOW.minAudits})`,
    };
  }
  const moved = (Object.entries(s.meanShift) as [Criterion, number][]).filter(
    ([, v]) => Math.abs(v) >= SHADOW.maxMeanShift,
  );
  if (moved.length) {
    return {
      action: "rolled_back",
      reason: moved
        .map(([c, v]) => `${c} moved ${v > 0 ? "up" : "down"} ${Math.abs(v).toFixed(2)} bands on average`)
        .join("; "),
    };
  }
  const { shadow, stable } = s.withinHalf;
  if (shadow === null || stable === null || shadow < stable) {
    return {
      action: "rolled_back",
      reason: `within half a band of the graders ${pct(shadow)} vs stable ${pct(stable)}`,
    };
  }
  return {
    action: "promoted",
    reason: `${Math.floor(days)} days, ${s.answers} answers, ${s.audits} graded: within half a band ${pct(shadow)} vs stable ${pct(stable)}`,
  };
}

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

async function loadStats(db: Db, rel: ShadowRelease): Promise<ShadowStats> {
  const { rows } = await db.query<{ turn_id: string; shadow: unknown; stable: unknown }>(
    `select s.turn_id, s.score as shadow, st.score as stable
       from assessments s
       join lateral (select x.score from assessments x
                      where x.turn_id = s.turn_id and x.status = 'done' order by x.created_at desc limit 1) st on true
      where s.score->>'shadow_release' = $1`,
    [rel.id],
  );
  const pairs = rows.map((r) => ({
    turn: r.turn_id,
    shadow: bandsOf(r.shadow as never),
    stable: bandsOf(r.stable as never),
  }));
  const { rows: labels } = await db.query<{ turn_id: string; bands: Record<string, number> }>(
    `select i.turn_id, l.bands from human_labels l join eval_items i on i.id = l.item_id
      where i.turn_id in (select turn_id from assessments where score->>'shadow_release' = $1)`,
    [rel.id],
  );
  // Several graders on one answer count as their average; the grading page calls pronunciation "p".
  const sums = new Map<string, { sum: Bands; n: Bands }>();
  for (const l of labels) {
    const e = sums.get(l.turn_id) ?? { sum: {}, n: {} };
    for (const c of CRITERIA) {
      const v = l.bands[c === "pron" ? "p" : c];
      if (typeof v !== "number") continue;
      e.sum[c] = (e.sum[c] ?? 0) + v;
      e.n[c] = (e.n[c] ?? 0) + 1;
    }
    sums.set(l.turn_id, e);
  }
  const human = new Map<string, Bands>();
  for (const [turn, e] of sums) {
    const b: Bands = {};
    for (const c of CRITERIA) if (e.n[c]) b[c] = e.sum[c]! / e.n[c]!;
    human.set(turn, b);
  }
  return shadowStats(pairs, human);
}

export async function guardShadow(d: ShadowDeps, rel: ShadowRelease) {
  const now = d.now();
  const start = rel.started_at ? new Date(rel.started_at) : now;
  const stats = await loadStats(d.db, rel);
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  for (const arm of ["shadow", "stable"] as const) {
    await d.db.query(
      `insert into release_metrics (release_id, arm, hour, metrics) values ($1, $2, $3, $4::jsonb)
       on conflict (release_id, arm, hour) do update set metrics = excluded.metrics`,
      [
        rel.id,
        arm,
        hour,
        json({
          answers: stats.answers,
          audits: stats.audits,
          within_half: stats.withinHalf[arm],
          ...(arm === "shadow" ? { mean_shift: stats.meanShift } : {}),
        }),
      ],
    );
  }
  const days = (now.getTime() - start.getTime()) / 86_400_000;
  const verdict = shadowVerdict(days, stats);
  if (verdict.action === "wait") return { release: rel.id, ...verdict, stats };
  if (verdict.action === "short") {
    await noticeOnce(d, rel, verdict.reason);
    return { release: rel.id, ...verdict, stats };
  }
  let models: Partial<Record<Criterion, CalibrationModel>> | null = null;
  if (verdict.action === "promoted") {
    const ids = calibrationIds(rel.to_version);
    models = ids && d.calibrations ? await d.calibrations.models(ids) : null;
    if (!models) throw new Error(`release ${rel.id}: cannot load its calibration models`);
  }
  const done = await endShadow(d, rel, verdict.action, verdict.reason, stats, models);
  return { release: rel.id, action: done ? verdict.action : "none", reason: verdict.reason, stats };
}

/** Tells the founder once that a shadow release is past 7 days without enough data to decide. */
async function noticeOnce(d: ShadowDeps, rel: ShadowRelease, reason: string) {
  const { rowCount } = await d.db.query(
    `insert into notification_log (id, kind, target_id, channel) values ($1, 'shadow_short', $2, 'email')
     on conflict (kind, target_id) do nothing`,
    [newId(), rel.id],
  );
  if (!rowCount) return;
  const subject = `Scoring release still in shadow: ${rel.target} ${rel.to_version}`;
  const text = `${subject}\n\nSeven days have passed but there is not enough data to decide: ${reason}.\nIt keeps scoring in shadow. Grade more answers on the Grading page, or roll it back on the Releases page.\n\nRelease id: ${rel.id}`;
  logger.warn({ release: rel.id, reason }, "shadow release short of data");
  if (d.alertEmail) {
    await d.notifier
      .email({ to: d.alertEmail, subject, text })
      .catch((err) => logger.warn({ err: (err as Error).message }, "shadow notice not sent"));
  }
}

async function endShadow(
  d: ShadowDeps,
  rel: ShadowRelease,
  status: "promoted" | "rolled_back",
  reason: string,
  stats: ShadowStats,
  models: Partial<Record<Criterion, CalibrationModel>> | null,
): Promise<boolean> {
  const changed = await d.db.tx(async (q) => {
    const before = await one<{ status: string }>(q, "select status from releases where id = $1 for update", [
      rel.id,
    ]);
    if (before?.status !== "shadow") return false; // a person acted first
    await q.query("update releases set status = $2, ended_at = $3, updated_at = now() where id = $1", [
      rel.id,
      status,
      d.now(),
    ]);
    // Inside the transaction, so a failed write leaves the release in shadow for the next run.
    const live = status === "promoted" && models ? await d.calibrations!.promote(models) : undefined;
    await audit(q, {
      actor: null,
      role: "system",
      action: `release.${status}`,
      target: `release:${rel.id}`,
      before,
      after: { status, stats, ...(live ? { live } : {}) },
      reason: `shadow_guard: ${reason}`,
    });
    await emit(q, status === "promoted" ? "release.promoted" : "release.rolled_back", rel.id, {
      release_id: rel.id,
      target: rel.target,
      reason,
    });
    return true;
  });
  if (!changed) return false;
  if (status === "promoted") d.onPromoted?.();
  releaseGuardActions.inc({ action: status });
  const subject =
    status === "promoted"
      ? `Scoring release promoted: ${rel.target} ${rel.to_version}`
      : `Scoring release rolled back: ${rel.target} ${rel.to_version}`;
  const next =
    status === "promoted"
      ? "New answers use the new calibration within 5 minutes. Earlier answers keep their scores unless you rescore them."
      : "Learners never saw its scores, so nothing needs undoing.";
  logger.warn({ release: rel.id, status, reason }, "shadow guard acted");
  if (d.alertEmail) {
    await d.notifier
      .email({
        to: d.alertEmail,
        subject,
        text: `${subject}\n\n${reason}\n\n${next}\n\nRelease id: ${rel.id}`,
      })
      .catch((err) => logger.warn({ err: (err as Error).message }, "shadow notice not sent"));
  }
  return true;
}

/** Every calibration release in shadow, each on its own so one release's error doesn't stop the others. */
export async function runShadowGuard(d: ShadowDeps) {
  const { rows } = await d.db.query<ShadowRelease>(
    `select id, target, from_version, to_version, started_at from releases
      where status = 'shadow' and kind = 'calibration' order by started_at`,
  );
  const results: unknown[] = [];
  const errors: unknown[] = [];
  for (const rel of rows) {
    try {
      results.push(await guardShadow(d, rel));
    } catch (err) {
      errors.push(err);
      logger.error({ err, release: rel.id }, "shadow guard failed for a release");
    }
  }
  if (errors.length > 0) throw errors[0];
  return { releases: rows.length, results };
}
