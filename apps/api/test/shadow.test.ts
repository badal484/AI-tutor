import { join } from "node:path";
import { readFile } from "node:fs/promises";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { json, one } from "../src/db/db.js";
import { newId } from "../src/lib/ids.js";
import { writeJsonAtomic } from "../src/lib/fsutil.js";
import { CalibrationRegistry, calibrationIds } from "../src/modules/assessment/calibration/model.js";
import { runShadowGuard, shadowStats, shadowVerdict, SHADOW } from "../src/modules/releases/shadow.js";
import { sampleForAudit } from "../src/workflows/assessment.js";
import { buildWorkflows } from "../src/workflows/index.js";
import { shiftModel, toneWav } from "./helpers.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const calDir = (t: TestCore) => t.c.env.CALIBRATION_DIR;

async function writeModels(t: TestCore, ...models: ReturnType<typeof shiftModel>[]) {
  for (const m of models) await writeJsonAtomic(join(calDir(t), "models", `${m.id}.json`), m);
}

async function shadowRelease(t: TestCore, toVersion: string, startedAt = t.clock.now) {
  const id = newId();
  await t.core.db.query(
    `insert into releases (id, kind, target, from_version, to_version, rationale, status, canary_pct, salt, started_at, gate_results)
     values ($1, 'calibration', 'scoring', 'provisional', $2, 'refit', 'shadow', 0, 'salt', $3, '{"passed":true}')`,
    [id, toVersion, startedAt],
  );
  return id;
}

/** One lesson with one scored answer, scored with whatever release is in shadow. */
async function lessonWithOneAnswer(t: TestCore) {
  const l = await adultLearner(t);
  const s = await request(t.app).post("/v1/sessions").set(l.auth).send({ mode: "ielts_coach" }).expect(201);
  const sid = s.body.session.id as string;
  const boot = await request(t.app)
    .get(`/internal/sessions/${sid}/bootstrap`)
    .set(bearer(agentToken(sid, null)))
    .expect(200);
  const auth = bearer(agentToken(sid, boot.body.epoch as number));
  t.clock.advance(40_000);
  const up = await request(t.app)
    .post(`/internal/sessions/${sid}/turns/0/audio`)
    .set(auth)
    .set("content-type", "audio/wav")
    .send(toneWav(30))
    .expect(201);
  const turn = await request(t.app)
    .post(`/internal/sessions/${sid}/turns`)
    .set(auth)
    .send({
      idx: 0,
      speaker: "student",
      text: "My favourite teacher influenced me a lot because she always encouraged us to read",
      audio_key: up.body.audio_key,
      start_ms: 0,
      end_ms: 30_000,
      question_text: "Describe a person who has influenced you.",
      part: 2,
      scoreable: true,
    })
    .expect(201);
  await request(t.app)
    .post(`/internal/sessions/${sid}/end`)
    .set(auth)
    .send({ reason: "completed", billable_s: 40 })
    .expect(200);
  await t.settle();
  return { l, sid, turnId: turn.body.turn_id as string };
}

describe("calibration release versions", () => {
  it("lists one model id per criterion", () => {
    expect(calibrationIds("cal_fc_ab12,cal_pron_cd34")).toEqual(["cal_fc_ab12", "cal_pron_cd34"]);
    expect(calibrationIds("cal_fc_ab12,cal_fc_cd34")).toBeNull();
    expect(calibrationIds("v2")).toBeNull();
    expect(calibrationIds("cal_fc_AB12")).toBeNull();
  });
});

describe("the shadow verdict", () => {
  const pairs = (n: number, shift: number) =>
    Array.from({ length: n }, (_, i) => ({
      turn: `t${i}`,
      stable: { fc: 6, lr: 6, gra: 6, pron: 6 },
      shadow: { fc: 6 + shift, lr: 6, gra: 6, pron: 6 },
    }));
  const graded = (n: number, fc: number) =>
    new Map(Array.from({ length: n }, (_, i) => [`t${i}`, { fc, lr: 6, gra: 6, pron: 6 }]));

  it("waits 7 days, then needs enough answers and grades", () => {
    const s = shadowStats(pairs(150, 0), graded(40, 6));
    expect(shadowVerdict(6.9, s).action).toBe("wait");
    expect(shadowVerdict(7.1, shadowStats(pairs(150, 0), graded(10, 6))).action).toBe("short");
    expect(shadowVerdict(7.1, shadowStats(pairs(50, 0), graded(40, 6))).action).toBe("short");
  });

  it("rolls back a quarter-band shift or worse agreement, and promotes otherwise", () => {
    const moved = shadowVerdict(8, shadowStats(pairs(150, 0.5), graded(40, 6.5)));
    expect(moved).toMatchObject({ action: "rolled_back" });
    expect(moved.reason).toContain("fc moved up 0.50");
    // Graders gave 6.6: stable at 6 is more than half a band off on fc, a shadow at 6.2 is within.
    const closer = shadowStats(pairs(150, 0.2), graded(40, 6.6));
    expect(closer.withinHalf.shadow).toBeGreaterThan(closer.withinHalf.stable!);
    expect(shadowVerdict(8, closer).action).toBe("promoted");
    // Graders gave 5.6: now stable is within half a band on fc and the shadow is not.
    const worse = shadowStats(pairs(150, 0.2), graded(40, 5.6));
    expect(worse.withinHalf.shadow).toBeLessThan(worse.withinHalf.stable!);
    expect(shadowVerdict(8, worse).action).toBe("rolled_back");
  });
});

