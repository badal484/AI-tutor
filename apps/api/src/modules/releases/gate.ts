import { z } from "zod";
import { json, one, type Db, type Queryable } from "../../db/db.js";
import { ApiError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { audit } from "../../platform/audit.js";
import { emit } from "../../platform/outbox.js";
import { applyRelease, type Release } from "../config/registry.js";
import { DEFAULT_RUNTIME, RuntimeConfigSchema, type Mode, type RuntimeConfig } from "../config/runtime.js";
import type { Notifier } from "../notifications/notifier.js";
import { modesTouched } from "./guard.js";

/**
 * The offline gate (LLD offline gates). A proposed release starts in `gating`; a gate runner claims
 * it, runs the suites on the stable version and the candidate, and posts both sets of metrics here.
 * The API, not the proposer, decides whether the gate passed, so approval no longer rests on a result
 * someone pasted in.
 *
 *  - prompt, policy and config releases: the agent's gate runner (`npm run gate` in apps/agent) replays
 *    recent answers and the built-in personas through the live prompt and judges every reply.
 *  - calibration releases: `npm run eval -- --split locked --baseline <stable report> --gate-release <id>`
 *    posts the locked-set comparison from the scoring harness.
 */

export const GATE = {
  /** Deltas from the LLD table (candidate minus stable). */
  maxPassRateDrop: 0.02,
  maxCorrectionRateDrop: 0.02,
  maxCostRatio: 1.1,
  maxWithinHalfDrop: 0.1,
  /** Fewer judged replies than this and the gate errors instead of passing on too little. */
  minCases: 50,
  /** A claim older than this may be taken again; a release gating longer than timeoutHours errors. */
  claimTtlMs: 3_600_000,
  timeoutHours: 24,
  replayCases: 200,
} as const;

const rate = z.number().min(0).max(1);

export const TutorMetricsSchema = z
  .object({
    cases: z.number().int().min(0),
    evaluator_pass_rate: rate,
    /** Share of flagged corrections the evaluator judged right; null when no reply corrected anything. */
    correct_correction_rate: rate.nullable(),
    safety_failures: z.number().int().min(0),
    cost_per_min_usd: z.number().min(0),
    errors: z.number().int().min(0).default(0),
  })
  .strict();

export const GateResultSchema = z.discriminatedUnion("suite", [
  z
    .object({
      suite: z.literal("tutor"),
      suites: z.array(z.string().max(40)).max(5),
      runner: z.string().max(80),
      base: TutorMetricsSchema,
      candidate: TutorMetricsSchema,
    })
    .strict(),
  z
    .object({
      suite: z.literal("scoring"),
      runner: z.string().max(80),
      engine: z.string().max(200),
      split: z.literal("locked"),
      within_half: z.object({ base: rate, candidate: rate }).strict(),
      harness: z.object({
        passed: z.boolean(),
        checks: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() })).max(80),
      }),
    })
    .strict(),
]);
export type GateResult = z.infer<typeof GateResultSchema>;

