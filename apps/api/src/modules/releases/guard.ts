import { json, one, type Db, type Queryable } from "../../db/db.js";
import { logger } from "../../lib/logger.js";
import { audit } from "../../platform/audit.js";
import { releaseGuardActions } from "../../platform/metrics.js";
import { emit } from "../../platform/outbox.js";
import { applyRelease, type Release } from "../config/registry.js";
import {
  DEFAULT_RUNTIME,
  MODES,
  RuntimeConfigSchema,
  type Mode,
  type RuntimeConfig,
} from "../config/runtime.js";
import type { Notifier } from "../notifications/notifier.js";
import { msprt, percentile, type ArmRates } from "./stats.js";

/**
 * The hourly canary guard (LLD config, canary and rollback). For each release in canary it compares
 * the canary arm with the stable arm on cumulative data since the canary started, rolls the release
 * back on any breach, and promotes it after 7 clean days and enough sessions. A guard run that fails
 * never rolls back; the job's failure alert covers it.
 */

/** The canary guard's thresholds (LLD table; estimates to revisit after the pilot). */
export const GUARD = {
  /** α = 0.05 split over the five rate guards. */
  alpha: 0.01,
  /** A rate guard breaches only if the canary's rate is also at least this multiple of stable's. */
  rateRatio: 1.5,
  /** The latency and cost guards breach above stable × this. */
  thresholdRatio: 1.1,
  promoteAfterDays: 7,
  promoteMinSessions: 300,
  minSample: {
    dispute: 100,
    abandon: 100,
    thumbs_down: 50,
    not_wrong: 200,
    cutoff: 500,
    p95: 500,
    cost: 1000,
  },
  /** A session shorter than this that the learner ended counts as an early abandonment. */
  earlyAbandonS: 120,
} as const;

export interface SessionSignals {
  user_id: string;
  billable_s: number;
  end_reason: string | null;
  cutoffs: number;
  disputes: number;
  student_turns: number;
  corrections: number;
  not_wrong: number;
  helpful: boolean | null;
  /** Null when any of the session's usage has no unit price yet: its cost isn't known. */
  cost_usd: number | null;
}

export interface LatencySample {
  hour: string;
  e2e: number;
}

export interface ArmData {
  sessions: SessionSignals[];
  latency: LatencySample[];
}

export interface GuardResult {
  name: string;
  kind: "rate" | "threshold" | "safety";
  canary: number | null;
  stable: number | null;
  canarySample: number;
  stableSample: number;
  minSample: number;
  lambda?: number;
  breach: boolean;
  detail?: string;
}

/** One rate per learner: their events over their exposures, learners with no exposure left out. */
function perUser(
  sessions: SessionSignals[],
  pick: (s: SessionSignals) => { exposures: number; events: number },
): ArmRates {
  const by = new Map<string, { exposures: number; events: number }>();
  for (const s of sessions) {
    const v = pick(s);
    if (v.exposures <= 0) continue;
    const cur = by.get(s.user_id) ?? { exposures: 0, events: 0 };
    cur.exposures += v.exposures;
    cur.events += v.events;
    by.set(s.user_id, cur);
  }
  const rates: number[] = [];
  let exposures = 0;
  let events = 0;
  for (const v of by.values()) {
    rates.push(v.events / v.exposures);
    exposures += v.exposures;
    events += v.events;
  }
  return { rates, exposures, events };
}

const RATE_GUARDS: {
  name: keyof typeof GUARD.minSample;
  pick: (s: SessionSignals) => { exposures: number; events: number };
}[] = [
  { name: "dispute", pick: (s) => ({ exposures: 1, events: s.disputes > 0 ? 1 : 0 }) },
  {
    name: "abandon",
    pick: (s) => ({
      exposures: 1,
      events:
        s.billable_s < GUARD.earlyAbandonS && (s.end_reason === "user_left" || s.end_reason === "user_ended")
          ? 1
          : 0,
    }),
  },
  {
    name: "thumbs_down",
    pick: (s) => ({ exposures: s.helpful === null ? 0 : 1, events: s.helpful === false ? 1 : 0 }),
  },
  {
    name: "not_wrong",
    pick: (s) => ({ exposures: s.corrections, events: Math.min(s.not_wrong, s.corrections) }),
  },
  {
    name: "cutoff",
    pick: (s) => ({ exposures: s.student_turns, events: Math.min(s.cutoffs, s.student_turns) }),
  },
];