describe("shadow scoring", () => {
  it("scores each answer with the candidate too, without new provider calls, and shows only stable", async () => {
    tc = await makeCore();
    await writeModels(tc, shiftModel("fc", 1, "cal_fc_up1"));
    const relId = await shadowRelease(tc, "cal_fc_up1");
    const { l, sid, turnId } = await lessonWithOneAnswer(tc);

    const { rows } = await tc.core.db.query<{
      status: string;
      engine_version: string;
      score: { shadow_release?: string; criteria: { fc: { band: number } } };
    }>("select status, engine_version, score from assessments where turn_id = $1 order by status", [turnId]);
    expect(rows.map((r) => r.status)).toEqual(["done", "superseded"]);
    const [stable, shadow] = rows;
    expect(shadow!.engine_version).toContain("fc=cal_fc_up1");
    expect(stable!.engine_version).toContain("fc=provisional");
    expect(shadow!.score.shadow_release).toBe(relId);
    expect(shadow!.score.criteria.fc.band).toBe(7.5);
    expect(stable!.score.criteria.fc.band).toBe(6.5);
    // The transcript, pronunciation and rubric were reused: each provider ran once.
    expect(tc.deps.stt.calls).toBe(1);
    expect(tc.deps.pron.calls).toBe(1);
    expect(tc.deps.rubricLlm.calls).toBe(1);

    const rep = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(rep.body.report.criteria.fc.band).toBe(6.5);
  });

  it("scores nothing extra when no release is in shadow or its models are missing", async () => {
    tc = await makeCore();
    await shadowRelease(tc, "cal_lr_gone");
    const { turnId } = await lessonWithOneAnswer(tc);
    const n = await one<{ n: number }>(
      tc.core.db,
      "select count(*)::int as n from assessments where turn_id = $1",
      [turnId],
    );
    expect(n!.n).toBe(1);
  });

  it("sends a sample of kept answers with model-improvement consent to the grading page", async () => {
    tc = await makeCore();
    const l = await adultLearner(tc);
    const turn = {
      id: newId(),
      user_id: l.id,
      audio_key: "audio/a.wav",
      audio_file_id: null,
      question_text: "Q",
      part: 1,
    };
    expect(await sampleForAudit(tc.core, turn, "r1", 1)).toBe(false); // no consent yet
    await request(tc.app)
      .post("/v1/me/consents")
      .set(l.auth)
      .send({ kind: "model_improvement", granted: true, policy_version: "2026-12" })
      .expect(201);
    expect(await sampleForAudit(tc.core, { ...turn, audio_key: "tmp/a.wav" }, "r1", 1)).toBe(false);
    expect(await sampleForAudit(tc.core, turn, "r1", 0)).toBe(false);
    expect(await sampleForAudit(tc.core, turn, "r1", 1)).toBe(true);
    await sampleForAudit(tc.core, turn, "r1", 1);
    const items = await tc.core.db.query("select source from eval_items where turn_id = $1", [turn.id]);
    expect(items.rows).toEqual([{ source: "audit" }]);
    // Withdrawing the consent takes the sample (and any grades on it) away from graders and the guard.
    await request(tc.app)
      .post("/v1/me/consents")
      .set(l.auth)
      .send({ kind: "model_improvement", granted: false, policy_version: "2026-12" })
      .expect(201);
    await tc.settle();
    const left = await tc.core.db.query("select 1 from eval_items where user_id = $1", [l.id]);
    expect(left.rows).toHaveLength(0);
  });
});

