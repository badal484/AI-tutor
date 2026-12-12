import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { json, one } from "../src/db/db.js";
import { newId } from "../src/lib/ids.js";
import { fakeStripe, STRIPE_ENV } from "./billing-helpers.js";
import { GATE_SID, signServiceToken } from "../src/http/serviceToken.js";
import { adultLearner, makeCore, SERVICE_SECRET, userToken, type TestCore } from "./core-helpers.js";

let tc: TestCore | null = null;
afterEach(async () => {
  await tc?.cleanup();
  tc = null;
});

type Role = "student" | "support" | "grader" | "admin";
const nowS = () => Math.floor(tc!.clock.now.getTime() / 1000);

/** A staff member with a users row and a role; aal2 with a fresh second factor unless told otherwise. */
async function staff(role: Role, opts: { aal?: string; mfaAgoS?: number } = {}) {
  const id = newId();
  const email = `${role}-${id}@example.com`;
  const first = await userToken(id, { email });
  await request(tc!.app)
    .get("/v1/me")
    .set({ authorization: `Bearer ${first}` })
    .expect(200);
  await tc!.core.db.query("update users set role = $2 where id = $1", [id, role]);
  const token = await userToken(id, {
    email,
    aal: opts.aal ?? "aal2",
    mfaAt: nowS() - (opts.mfaAgoS ?? 60),
  });
  return { id, email, auth: { authorization: `Bearer ${token}` } };
}

async function auditActions(target: string) {
  const { rows } = await tc!.core.db.query<{ action: string; actor_role: string }>(
    "select action, actor_role from audit_log where target = $1 order by created_at",
    [target],
  );
  return rows;
}

describe("admin access", () => {
  it("needs a staff role and two-factor sign-in, then narrows each route by role", async () => {
    tc = await makeCore();
    await request(tc.app).get("/admin/me").expect(401);

    const learner = await adultLearner(tc);
    const student = await request(tc.app).get("/admin/me").set(learner.auth).expect(403);
    expect(student.body.error.code).toBe("forbidden");

    const weak = await staff("support", { aal: "aal1" });
    const mfa = await request(tc.app).get("/admin/me").set(weak.auth).expect(403);
    expect(mfa.body.error.code).toBe("mfa_required");

    const support = await staff("support");
    const me = await request(tc.app).get("/admin/me").set(support.auth).expect(200);
    expect(me.body).toMatchObject({ id: support.id, role: "support", aal: "aal2" });
    expect(me.headers["cache-control"]).toBe("no-store");

    await request(tc.app).get("/admin/costs").set(support.auth).expect(403);
    await request(tc.app).get("/admin/config").set(support.auth).expect(403);
    await request(tc.app).get("/admin/grading/next").set(support.auth).expect(403);

    const grader = await staff("grader");
    await request(tc.app).get("/admin/users?q=ex").set(grader.auth).expect(403);
    await request(tc.app).get("/admin/grading/next").set(grader.auth).expect(200);

    const admin = await staff("admin");
    await request(tc.app).get("/admin/users?q=ex").set(admin.auth).expect(200);
    await request(tc.app).get("/admin/grading/next").set(admin.auth).expect(200);
    await request(tc.app).get("/admin/costs").set(admin.auth).expect(200);
  });
});

describe("admin users and minutes", () => {
  it("finds users, shows one, and grants minutes once per idempotency key, with an audit row", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const support = await staff("support");

    const short = await request(tc.app).get("/admin/users?q=a").set(support.auth).expect(200);
    expect(short.body.users).toEqual([]);
    const byEmail = await request(tc.app)
      .get(`/admin/users?q=${learner.id}@EXAMPLE`)
      .set(support.auth)
      .expect(200);
    expect(byEmail.body.users.map((u: { id: string }) => u.id)).toEqual([learner.id]);
    const byId = await request(tc.app).get(`/admin/users?q=${learner.id}`).set(support.auth).expect(200);
    expect(byId.body.users).toHaveLength(1);

    await request(tc.app).get("/admin/users/not-a-uuid").set(support.auth).expect(404);
    await request(tc.app).get(`/admin/users/${newId()}`).set(support.auth).expect(404);
    const detail = await request(tc.app).get(`/admin/users/${learner.id}`).set(support.auth).expect(200);
    expect(detail.body.user.id).toBe(learner.id);
    expect(detail.body.plan.code).toBe("free");
    const before = detail.body.minutes.remaining_seconds as number;

    const grant = () =>
      request(tc!.app)
        .post(`/admin/users/${learner.id}/grant-minutes`)
        .set(support.auth)
        .set("idempotency-key", "grant-1")
        .send({ minutes: 10, reason: "Lost a lesson to an outage" });
    const first = await grant().expect(201);
    expect(first.body).toEqual({ granted_seconds: 600, remaining_seconds: before + 600 });
    const replay = await grant().expect(201);
    expect(replay.body).toEqual(first.body);

    const after = await request(tc.app).get(`/admin/users/${learner.id}`).set(support.auth).expect(200);
    expect(after.body.minutes.remaining_seconds).toBe(before + 600);
    expect(after.body.grants).toHaveLength(1);
    expect(await auditActions(`user:${learner.id}`)).toEqual([
      { action: "minutes.granted", actor_role: "support" },
    ]);

    const bad = await request(tc.app)
      .post(`/admin/users/${learner.id}/grant-minutes`)
      .set(support.auth)
      .send({ minutes: 5000, reason: "x" })
      .expect(422);
    expect(bad.body.error.code).toBe("invalid_request");
  });
});