/** p95 of the agent-measured end-of-speech to first audio, by hour. */
function hourlyP95(latency: LatencySample[]): Map<string, number> {
  const by = new Map<string, number[]>();
  for (const l of latency) by.set(l.hour, [...(by.get(l.hour) ?? []), l.e2e]);
  const out = new Map<string, number>();
  for (const [h, xs] of by) out.set(h, percentile(xs, 95)!);
  return out;
}

/** Every guard's verdict for one release; pure, so it is tested without a database. */
export function evaluateGuards(
  canary: ArmData,
  stable: ArmData,
  safetyViolations: number,
  completeHours: string[],
): GuardResult[] {
  const out: GuardResult[] = [];
  for (const g of RATE_GUARDS) {
    const c = perUser(canary.sessions, g.pick);
    const s = perUser(stable.sessions, g.pick);
    const min = GUARD.minSample[g.name];
    const test = msprt(c, s);
    const enough = c.exposures >= min && s.exposures >= min;
    const breach =
      enough &&
      test.diff > 0 &&
      test.canaryMean >= GUARD.rateRatio * test.stableMean &&
      test.lambda >= 1 / GUARD.alpha;
    out.push({
      name: g.name,
      kind: "rate",
      canary: c.rates.length ? test.canaryMean : null,
      stable: s.rates.length ? test.stableMean : null,
      canarySample: c.exposures,
      stableSample: s.exposures,
      minSample: min,
      lambda: test.lambda,
      breach,
    });
  }

  // Latency: canary p95 over stable × 1.10 in each of the last two complete hours.
  const cp = hourlyP95(canary.latency);
  const sp = hourlyP95(stable.latency);
  const lastTwo = completeHours.slice(-2);
  const overIn = lastTwo.filter((h) => {
    const c = cp.get(h);
    const s = sp.get(h);
    return c !== undefined && s !== undefined && c > GUARD.thresholdRatio * s;
  });
  const enoughTurns =
    canary.latency.length >= GUARD.minSample.p95 && stable.latency.length >= GUARD.minSample.p95;
  const lastHour = lastTwo.at(-1);
  out.push({
    name: "p95_first_audio",
    kind: "threshold",
    canary: lastHour !== undefined ? (cp.get(lastHour) ?? null) : null,
    stable: lastHour !== undefined ? (sp.get(lastHour) ?? null) : null,
    canarySample: canary.latency.length,
    stableSample: stable.latency.length,
    minSample: GUARD.minSample.p95,
    breach: enoughTurns && lastTwo.length === 2 && overIn.length === 2,
  });

  // Cost per minute, cumulative, over the sessions whose usage is all priced: an unpriced row would
  // otherwise count as free and hide a cost rise.
  const cost = (a: ArmData) => {
    const priced = a.sessions.filter((s) => s.cost_usd !== null);
    const minutes = priced.reduce((n, s) => n + s.billable_s, 0) / 60;
    const usd = priced.reduce((n, s) => n + (s.cost_usd ?? 0), 0);
    return { minutes, perMin: minutes > 0 ? usd / minutes : null };
  };
  const cc = cost(canary);
  const sc = cost(stable);
  out.push({
    name: "cost_per_minute",
    kind: "threshold",
    canary: cc.perMin,
    stable: sc.perMin,
    canarySample: Math.round(cc.minutes),
    stableSample: Math.round(sc.minutes),
    minSample: GUARD.minSample.cost,
    breach:
      cc.minutes >= GUARD.minSample.cost &&
      sc.minutes >= GUARD.minSample.cost &&
      cc.perMin !== null &&
      sc.perMin !== null &&
      sc.perMin > 0 &&
      cc.perMin > GUARD.thresholdRatio * sc.perMin,
  });

  out.push({
    name: "safety",
    kind: "safety",
    canary: safetyViolations,
    stable: null,
    canarySample: canary.sessions.length,
    stableSample: stable.sessions.length,
    minSample: 0,
    breach: safetyViolations > 0,
  });
  return out;
}

/** The modes whose live config this release changes; the stable arm is those modes' stable sessions. */
export function modesTouched(rel: Release): Mode[] {
  return MODES.filter((m) => applyRelease(DEFAULT_RUNTIME[m], rel, m) !== DEFAULT_RUNTIME[m]);
}