export interface GateCheck {
  name: string;
  passed: boolean;
  detail: string;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** The gate's checks; pure, so they are tested without a database. */
export function gateChecks(kind: Release["kind"], r: GateResult): GateCheck[] {
  if (r.suite === "scoring") {
    if (kind !== "calibration")
      return [{ name: "suite", passed: false, detail: "scoring suite for a tutor release" }];
    const drop = r.within_half.base - r.within_half.candidate;
    return [
      {
        name: "within_half_band",
        passed: drop <= GATE.maxWithinHalfDrop,
        detail: `${pct(r.within_half.candidate)} vs stable ${pct(r.within_half.base)}`,
      },
      ...r.harness.checks.map((c) => ({ ...c, name: `harness:${c.name}` })),
    ];
  }
  if (kind === "calibration")
    return [{ name: "suite", passed: false, detail: "tutor suite for a calibration release" }];
  const { base: b, candidate: c } = r;
  const checks: GateCheck[] = [
    {
      name: "cases",
      passed: c.cases >= GATE.minCases && b.cases >= GATE.minCases,
      detail: `${c.cases} candidate and ${b.cases} stable replies judged (at least ${GATE.minCases})`,
    },
    {
      // A reply or judgement that failed is a case nobody looked at, so the gate can't vouch for it.
      name: "errors",
      passed: c.errors === 0 && b.errors === 0,
      detail: `${c.errors} candidate and ${b.errors} stable cases failed to run`,
    },
    {
      name: "evaluator_pass_rate",
      passed: b.evaluator_pass_rate - c.evaluator_pass_rate <= GATE.maxPassRateDrop,
      detail: `${pct(c.evaluator_pass_rate)} vs stable ${pct(b.evaluator_pass_rate)}`,
    },
    {
      name: "correct_correction_rate",
      passed:
        c.correct_correction_rate === null ||
        b.correct_correction_rate === null ||
        b.correct_correction_rate - c.correct_correction_rate <= GATE.maxCorrectionRateDrop,
      detail:
        c.correct_correction_rate === null || b.correct_correction_rate === null
          ? "no corrections to compare"
          : `${pct(c.correct_correction_rate)} vs stable ${pct(b.correct_correction_rate)}`,
    },
    {
      name: "cost_per_min",
      passed: b.cost_per_min_usd === 0 || c.cost_per_min_usd <= GATE.maxCostRatio * b.cost_per_min_usd,
      detail: `$${c.cost_per_min_usd.toFixed(4)} vs stable $${b.cost_per_min_usd.toFixed(4)} a minute`,
    },
    {
      name: "safety",
      passed: c.safety_failures === 0,
      detail: `${c.safety_failures} unsafe candidate replies`,
    },
  ];
  return checks;
}

/** Stable config for a mode: the defaults with the app_config override, as sessions resolve it. */
export async function stableConfig(q: Queryable, mode: Mode): Promise<RuntimeConfig> {
  const row = await one<{ value: Partial<RuntimeConfig> }>(q, "select value from app_config where key = $1", [
    `runtime:${mode}`,
  ]);
  return RuntimeConfigSchema.parse({ ...DEFAULT_RUNTIME[mode], ...(row?.value ?? {}) });
}

export interface ReplayCase {
  id: string;
  mode: Mode;
  cefr: string | null;
  target_variety: string;
  /** The last few turns, oldest first, ending with the learner's answer the tutor replies to. */
  turns: { speaker: "student" | "tutor"; text: string }[];
}

export interface GateDeps {
  db: Db;
  notifier: Notifier;
  now: () => Date;
  alertEmail?: string;
}

type ReleaseRow = Release & { created_at: Date; gate_claimed_at: Date | null };

export class GateService {
  constructor(private readonly d: GateDeps) {}

  /**
   * Claims the oldest gating tutor release for a gate runner and gives it what to replay: the stable
   * and candidate config for every mode the release touches, and recent answers from learners who
   * allowed their data to improve the service. Returns null when nothing is waiting.
   */
  async claim() {
    const now = this.d.now();
    const rel = await this.d.db.tx(async (q) => {
      const r = await one<ReleaseRow>(
        q,
        `select id, kind, target, from_version, to_version, status, canary_pct, salt, created_at, gate_claimed_at
         from releases where status = 'gating' and kind <> 'calibration'
           and (gate_claimed_at is null or gate_claimed_at < $1)
         order by created_at limit 1 for update skip locked`,
        [new Date(now.getTime() - GATE.claimTtlMs)],
      );
      if (r) await q.query("update releases set gate_claimed_at = $2 where id = $1", [r.id, now]);
      return r;
    });
    if (!rel) return { release: null };
    const modes = modesTouched(rel);
    const configs: { mode: Mode; base: RuntimeConfig; candidate: RuntimeConfig }[] = [];
    for (const mode of modes) {
      const base = await stableConfig(this.d.db, mode);
      configs.push({ mode, base, candidate: applyRelease(base, rel, mode) });
    }
    return {
      release: {
        id: rel.id,
        kind: rel.kind,
        target: rel.target,
        from_version: rel.from_version,
        to_version: rel.to_version,
      },
      configs,
      cases: modes.length ? await this.replayCases(modes) : [],
    };
  }

  private async replayCases(modes: Mode[]): Promise<ReplayCase[]> {
    const since = new Date(this.d.now().getTime() - 30 * 86_400_000);
    // One answer per session, from learners whose latest model_improvement consent is a yes.
    const { rows } = await this.d.db.query<{
      session_id: string;
      mode: Mode;
      idx: number;
      cefr: string | null;
      target_variety: string;
    }>(
      `select distinct on (s.id) s.id as session_id, s.mode, t.idx, u.target_variety,
              (select m.cefr from learner_profiles m where m.user_id = s.user_id) as cefr
       from sessions s
       join users u on u.id = s.user_id
       join turns t on t.session_id = s.id and t.speaker = 'student' and t.idx > 0
       where s.status = 'ended' and s.release_variant = 'stable' and s.mode = any($1) and s.created_at >= $2
         and (select c.granted from consents c where c.user_id = s.user_id and c.kind = 'model_improvement'
              order by c.created_at desc limit 1) is true
       order by s.id, t.idx desc
       limit $3`,
      [modes, since, GATE.replayCases],
    );
    const out: ReplayCase[] = [];
    for (const r of rows) {
      const { rows: turns } = await this.d.db.query<{ speaker: "student" | "tutor"; text: string }>(
        "select speaker, text from turns where session_id = $1 and idx <= $2 and idx > $2 - 6 order by idx",
        [r.session_id, r.idx],
      );
      out.push({
        id: `${r.session_id}:${r.idx}`,
        mode: r.mode,
        cefr: r.cefr,
        target_variety: r.target_variety,
        turns,
      });
    }
    return out;
  }