describe("admin refunds", () => {
  it("lets support refund up to the limit and needs an admin above it", async () => {
    const stripe = fakeStripe();
    tc = await makeCore({ env: STRIPE_ENV, billing: { fetch: stripe.fetchFn } });
    const learner = await adultLearner(tc);
    const paymentId = newId();
    await tc.core.db.query(
      `insert into payments (id, user_id, provider, provider_payment_id, amount_minor, currency, status, raw)
       values ($1, $2, 'stripe', 'in_admin_1', 300000, 'INR', 'succeeded', $3::jsonb)`,
      [paymentId, learner.id, json({ payment_intent: "pi_admin_1" })],
    );
    const support = await staff("support");
    const admin = await staff("admin");
    const refund = (who: { auth: Record<string, string> }, body: Record<string, unknown>) =>
      request(tc!.app)
        .post("/admin/refunds")
        .set(who.auth)
        .send({ payment_id: paymentId, reason_code: "service_issue", ...body });

    const small = await refund(support, { amount_minor: 50_000, note: "Two lessons dropped" }).expect(201);
    expect(small.body).toMatchObject({ status: "succeeded", amount_minor: 50_000, currency: "INR" });
    const call = stripe.calls.find((c) => c.url.pathname === "/v1/refunds")!;
    expect(call.body!.get("payment_intent")).toBe("pi_admin_1");
    expect(call.body!.get("amount")).toBe("50000");

    const tooMuch = await refund(support, {}).expect(403);
    expect(tooMuch.body.error).toMatchObject({ code: "refund_needs_admin", limit_minor: 100_000 });

    const over = await refund(admin, { amount_minor: 300_000 }).expect(422);
    expect(over.body.error.code).toBe("refund_too_large");
    const rest = await refund(admin, {}).expect(201);
    expect(rest.body.amount_minor).toBe(250_000);

    const detail = await request(tc.app).get(`/admin/users/${learner.id}`).set(admin.auth).expect(200);
    expect(detail.body.payments[0]).toMatchObject({ id: paymentId, refunded_minor: 300_000 });
    expect(await auditActions(`payment:${paymentId}`)).toEqual([
      { action: "refund.requested", actor_role: "support" },
      { action: "refund.requested", actor_role: "admin" },
    ]);

    await request(tc.app)
      .post("/admin/refunds")
      .set(admin.auth)
      .send({ payment_id: newId(), reason_code: "other" })
      .expect(404);
  });
});

describe("admin config", () => {
  it("validates keys, versions each change and refuses a stale write", async () => {
    tc = await makeCore();
    const admin = await staff("admin");
    const put = (key: string, body: Record<string, unknown>) =>
      request(tc!.app)
        .put(`/admin/config/${encodeURIComponent(key)}`)
        .set(admin.auth)
        .send(body);

    const badKey = await put("Not A Key", { value: 1, reason: "testing" }).expect(422);
    expect(badKey.body.error.code).toBe("invalid_key");

    const v1 = await put("runtime:ielts_coach", { value: { turn_s: 45 }, reason: "Shorter turns" }).expect(
      200,
    );
    expect(v1.body).toMatchObject({ key: "runtime:ielts_coach", version: 1, value: { turn_s: 45 } });
    const stale = await put("runtime:ielts_coach", {
      value: { turn_s: 50 },
      reason: "Try 50",
      expected_version: 0,
    }).expect(409);
    expect(stale.body.error).toMatchObject({ code: "version_conflict", version: 1 });
    const v2 = await put("runtime:ielts_coach", {
      value: { turn_s: 50 },
      reason: "Try 50",
      expected_version: 1,
    }).expect(200);
    expect(v2.body.version).toBe(2);

    const got = await request(tc.app).get("/admin/config/runtime:ielts_coach").set(admin.auth).expect(200);
    expect(got.body).toMatchObject({ value: { turn_s: 50 }, version: 2, updated_by: admin.id });
    const list = await request(tc.app).get("/admin/config").set(admin.auth).expect(200);
    expect(list.body.keys.map((k: { key: string }) => k.key)).toContain("runtime:ielts_coach");
    await request(tc.app).get("/admin/config/runtime:missing").set(admin.auth).expect(404);

    expect(await auditActions("config:runtime:ielts_coach")).toEqual([
      { action: "config.updated", actor_role: "admin" },
      { action: "config.updated", actor_role: "admin" },
    ]);
  });
});