const SESSIONS_SQL = `
  select s.user_id, s.billable_s, s.end_reason, s.cutoffs,
    (select count(*) from disputes d join assessments x on x.id = d.assessment_id
      where d.kind = 'score' and x.session_id = s.id)::int as disputes,
    (select count(*) from turns t where t.session_id = s.id and t.speaker = 'student')::int as student_turns,
    (select coalesce(sum(jsonb_array_length(case when jsonb_typeof(x.score->'corrections') = 'array'
                                                  then x.score->'corrections' else '[]'::jsonb end)), 0)
       from assessments x where x.session_id = s.id and x.status = 'done')::int as corrections,
    (select count(*) from disputes d where d.kind = 'correction' and d.reason <> 'helpful'
       and d.turn_id in (select t.id from turns t where t.session_id = s.id))::int as not_wrong,
    (select r.helpful from session_ratings r where r.session_id = s.id) as helpful,
    (select case when bool_or(l.unit_cost_usd is null) then null
                 else coalesce(sum(l.quantity * l.unit_cost_usd), 0)::float8 end from usage_ledger l
      where l.session_id = s.id and l.at >= $1) as cost_usd
  from sessions s
  where s.created_at >= $1 and s.created_at < $2 and s.status = 'ended'`;

const LATENCY_SQL = `
  select to_char(date_trunc('hour', t.created_at at time zone 'UTC'), 'YYYY-MM-DD"T"HH24') as hour,
         (t.latency->>'e2e_ms')::float8 as e2e
  from turns t join sessions s on s.id = t.session_id
  where t.speaker = 'tutor' and t.latency ? 'e2e_ms' and t.created_at >= $1 and t.created_at < $2
    and s.created_at >= $1`;

async function loadArm(
  q: Queryable,
  from: Date,
  to: Date,
  arm: { variant: string; modes?: Mode[] },
): Promise<ArmData> {
  const cond = arm.modes ? " and s.release_variant = $3 and s.mode = any($4)" : " and s.release_variant = $3";
  const params: unknown[] = [from, to, arm.variant, ...(arm.modes ? [arm.modes] : [])];
  const sessions = await q.query<SessionSignals>(SESSIONS_SQL + cond, params);
  const latency = await q.query<LatencySample>(LATENCY_SQL + cond, params);
  return {
    sessions: sessions.rows.map((r) => ({
      ...r,
      cost_usd: r.cost_usd === null ? null : Number(r.cost_usd),
      billable_s: Number(r.billable_s),
    })),
    latency: latency.rows.map((r) => ({ hour: r.hour, e2e: Number(r.e2e) })),
  };
}

export interface GuardDeps {
  db: Db;
  notifier: Notifier;
  now: () => Date;
  /** Where breach and promotion notices go (OPS_ALERT_EMAIL); logged only when unset. */
  alertEmail?: string;
}

const hourKey = (d: Date) => d.toISOString().slice(0, 13);

export async function guardRelease(d: GuardDeps, rel: Release & { started_at: Date | null }) {
  const now = d.now();
  const start = rel.started_at ? new Date(rel.started_at) : now;
  const modes = modesTouched(rel);
  const canary = await loadArm(d.db, start, now, { variant: `canary:${rel.id}` });
  const stable = await loadArm(d.db, start, now, { variant: "stable", modes });
  const safety = await one<{ n: number }>(
    d.db,
    `select count(*)::int as n from eval_findings f join sessions s on s.id = f.session_id
      where s.release_variant = $1 and f.check_name = 'safety' and not f.passed
        and coalesce((f.detail->>'confirmed')::boolean, false)`,
    [`canary:${rel.id}`],
  );
  const hours: string[] = [];
  for (
    let t = Math.floor(start.getTime() / 3_600_000) * 3_600_000;
    t + 3_600_000 <= now.getTime();
    t += 3_600_000
  )
    hours.push(hourKey(new Date(t)));
  const guards = evaluateGuards(canary, stable, safety?.n ?? 0, hours);
  const breaches = guards.filter((g) => g.breach);

  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
  for (const [arm, data] of [
    ["canary", canary],
    ["stable", stable],
  ] as const) {
    await d.db.query(
      `insert into release_metrics (release_id, arm, hour, metrics) values ($1, $2, $3, $4::jsonb)
       on conflict (release_id, arm, hour) do update set metrics = excluded.metrics`,
      [
        rel.id,
        arm,
        hour,
        json({
          sessions: data.sessions.length,
          learners: new Set(data.sessions.map((s) => s.user_id)).size,
          guards: Object.fromEntries(guards.map((g) => [g.name, arm === "canary" ? g.canary : g.stable])),
          ...(arm === "canary" ? { verdicts: guards } : {}),
        }),
      ],
    );
  }

  const days = (now.getTime() - start.getTime()) / 86_400_000;
  if (breaches.length > 0) {
    const reason = breaches
      .map(
        (b) =>
          `${b.name}: canary ${fmt(b.canary)} vs stable ${fmt(b.stable)}${b.lambda ? `, Λ ${fmt(b.lambda)}` : ""}`,
      )
      .join("; ");
    const done = await endRelease(d, rel, "rolled_back", reason, guards);
    return { release: rel.id, action: done ? "rolled_back" : "none", breaches: breaches.map((b) => b.name) };
  }
  if (days >= GUARD.promoteAfterDays && canary.sessions.length >= GUARD.promoteMinSessions) {
    const done = await endRelease(
      d,
      rel,
      "promoted",
      `${Math.floor(days)} clean days, ${canary.sessions.length} canary sessions`,
      guards,
    );
    return { release: rel.id, action: done ? "promoted" : "none" };
  }
  return {
    release: rel.id,
    action: "none",
    canary_sessions: canary.sessions.length,
    days: Math.round(days * 10) / 10,
  };
}

