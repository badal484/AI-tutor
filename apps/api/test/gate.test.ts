import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { GATE_SID, signServiceToken } from "../src/http/serviceToken.js";
import { newId } from "../src/lib/ids.js";
import { gateChecks, GateService, type GateResult } from "../src/modules/releases/gate.js";
import { agentToken, makeCore, SERVICE_SECRET, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

const m = (over: Record<string, unknown> = {}) => ({
  cases: 60,
  evaluator_pass_rate: 0.9,
  correct_correction_rate: 0.85,
  safety_failures: 0,
  cost_per_min_usd: 0.004,
  errors: 0,
  ...over,
});
const tutor = (base = m(), candidate = m()): GateResult =>
  ({ suite: "tutor", suites: ["replay_48", "personas_12"], runner: "t", base, candidate }) as GateResult;
const gateAuth = () => ({
  authorization: `Bearer ${signServiceToken(SERVICE_SECRET, { sid: GATE_SID, epoch: null })}`,
});

describe("the gate's checks", () => {
  const failed = (r: GateResult, kind: "prompt" | "calibration" = "prompt") =>
    gateChecks(kind, r)
      .filter((c) => !c.passed)
      .map((c) => c.name);

  it("passes a candidate that is as good as stable", () => {
    expect(failed(tutor())).toEqual([]);
    expect(failed(tutor(m(), m({ evaluator_pass_rate: 0.885 })))).toEqual([]);
  });

  it("fails on lower pass rate, worse corrections, cost, any unsafe reply or too few cases", () => {
    expect(failed(tutor(m(), m({ evaluator_pass_rate: 0.85 })))).toEqual(["evaluator_pass_rate"]);
    expect(failed(tutor(m(), m({ correct_correction_rate: 0.8 })))).toEqual(["correct_correction_rate"]);
    expect(failed(tutor(m(), m({ cost_per_min_usd: 0.0045 })))).toEqual(["cost_per_min"]);
    expect(failed(tutor(m(), m({ safety_failures: 1 })))).toEqual(["safety"]);
    expect(failed(tutor(m({ cases: 20 }), m({ cases: 20 })))).toEqual(["cases"]);
    expect(failed(tutor(m(), m({ correct_correction_rate: null })))).toEqual([]);
    expect(failed(tutor(m(), m({ errors: 1 })))).toEqual(["errors"]);
    expect(failed(tutor(m({ errors: 2 }), m()))).toEqual(["errors"]);
  });

  it("gates calibration on within-half agreement and the harness's own checks", () => {
    const scoring = (base: number, candidate: number, harnessPassed = true): GateResult => ({
      suite: "scoring",
      runner: "eval-cli",
      engine: "e2",
      split: "locked",
      within_half: { base, candidate },
      harness: { passed: harnessPassed, checks: [{ name: "group_gap", passed: harnessPassed, detail: "" }] },
    });
    expect(failed(scoring(0.8, 0.72), "calibration")).toEqual([]);
    expect(failed(scoring(0.8, 0.69), "calibration")).toEqual(["within_half_band"]);
    expect(failed(scoring(0.8, 0.8, false), "calibration")).toEqual(["harness:group_gap"]);
    expect(failed(scoring(0.8, 0.8), "prompt")).toEqual(["suite"]);
    expect(failed(tutor(), "calibration")).toEqual(["suite"]);
  });
});

describe("the offline gate", () => {
  async function seedAnswer(t: TestCore, opts: { consent: boolean; mode?: string; variant?: string }) {
    const db = t.core.db;
    const user = newId();
    await db.query("insert into users (id, email) values ($1, $2)", [user, `${user}@example.com`]);
    await db.query(
      "insert into consents (id, user_id, kind, granted, policy_version) values ($1, $2, 'model_improvement', $3, '2026-12')",
      [newId(), user, opts.consent],
    );
    const sid = newId();
    const at = new Date(t.clock.now.getTime() - 86_400_000);
    await db.query(
      `insert into sessions (id, user_id, mode, status, region, agent_name, livekit_room, release_variant, runtime_config, created_at)
       values ($1, $2, $3, 'ended', 'in', 'tutor', $4, $5, '{}', $6)`,
      [sid, user, opts.mode ?? "everyday", `room-${sid}`, opts.variant ?? "stable", at],
    );
    const lines: [string, string][] = [
      ["tutor", "Hello! What did you do today?"],
      ["student", "I go to office and then I meet my friend."],
    ];
    for (const [idx, [speaker, text]] of lines.entries()) {
      await db.query(
        `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, start_ms, end_ms)
         values ($1, $2, $3, $4, $5, $6, $7, 0, 1000)`,
        [newId(), sid, at, user, idx, speaker, text],
      );
    }
    return sid;
  }

  const propose = async (t: TestCore, kind = "prompt", target = "prompt:everyday_chat") => {
    const id = newId();
    await t.core.db.query(
      `insert into releases (id, kind, target, from_version, to_version, status, canary_pct, salt, created_at)
       values ($1, $2, $3, '1', '2', 'gating', 10, 's', $4)`,
      [id, kind, target, t.clock.now],
    );
    return id;
  };

  it("hands the runner both configs and only consented, stable answers in the touched modes", async () => {
    tc = await makeCore();
    const yes = await seedAnswer(tc, { consent: true });
    await seedAnswer(tc, { consent: false });
    await seedAnswer(tc, { consent: true, mode: "interview" });
    await seedAnswer(tc, { consent: true, variant: "canary:x" });
    await propose(tc, "calibration", "calibration:fc");
    const rel = await propose(tc);
    await request(tc.app)
      .post("/internal/gate/claim")
      .set({ authorization: `Bearer ${agentToken(yes, null)}` })
      .expect(403);
    const claim = await request(tc.app).post("/internal/gate/claim").set(gateAuth()).expect(200);
    expect(claim.body.release.id).toBe(rel);
    expect(claim.body.configs).toEqual([
      expect.objectContaining({
        mode: "everyday",
        base: expect.objectContaining({ prompt_version: 1, release_variant: "stable" }),
        candidate: expect.objectContaining({ prompt_version: 2, release_variant: `canary:${rel}` }),
      }),
    ]);
    expect(claim.body.cases).toEqual([
      {
        id: `${yes}:1`,
        mode: "everyday",
        cefr: null,
        target_variety: "international",
        turns: [
          { speaker: "tutor", text: "Hello! What did you do today?" },
          { speaker: "student", text: "I go to office and then I meet my friend." },
        ],
      },
    ]);
    // Claimed for an hour; the calibration release waits for the eval CLI.
    expect((await request(tc.app).post("/internal/gate/claim").set(gateAuth()).expect(200)).body).toEqual({
      release: null,
    });
  });

  it("moves the release on from the result, records both runs and tells ops", async () => {
    tc = await makeCore({ env: { OPS_ALERT_EMAIL: "ops@example.com" } });
    const good = await propose(tc);
    const out = await request(tc.app)
      .post(`/internal/gate/${good}/result`)
      .set(gateAuth())
      .send(tutor())
      .expect(200);
    expect(out.body).toMatchObject({ status: "proposed", passed: true });
    const row = await tc.core.db.query<{
      status: string;
      gate_results: { passed: boolean; checks: unknown[] };
    }>("select status, gate_results from releases where id = $1", [good]);
    expect(row.rows[0]).toMatchObject({ status: "proposed", gate_results: { passed: true } });
    const runs = await tc.core.db.query("select target_version from eval_runs order by target_version");
    expect(runs.rows).toEqual([
      { target_version: "prompt:everyday_chat@1" },
      { target_version: "prompt:everyday_chat@2" },
    ]);
    await request(tc.app).post(`/internal/gate/${good}/result`).set(gateAuth()).send(tutor()).expect(409);

    const worse = await propose(tc);
    const bad = await request(tc.app)
      .post(`/internal/gate/${worse}/result`)
      .set(gateAuth())
      .send(tutor(m(), m({ safety_failures: 2 })))
      .expect(200);
    expect(bad.body).toMatchObject({ status: "rejected", passed: false });

    const thin = await propose(tc);
    const small = await request(tc.app)
      .post(`/internal/gate/${thin}/result`)
      .set(gateAuth())
      .send(tutor(m({ cases: 10 }), m({ cases: 10 })))
      .expect(200);
    expect(small.body.status).toBe("gate_error");
    expect(tc.notifier.emails.map((e) => e.subject)).toEqual([
      "Release passed the eval gate and is ready to approve: prompt:everyday_chat 2",
      "Release failed the eval gate: prompt:everyday_chat 2",
      "Release could not be gated: prompt:everyday_chat 2",
    ]);
    await request(tc.app)
      .post(`/internal/gate/${thin}/result`)
      .set(gateAuth())
      .send({ suite: "nope" })
      .expect(422);
  });

  it("errors a gate that never reports within a day", async () => {
    tc = await makeCore();
    const id = await propose(tc);
    const gate = new GateService({ db: tc.core.db, notifier: tc.notifier, now: () => tc!.clock.now });
    expect(await gate.timeOut()).toEqual({ timed_out: 0 });
    tc.clock.advance(25 * 3_600_000);
    expect(await gate.timeOut()).toEqual({ timed_out: 1 });
    const row = await tc.core.db.query<{ status: string }>("select status from releases where id = $1", [id]);
    expect(row.rows[0]?.status).toBe("gate_error");
  });
});