/** The agent's gate runner posting a passing tutor gate for a release. */
async function passGate(t: TestCore, id: string) {
  const m = {
    cases: 60,
    evaluator_pass_rate: 0.95,
    correct_correction_rate: 0.9,
    safety_failures: 0,
    cost_per_min_usd: 0.004,
    errors: 0,
  };
  return request(t.app)
    .post(`/internal/gate/${id}/result`)
    .set({ authorization: `Bearer ${signServiceToken(SERVICE_SECRET, { sid: GATE_SID, epoch: null })}` })
    .send({ suite: "tutor", suites: ["replay_48", "personas_12"], runner: "test", base: m, candidate: m })
    .expect(200);
}

describe("admin releases", () => {
  it("needs a passed gate and a recent second factor, and allows one live release per target", async () => {
    tc = await makeCore();
    const admin = await staff("admin");
    const stale = await staff("admin", { mfaAgoS: 20 * 60 });
    const propose = (body: Record<string, unknown>) =>
      request(tc!.app)
        .post("/admin/releases")
        .set(admin.auth)
        .send({
          kind: "prompt",
          target: "prompt:ielts_coach",
          from_version: "3",
          to_version: "4",
          rationale: "Clearer follow-up questions",
          ...body,
        })
        .expect(201);

    const ungated = await propose({});
    const passed = await propose({});
    const second = await propose({ to_version: "5" });
    expect(passed.body).toMatchObject({ status: "gating", canary_pct: 10, gate_results: null });
    // A proposer can no longer attach their own gate result.
    await request(tc.app)
      .post("/admin/releases")
      .set(admin.auth)
      .send({
        kind: "prompt",
        target: "prompt:ielts_coach",
        from_version: "3",
        to_version: "6",
        rationale: "Self-attested",
        gate_results: { passed: true },
      })
      .expect(422);
    expect((await passGate(tc, passed.body.id)).body).toMatchObject({ status: "proposed", passed: true });
    await passGate(tc, second.body.id);

    const old = await request(tc.app)
      .post(`/admin/releases/${passed.body.id}/approve`)
      .set(stale.auth)
      .expect(403);
    expect(old.body.error.code).toBe("mfa_stale");

    const gate = await request(tc.app)
      .post(`/admin/releases/${ungated.body.id}/approve`)
      .set(admin.auth)
      .expect(409);
    expect(gate.body.error.code).toBe("release_not_proposed");

    const live = await request(tc.app)
      .post(`/admin/releases/${passed.body.id}/approve`)
      .set(admin.auth)
      .expect(200);
    expect(live.body).toMatchObject({ status: "canary", approved_by: admin.id });
    const clash = await request(tc.app)
      .post(`/admin/releases/${second.body.id}/approve`)
      .set(admin.auth)
      .expect(409);
    expect(clash.body.error.code).toBe("release_already_live");

    const notLive = await request(tc.app)
      .post(`/admin/releases/${second.body.id}/rollback`)
      .set(admin.auth)
      .send({})
      .expect(409);
    expect(notLive.body.error.code).toBe("release_not_live");
    const back = await request(tc.app)
      .post(`/admin/releases/${passed.body.id}/rollback`)
      .set(admin.auth)
      .send({ reason: "Latency went up" })
      .expect(200);
    expect(back.body.status).toBe("rolled_back");
    await request(tc.app).post(`/admin/releases/${second.body.id}/approve`).set(admin.auth).expect(200);
    await request(tc.app).post(`/admin/releases/${newId()}/approve`).set(admin.auth).expect(404);

    const list = await request(tc.app).get("/admin/releases").set(admin.auth).expect(200);
    expect(list.body.releases).toHaveLength(3);
    const events = await tc.core.db.query<{ event: string }>(
      "select event from outbox where event in ('release.approved', 'release.rolled_back') order by created_at",
    );
    expect(events.rows.map((r) => r.event)).toEqual([
      "release.approved",
      "release.rolled_back",
      "release.approved",
    ]);
    expect((await auditActions(`release:${passed.body.id}`)).map((a) => a.action)).toEqual([
      "release.proposed",
      "release.gated",
      "release.approved",
      "release.rolled_back",
    ]);
  });

  it("starts an approved calibration release in shadow, not canary", async () => {
    tc = await makeCore();
    const admin = await staff("admin");
    const propose = (to_version: string) =>
      request(tc!.app).post("/admin/releases").set(admin.auth).send({
        kind: "calibration",
        target: "scoring",
        from_version: "provisional",
        to_version,
        rationale: "Refit on the first 300 grades",
        canary_pct: 25,
      });
    const bad = await propose("v2").expect(422);
    expect(bad.body.error.code).toBe("bad_calibration_version");
    // The full version that npm run calibrate prints for all four criteria (82 characters) fits.
    const full = ["fc", "lr", "gra", "pron"].map((c) => `cal_${c}_0123456789ab`).join(",");
    expect(full.length).toBeGreaterThan(80);
    expect((await propose(full).expect(201)).body.to_version).toBe(full);
    await tc.core.db.query("update releases set status = 'cancelled' where to_version = $1", [full]);
    const rel = await propose("cal_fc_ab12,cal_pron_cd34").expect(201);
    expect(rel.body).toMatchObject({ status: "gating", canary_pct: 0 });
    await request(tc.app)
      .post(`/internal/gate/${rel.body.id}/result`)
      .set({ authorization: `Bearer ${signServiceToken(SERVICE_SECRET, { sid: GATE_SID, epoch: null })}` })
      .send({
        suite: "scoring",
        runner: "eval-cli",
        engine: "e2",
        split: "locked",
        within_half: { base: 0.8, candidate: 0.82 },
        harness: { passed: true, checks: [] },
      })
      .expect(200);
    const live = await request(tc.app)
      .post(`/admin/releases/${rel.body.id}/approve`)
      .set(admin.auth)
      .expect(200);
    expect(live.body).toMatchObject({ status: "shadow", approved_by: admin.id });
    const back = await request(tc.app)
      .post(`/admin/releases/${rel.body.id}/rollback`)
      .set(admin.auth)
      .send({ reason: "Graders disagree" })
      .expect(200);
    expect(back.body.status).toBe("rolled_back");
  });
});