const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? "n/a" : Math.abs(v) >= 100 ? v.toFixed(0) : v.toPrecision(3);

/**
 * Rolls back or promotes. Promotion moves the stable pointer: each touched mode's app_config
 * runtime:<mode> row takes the candidate's values, so new sessions on every arm get them.
 */
async function endRelease(
  d: GuardDeps,
  rel: Release,
  status: "rolled_back" | "promoted",
  reason: string,
  guards: GuardResult[],
): Promise<boolean> {
  const changed = await d.db.tx(async (q) => {
    const before = await one<{ status: string }>(q, "select status from releases where id = $1 for update", [
      rel.id,
    ]);
    if (before?.status !== "canary") return false; // a person acted first
    await q.query("update releases set status = $2, ended_at = $3, updated_at = now() where id = $1", [
      rel.id,
      status,
      d.now(),
    ]);
    if (status === "promoted") {
      for (const mode of modesTouched(rel)) await movePointer(q, mode, rel);
    }
    await audit(q, {
      actor: null,
      role: "system",
      action: `release.${status}`,
      target: `release:${rel.id}`,
      before,
      after: { status, guards },
      reason: `canary_guard: ${reason}`,
    });
    await emit(q, status === "promoted" ? "release.promoted" : "release.rolled_back", rel.id, {
      release_id: rel.id,
      target: rel.target,
      reason,
    });
    return true;
  });
  if (!changed) return false;
  releaseGuardActions.inc({ action: status });
  const subject =
    status === "rolled_back"
      ? `Release rolled back: ${rel.target} ${rel.to_version}`
      : `Release promoted: ${rel.target} ${rel.to_version}`;
  logger.warn({ release: rel.id, target: rel.target, status, reason }, "canary guard acted");
  if (d.alertEmail) {
    await d.notifier
      .email({ to: d.alertEmail, subject, text: `${subject}\n\n${reason}\n\nRelease id: ${rel.id}` })
      .catch((err) => logger.warn({ err: (err as Error).message }, "guard notice not sent"));
  }
  return true;
}

async function movePointer(q: Queryable, mode: Mode, rel: Release) {
  const row = await one<{ value: Partial<RuntimeConfig> }>(q, "select value from app_config where key = $1", [
    `runtime:${mode}`,
  ]);
  const override = row?.value ?? {};
  const current = RuntimeConfigSchema.parse({ ...DEFAULT_RUNTIME[mode], ...override });
  const next = applyRelease(current, rel, mode);
  if (next === current) return;
  const changes: Record<string, unknown> = {};
  for (const k of Object.keys(next) as (keyof RuntimeConfig)[]) {
    if (k === "release_variant") continue;
    if (JSON.stringify(next[k]) !== JSON.stringify(current[k])) changes[k] = next[k];
  }
  await q.query(
    `insert into app_config (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value, version = app_config.version + 1, updated_at = now()`,
    [`runtime:${mode}`, json({ ...override, ...changes })],
  );
}

/** Every release in canary, each guarded on its own so one release's error doesn't stop the others. */
export async function runCanaryGuard(d: GuardDeps) {
  const { rows } = await d.db.query<Release & { started_at: Date | null }>(
    "select id, kind, target, from_version, to_version, status, canary_pct, salt, started_at from releases where status = 'canary'",
  );
  const results: unknown[] = [];
  const errors: unknown[] = [];
  for (const rel of rows) {
    try {
      results.push(await guardRelease(d, rel));
    } catch (err) {
      errors.push(err);
      logger.error({ err, release: rel.id }, "canary guard failed for a release");
    }
  }
  if (errors.length > 0) throw errors[0];
  return { releases: rows.length, results };
}