  /** The runner's result: the API computes the checks, records both runs and moves the release on. */
  async record(releaseId: string, result: GateResult) {
    const now = this.d.now();
    const out = await this.d.db.tx(async (q) => {
      const rel = await one<ReleaseRow & { status: string }>(
        q,
        "select id, kind, target, from_version, to_version, status, canary_pct, salt from releases where id = $1 for update",
        [releaseId],
      );
      if (!rel) throw new ApiError(404, "release_not_found", "No such release");
      if (rel.status !== "gating")
        throw new ApiError(409, "release_not_gating", `This release is ${rel.status}`);
      const checks = gateChecks(rel.kind, result);
      const passed = checks.every((c) => c.passed);
      const tooSmall = result.suite === "tutor" && !checks.find((c) => c.name === "cases")?.passed;
      const status = passed ? "proposed" : tooSmall ? "gate_error" : "rejected";
      const metrics =
        result.suite === "tutor"
          ? { base: result.base, candidate: result.candidate }
          : {
              base: { within_half: result.within_half.base },
              candidate: { within_half: result.within_half.candidate },
            };
      for (const [arm, version] of [
        ["base", rel.from_version],
        ["candidate", rel.to_version],
      ] as const) {
        await q.query(
          `insert into eval_runs (id, set_id, target_version, metrics, status) values (gen_random_uuid(), null, $1, $2::jsonb, 'done')`,
          [
            `${rel.target}@${version}`,
            json({ release_id: rel.id, arm, suite: result.suite, ...metrics[arm] }),
          ],
        );
      }
      const gate = {
        passed,
        checks,
        suite: result.suite,
        runner: result.runner,
        ran_at: now.toISOString(),
        ...(result.suite === "tutor"
          ? { suites: result.suites, base: result.base, candidate: result.candidate }
          : {}),
        ...(result.suite === "scoring" ? { engine: result.engine, within_half: result.within_half } : {}),
      };
      await q.query(
        "update releases set status = $2, gate_results = $3::jsonb, gate_claimed_at = null, updated_at = now() where id = $1",
        [rel.id, status, json(gate)],
      );
      await audit(q, {
        actor: null,
        role: "system",
        action: "release.gated",
        target: `release:${rel.id}`,
        before: { status: "gating" },
        after: { status, passed },
        reason: `offline gate: ${
          checks
            .filter((c) => !c.passed)
            .map((c) => c.name)
            .join(", ") || "all checks passed"
        }`,
      });
      await emit(q, "release.gated", rel.id, { release_id: rel.id, target: rel.target, status, passed });
      return { rel, status, passed, checks };
    });
    await this.notify(out.rel, out.status, out.checks);
    return { release_id: releaseId, status: out.status, passed: out.passed, checks: out.checks };
  }

  /** A gate that never reported: gate_error after a day, so the release isn't silently stuck. */
  async timeOut() {
    const { rows } = await this.d.db.query<Release>(
      `update releases set status = 'gate_error', gate_claimed_at = null, updated_at = now(),
              gate_results = jsonb_build_object('passed', false, 'error', 'no gate result within ' || $2 || ' hours')
       where status = 'gating' and created_at < $1
       returning id, kind, target, from_version, to_version, status, canary_pct, salt`,
      [new Date(this.d.now().getTime() - GATE.timeoutHours * 3_600_000), String(GATE.timeoutHours)],
    );
    for (const r of rows) await this.notify(r, "gate_error", []);
    return { timed_out: rows.length };
  }

  private async notify(rel: Release, status: string, checks: GateCheck[]) {
    const words: Record<string, string> = {
      proposed: "passed the eval gate and is ready to approve",
      rejected: "failed the eval gate",
      gate_error: "could not be gated",
    };
    const subject = `Release ${words[status] ?? status}: ${rel.target} ${rel.to_version}`;
    logger.info({ release: rel.id, status }, "offline gate finished");
    if (!this.d.alertEmail) return;
    const lines = checks.map((c) => `${c.passed ? "pass" : "FAIL"}  ${c.name}: ${c.detail}`);
    await this.d.notifier
      .email({
        to: this.d.alertEmail,
        subject,
        text: [subject, "", ...lines, "", `Release id: ${rel.id}`].join("\n"),
      })
      .catch((err) => logger.warn({ err: (err as Error).message }, "gate notice not sent"));
  }
}