describe("admin grading", () => {
  it("serves items blind, records one grade per grader and plays local audio", async () => {
    tc = await makeCore();
    const grader = await staff("grader");
    const stored = await tc.c.storage.put("eval/a1.wav", Buffer.from("RIFFfake"), "audio/wav");
    const itemId = newId();
    await tc.core.db.query("insert into eval_items (id, kind, payload) values ($1, 'answer', $2::jsonb)", [
      itemId,
      json({
        question: "Describe a place you like",
        part: 2,
        transcript: "I like the old market",
        audio_key: stored.key,
        ai_score: { overall: 6.5 },
      }),
    ]);

    const next = await request(tc.app).get("/admin/grading/next").set(grader.auth).expect(200);
    expect(next.body).toMatchObject({
      item: { id: itemId, question: "Describe a place you like", part: 2, has_audio: true },
      remaining: 1,
    });
    expect(JSON.stringify(next.body)).not.toContain("6.5");

    const audio = await request(tc.app).get(`/admin/grading/${itemId}/audio`).set(grader.auth).expect(200);
    expect(audio.headers["content-type"]).toContain("audio/wav");

    await request(tc.app)
      .post(`/admin/grading/${itemId}`)
      .set(grader.auth)
      .send({ fc: 6.3, lr: 6, gra: 6, p: 6 })
      .expect(422);
    await request(tc.app)
      .post(`/admin/grading/${itemId}`)
      .set(grader.auth)
      .send({ fc: 6, lr: 6.5, gra: 5.5, p: 6 })
      .expect(201);
    await request(tc.app)
      .post(`/admin/grading/${itemId}`)
      .set(grader.auth)
      .send({ fc: 6.5, lr: 6.5, gra: 5.5, p: 6, note: "Fluent once warmed up" })
      .expect(201);
    const labels = await tc.core.db.query<{ bands: Record<string, number> }>(
      "select bands from human_labels where item_id = $1",
      [itemId],
    );
    expect(labels.rows).toEqual([{ bands: { fc: 6.5, lr: 6.5, gra: 5.5, p: 6 } }]);
    const done = await request(tc.app).get("/admin/grading/next").set(grader.auth).expect(200);
    expect(done.body.item).toBeNull();
    expect((await auditActions(`eval_item:${itemId}`)).map((a) => a.action)).toEqual([
      "grade.added",
      "grade.changed",
    ]);
  });
});