describe("the shadow guard", () => {
  /** n answers scored by both versions, the first `graded` of them graded by a person. */
  async function seed(
    t: TestCore,
    relId: string,
    n: number,
    o: { stable: number; shadow: number; human: number; graded: number },
  ) {
    const user = newId();
    const session = newId();
    const grader = newId();
    for (let i = 0; i < n; i++) {
      const turn = newId();
      const score = (fc: number, extra = {}) =>
        json({
          criteria: { fc: { band: fc }, lr: { band: 6 }, gra: { band: 6 }, pron: { band: 6 } },
          ...extra,
        });
      await t.core.db.query(
        `insert into assessments (id, turn_id, session_id, user_id, engine_version, status, score)
         values ($1, $2, $3, $4, 'stable', 'done', $5::jsonb), ($6, $2, $3, $4, 'cand', 'superseded', $7::jsonb)`,
        [newId(), turn, session, user, score(o.stable), newId(), score(o.shadow, { shadow_release: relId })],
      );
      if (i < o.graded) {
        const item = newId();
        await t.core.db.query(
          "insert into eval_items (id, kind, source, turn_id, payload) values ($1, 'answer', 'audit', $2, '{}')",
          [item, turn],
        );
        await t.core.db.query(
          "insert into human_labels (id, item_id, grader_id, bands) values ($1, $2, $3, $4::jsonb)",
          [newId(), item, grader, json({ fc: o.human, lr: 6, gra: 6, p: 6 })],
        );
      }
    }
  }

  const guardDeps = (t: TestCore) => ({
    db: t.core.db,
    notifier: t.notifier,
    now: () => t.clock.now,
    calibrations: new CalibrationRegistry(calDir(t)),
    alertEmail: "ops@example.com",
  });

  it("is scheduled every hour", async () => {
    tc = await makeCore();
    const defs = buildWorkflows({ db: tc.core.db } as never);
    expect(defs.find((w) => w.name === "shadow_guard")?.crons).toEqual(["15 * * * *"]);
  });

  it("after 7 days promotes a release that agrees with the graders, and points live.json at it", async () => {
    tc = await makeCore();
    await writeJsonAtomic(join(calDir(tc), "live.json"), { lr: "cal_lr_old" });
    await writeModels(tc, shiftModel("fc", 0.5, "cal_fc_new1"));
    const relId = await shadowRelease(tc, "cal_fc_new1");
    await seed(tc, relId, SHADOW.minAnswers + 20, { stable: 6, shadow: 6.2, human: 6.5, graded: 35 });

    tc.clock.advance(3 * 86_400_000);
    const early = await runShadowGuard(guardDeps(tc));
    expect(early.results[0]).toMatchObject({ action: "wait" });
    const metric = await one<{ metrics: Record<string, unknown> }>(
      tc.core.db,
      "select metrics from release_metrics where release_id = $1 and arm = 'shadow'",
      [relId],
    );
    expect(metric!.metrics).toMatchObject({ answers: 120, audits: 35, mean_shift: { fc: 0.2 } });

    tc.clock.advance(4.5 * 86_400_000);
    const done = await runShadowGuard(guardDeps(tc));
    expect(done.results[0]).toMatchObject({ action: "promoted" });
    const rel = await one<{ status: string }>(tc.core.db, "select status from releases where id = $1", [
      relId,
    ]);
    expect(rel!.status).toBe("promoted");
    expect(JSON.parse(await readFile(join(calDir(tc), "live.json"), "utf8"))).toEqual({
      lr: "cal_lr_old",
      fc: "cal_fc_new1",
    });
    const logged = await one<{ reason: string }>(
      tc.core.db,
      "select reason from audit_log where target = $1 and action = 'release.promoted'",
      [`release:${relId}`],
    );
    expect(logged!.reason).toContain("shadow_guard");
    expect(tc.notifier.emails.some((m) => m.subject.startsWith("Scoring release promoted"))).toBe(true);
    // A second run finds nothing in shadow.
    expect((await runShadowGuard(guardDeps(tc))).releases).toBe(0);
  });

  it("rolls back a release that moves scores a quarter band or more", async () => {
    tc = await makeCore();
    await writeModels(tc, shiftModel("fc", 1, "cal_fc_big1"));
    const relId = await shadowRelease(tc, "cal_fc_big1");
    await seed(tc, relId, SHADOW.minAnswers, { stable: 6, shadow: 6.5, human: 6.5, graded: 30 });
    tc.clock.advance(8 * 86_400_000);
    const r = await runShadowGuard(guardDeps(tc));
    expect(r.results[0]).toMatchObject({ action: "rolled_back" });
    const rel = await one<{ status: string }>(tc.core.db, "select status from releases where id = $1", [
      relId,
    ]);
    expect(rel!.status).toBe("rolled_back");
    await expect(readFile(join(calDir(tc), "live.json"), "utf8")).rejects.toThrow();
  });

  it("stays in shadow without enough grades and tells the founder once", async () => {
    tc = await makeCore();
    await writeModels(tc, shiftModel("fc", 0, "cal_fc_same1"));
    const relId = await shadowRelease(tc, "cal_fc_same1");
    await seed(tc, relId, SHADOW.minAnswers, { stable: 6, shadow: 6, human: 6, graded: 5 });
    tc.clock.advance(8 * 86_400_000);
    await runShadowGuard(guardDeps(tc));
    tc.clock.advance(3_600_000);
    const again = await runShadowGuard(guardDeps(tc));
    expect(again.results[0]).toMatchObject({ action: "short" });
    const rel = await one<{ status: string }>(tc.core.db, "select status from releases where id = $1", [
      relId,
    ]);
    expect(rel!.status).toBe("shadow");
    expect(
      tc.notifier.emails.filter((m) => m.subject.startsWith("Scoring release still in shadow")),
    ).toHaveLength(1);
  });
});