describe("admin disputes", () => {
  it("resolves an open dispute once and adds the answer to the grading set with consent", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const admin = await staff("admin");
    await request(tc.app)
      .post("/v1/me/consents")
      .set(learner.auth)
      .send({ kind: "model_improvement", granted: true, policy_version: "2026-12" })
      .expect(201);
    const turnId = newId();
    await tc.core.db.query(
      `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, audio_key, start_ms, end_ms,
                          question_text, part)
       values ($1, $2, now(), $3, 0, 'student', 'I goed to the market', 'audio/t1.wav', 0, 4000, 'Where did you go?', 1)`,
      [turnId, newId(), learner.id],
    );
    const disputeId = newId();
    await tc.core.db.query(
      `insert into disputes (id, user_id, kind, turn_id, correction_idx, reason)
       values ($1, $2, 'correction', $3, 0, 'This was right')`,
      [disputeId, learner.id, turnId],
    );

    const open = await request(tc.app).get("/admin/disputes").set(admin.auth).expect(200);
    expect(open.body.disputes).toMatchObject([{ id: disputeId, email: `${learner.id}@example.com` }]);

    const resolve = (status: string) =>
      request(tc!.app)
        .post(`/admin/disputes/${disputeId}/resolve`)
        .set(admin.auth)
        .send({ status, note: "The correction stands" });
    const done = await resolve("rejected").expect(200);
    expect(done.body).toMatchObject({ id: disputeId, status: "rejected" });
    const again = await resolve("upheld").expect(409);
    expect(again.body.error.code).toBe("dispute_closed");

    const left = await request(tc.app).get("/admin/disputes").set(admin.auth).expect(200);
    expect(left.body.disputes).toEqual([]);
    const all = await request(tc.app).get("/admin/disputes?status=all").set(admin.auth).expect(200);
    expect(all.body.disputes).toHaveLength(1);

    const item = await one<{ source: string; turn_id: string }>(
      tc.core.db,
      "select source, turn_id from eval_items where user_id = $1",
      [learner.id],
    );
    expect(item).toEqual({ source: "dispute", turn_id: turnId });
    const event = await one<{ n: number }>(
      tc.core.db,
      "select count(*)::int as n from outbox where event = 'dispute.resolved'",
    );
    expect(event!.n).toBe(1);
    expect((await auditActions(`dispute:${disputeId}`)).map((a) => a.action)).toEqual(["dispute.rejected"]);
  });
});

describe("admin costs and audit", () => {
  it("sums provider costs by day and lists the audit trail with the actor's email", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const admin = await staff("admin");
    const at = new Date(tc.clock.now.getTime() - 86_400_000);
    for (const [kind, quantity, cost, provider] of [
      ["voice_s", 600, 0.001, "livekit"],
      ["llm_in_tok", 10_000, 0.0000003, "gemini"],
      ["grant_s", 600, 0, null],
    ] as const) {
      await tc.core.db.query(
        `insert into usage_ledger (id, user_id, kind, quantity, unit_cost_usd, provider, idem_key, at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [newId(), learner.id, kind, quantity, cost, provider, newId(), at],
      );
    }

    const costs = await request(tc.app).get("/admin/costs?group=provider").set(admin.auth).expect(200);
    expect(costs.body.rows.map((r: { provider: string }) => r.provider)).toEqual(["gemini", "livekit"]);
    expect(costs.body.total_usd).toBeCloseTo(0.603, 6);
    await request(tc.app).get("/admin/costs?from=2030-01-07&to=2030-01-01").set(admin.auth).expect(422);

    await request(tc.app)
      .post(`/admin/users/${learner.id}/grant-minutes`)
      .set(admin.auth)
      .send({ minutes: 5, reason: "Goodwill" })
      .expect(201);
    const log = await request(tc.app)
      .get(`/admin/audit?target=user:${learner.id}`)
      .set(admin.auth)
      .expect(200);
    expect(log.body.entries).toMatchObject([
      { action: "minutes.granted", actor: admin.id, actor_email: admin.email, actor_role: "admin" },
    ]);
  });
});
