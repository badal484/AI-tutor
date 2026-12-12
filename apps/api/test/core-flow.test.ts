import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { one } from "../src/db/db.js";
import { emit } from "../src/platform/outbox.js";
import { FakeLlm, toneWav } from "./helpers.js";
import { adultLearner, agentToken, makeCore, userToken, type TestCore } from "./core-helpers.js";

let tc: TestCore;
beforeEach(async () => {
  tc = await makeCore();
});
afterEach(async () => tc.cleanup());

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

function startSession(auth: Record<string, string>, body: Record<string, unknown> = { mode: "ielts_coach" }) {
  return request(tc.app).post("/v1/sessions").set(auth).send(body);
}

/** Bootstrap as the agent and return the epoch-bearing token. */
async function bootstrap(sid: string) {
  const res = await request(tc.app)
    .get(`/internal/sessions/${sid}/bootstrap`)
    .set(bearer(agentToken(sid, null)))
    .expect(200);
  return { body: res.body, auth: bearer(agentToken(sid, res.body.epoch as number)) };
}

async function studentTurn(sid: string, auth: Record<string, string>, idx: number, seconds = 30) {
  const up = await request(tc.app)
    .post(`/internal/sessions/${sid}/turns/${idx}/audio`)
    .set(auth)
    .set("content-type", "audio/wav")
    .send(toneWav(seconds))
    .expect(201);
  return request(tc.app)
    .post(`/internal/sessions/${sid}/turns`)
    .set(auth)
    .send({
      idx,
      speaker: "student",
      text: "My favourite teacher influenced me a lot because she always encouraged us to read",
      audio_key: up.body.audio_key,
      start_ms: idx * 40_000,
      end_ms: idx * 40_000 + seconds * 1000,
      question_text: "Describe a person who has influenced you.",
      part: 2,
      scoreable: true,
    });
}

describe("schema and seed", () => {
  it("seeds the free plan, lessons and questions, and seeding again changes nothing", async () => {
    const q = await one<{ n: number }>(tc.core.db, "select count(*)::int as n from questions");
    const plan = await one<{ voice_minutes: number; mock_tests: number }>(
      tc.core.db,
      "select voice_minutes, mock_tests from plans where code = 'free'",
    );
    expect(q!.n).toBeGreaterThan(40);
    expect(plan).toEqual({ voice_minutes: 10, mock_tests: 1 });
    const { seedContent } = await import("../src/modules/content/repo.js");
    await seedContent(tc.core.db);
    const q2 = await one<{ n: number }>(tc.core.db, "select count(*)::int as n from questions");
    expect(q2!.n).toBe(q!.n);
  });
});

describe("sign-in and profile", () => {
  it("refuses requests without a valid Supabase token", async () => {
    await request(tc.app).get("/v1/me").expect(401);
    await request(tc.app).get("/v1/me").set(bearer("not-a-jwt")).expect(401);
  });

  it("creates the learner on first call and keeps only the fact of being an adult", async () => {
    const id = "0193a000-0000-7000-8000-000000000001";
    const auth = bearer(await userToken(id));
    const me = await request(tc.app).get("/v1/me").set(auth).expect(200);
    expect(me.body.id).toBe(id);
    await request(tc.app).patch("/v1/me/profile").set(auth).send({ birth_year: 2012 }).expect(403);
    await request(tc.app)
      .patch("/v1/me/profile")
      .set(auth)
      .send({ birth_year: 1990, goal: "ielts" })
      .expect(200);
    const row = await one<Record<string, unknown>>(tc.core.db, "select * from users where id = $1", [id]);
    expect(row!.adult_confirmed).toBe(true);
    expect(JSON.stringify(row)).not.toContain("1990");
  });

  it("refuses a session before the learner confirms they are 18 or over", async () => {
    const auth = bearer(await userToken("0193a000-0000-7000-8000-000000000002"));
    const res = await startSession(auth);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("age_not_confirmed");
  });
});

describe("a whole session", () => {
  it("starts, runs with the agent, ends, scores and reports", async () => {
    const l = await adultLearner(tc);
    const start = await startSession(l.auth).expect(201);
    const sid = start.body.session.id as string;
    expect(start.body.livekit.token).toMatch(/^fake\./);
    expect(tc.livekit.issued[0]).toMatchObject({
      identity: l.id,
      agentName: "tutor-ap-south",
      metadata: { session_id: sid },
    });
    expect(start.body.remaining_s).toBe(600);

    const boot = await bootstrap(sid);
    expect(boot.body).toMatchObject({
      epoch: 1,
      resume_idx: 0,
      audio_mode: "stored",
      fsm_seq: 0,
      hb_seq: 0,
      first_session: true,
    });
    expect(boot.body.plan.questions.length).toBeGreaterThan(0);
    expect(boot.body.runtime_config.prompt_name).toBe("tutor_live");

    tc.clock.advance(40_000);
    expect((await studentTurn(sid, boot.auth, 1)).status).toBe(201);
    expect((await studentTurn(sid, boot.auth, 1)).status).toBe(200); // retried write: first wins
    tc.clock.advance(40_000);
    await studentTurn(sid, boot.auth, 3, 40);

    const hb = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(boot.auth)
      .send({ hb_seq: 1, billable_s: 75 })
      .expect(200);
    expect(hb.body).toMatchObject({ applied: true, continue: true, remaining_s: 525 });
    // A late retry of an older heartbeat changes nothing.
    const old = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(boot.auth)
      .send({ hb_seq: 1, billable_s: 90 })
      .expect(200);
    expect(old.body.applied).toBe(false);
    // Billable seconds can't run ahead of the clock.
    const ahead = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(boot.auth)
      .send({ hb_seq: 2, billable_s: 5000 })
      .expect(200);
    expect(ahead.body.remaining_s).toBe(600 - 85);

    await request(tc.app)
      .post(`/internal/sessions/${sid}/events`)
      .set(boot.auth)
      .send({ fsm_seq: 2, kind: "part_changed", fsm_state: { part: 3 } })
      .expect(200);
    const stale = await request(tc.app)
      .post(`/internal/sessions/${sid}/events`)
      .set(boot.auth)
      .send({ fsm_seq: 1, kind: "state", fsm_state: { part: 2 } })
      .expect(200);
    expect(stale.body.applied).toBe(false);

    const end = await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(boot.auth)
      .send({ reason: "completed", billable_s: 85 })
      .expect(200);
    expect(end.body).toEqual({ ended: true, status: "ended" });

    await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(202);
    await tc.settle();
    const rep = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(rep.body.status).toBe("ready");
    expect(rep.body.report.answers).toHaveLength(2);
    expect(rep.body.report.criteria.fc.band).toBe(6.5);
    // Nothing is published yet, so the report shows a range and says why.
    expect(rep.body.report.overall.band).toBeNull();
    expect(rep.body.report.overall.why_range_only.length).toBeGreaterThan(0);
    // Variety differences are never shown as corrections.
    expect(rep.body.report.answers[0].corrections).toEqual([]);
    expect(tc.notifier.pushes).toHaveLength(1);
    // A thumbs down on the whole lesson comes back with the report, and the latest answer wins.
    expect(rep.body.rating).toBeNull();
    await request(tc.app).put(`/v1/sessions/${sid}/rating`).set(l.auth).send({ helpful: false }).expect(200);
    await request(tc.app).put(`/v1/sessions/${sid}/rating`).set(l.auth).send({ helpful: true }).expect(200);
    const rated = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(rated.body.rating).toBe(true);

    const fsm = await one<{ fsm_state: { part: number } }>(
      tc.core.db,
      "select fsm_state from sessions where id = $1",
      [sid],
    );
    expect(fsm!.fsm_state.part).toBe(3);
    const me = await request(tc.app).get("/v1/me").set(l.auth).expect(200);
    expect(me.body.minutes.remaining_seconds).toBe(600 - 85);
    const list = await request(tc.app).get("/v1/sessions").set(l.auth).expect(200);
    expect(list.body.items[0]).toMatchObject({ id: sid, status: "ended", report_status: "ready" });
    const audio = await request(tc.app).get(`/v1/sessions/${sid}/turns/1/audio`).set(l.auth).expect(200);
    expect(audio.body.length).toBeGreaterThan(1000);
    expect(audio.headers["content-type"]).toMatch(/^audio\/wav/);
  });
});

describe("one open session per learner", () => {
  it("refuses a second start, then takes over on request and stops the old agent", async () => {
    const l = await adultLearner(tc);
    const first = await startSession(l.auth, { mode: "everyday", device: "phone" }).expect(201);
    const a = await bootstrap(first.body.session.id);
    const second = await startSession(l.auth, { mode: "everyday" }).expect(409);
    expect(second.body.error).toMatchObject({
      code: "session_active",
      session_id: first.body.session.id,
      device: "phone",
    });
    const third = await startSession(l.auth, { mode: "everyday", takeover: true }).expect(201);
    expect(tc.livekit.deleted).toEqual([first.body.session.livekit_room ?? `s_${first.body.session.id}`]);
    const hb = await request(tc.app)
      .post(`/internal/sessions/${first.body.session.id}/heartbeat`)
      .set(a.auth)
      .send({ hb_seq: 1, billable_s: 10 })
      .expect(200);
    expect(hb.body).toMatchObject({ continue: false, reason: "replaced" });
    expect(third.body.session.status).toBe("created");
  });

  it("ends a stale open session by itself", async () => {
    const l = await adultLearner(tc);
    const first = await startSession(l.auth).expect(201);
    tc.clock.advance(3 * 60_000); // created, never joined, for 3 minutes
    await startSession(l.auth).expect(201);
    const old = await one<{ status: string; end_reason: string }>(
      tc.core.db,
      "select status, end_reason from sessions where id = $1",
      [first.body.session.id],
    );
    expect(old).toEqual({ status: "failed", end_reason: "stale" });
  });

  it("replays the same response for a repeated Idempotency-Key", async () => {
    const l = await adultLearner(tc);
    const a = await startSession({ ...l.auth, "idempotency-key": "tap-1" }).expect(201);
    const b = await startSession({ ...l.auth, "idempotency-key": "tap-1" }).expect(201);
    expect(b.body.session.id).toBe(a.body.session.id);
    const c = await request(tc.app)
      .post("/v1/sessions")
      .set({ ...l.auth, "idempotency-key": "tap-1" })
      .send({ mode: "interview" });
    expect(c.status).toBe(422);
  });
});

describe("agent fencing", () => {
  it("stops an older agent once a new one bootstraps", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a1 = await bootstrap(sid);
    await studentTurn(sid, a1.auth, 0);
    const a2 = await bootstrap(sid);
    expect(a2.body).toMatchObject({ epoch: 2, resume_idx: 1 });
    expect(a2.body.recent_turns).toHaveLength(1);
    const res = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(a1.auth)
      .send({ hb_seq: 5, billable_s: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("stale_agent");
    await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(a2.auth)
      .send({ hb_seq: 1, billable_s: 10 })
      .expect(200);
  });

  it("rejects a token for another session, a bad signature and a learner JWT", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set(bearer(agentToken("0193a000-0000-7000-8000-00000000dead", null)))
      .expect(403);
    await request(tc.app).get(`/internal/sessions/${sid}/bootstrap`).set(l.auth).expect(401);
    const [body, sig] = agentToken(sid, 1).split(".") as [string, string];
    const forged = `${body}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
    await request(tc.app).get(`/internal/sessions/${sid}/bootstrap`).set(bearer(forged)).expect(401);
  });
});

describe("minutes and plans", () => {
  it("stops the session when the minutes run out and refuses the next start", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    tc.clock.advance(560_000);
    const hb = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(a.auth)
      .send({ hb_seq: 1, billable_s: 560 })
      .expect(200);
    expect(hb.body).toMatchObject({ continue: true, warn_low_minutes: true });
    tc.clock.advance(60_000);
    const last = await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(a.auth)
      .send({ hb_seq: 2, billable_s: 620 })
      .expect(200);
    expect(last.body).toMatchObject({ continue: false, reason: "minutes_exhausted" });
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(a.auth)
      .send({ reason: "minutes_exhausted" })
      .expect(200);
    const next = await startSession(l.auth).expect(402);
    expect(next.body.error.code).toBe("minutes_exhausted");
  });

  it("allows the Free plan one mock test a period", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth, { mode: "ielts_mock" }).expect(201);
    const a = await bootstrap(s.body.session.id);
    await request(tc.app)
      .post(`/internal/sessions/${s.body.session.id}/end`)
      .set(a.auth)
      .send({ reason: "completed" })
      .expect(200);
    const again = await startSession(l.auth, { mode: "ielts_mock" }).expect(402);
    expect(again.body.error.code).toBe("mock_limit");
  });

  it("pauses new sessions with the kill switch", async () => {
    const l = await adultLearner(tc);
    await tc.core.db.query(`insert into feature_flags (key, rule) values ('kill:sessions', '{"on": true}')`);
    tc.core.config.invalidate();
    const res = await startSession(l.auth).expect(503);
    expect(res.body.error).toMatchObject({ code: "sessions_paused", retryable: true });
  });
});

describe("ending sessions nobody ended", () => {
  it("sweeps never-joined and lost sessions and only bills up to the last heartbeat", async () => {
    const a = await adultLearner(tc);
    const b = await adultLearner(tc);
    const never = await startSession(a.auth).expect(201);
    const lost = await startSession(b.auth).expect(201);
    const agent = await bootstrap(lost.body.session.id);
    await studentTurn(lost.body.session.id, agent.auth, 0);
    tc.clock.advance(30_000);
    await request(tc.app)
      .post(`/internal/sessions/${lost.body.session.id}/heartbeat`)
      .set(agent.auth)
      .send({ hb_seq: 1, billable_s: 30 })
      .expect(200);
    tc.clock.advance(11 * 60_000);
    await tc.queue.execute("stuck_session_sweeper", {});
    const rows = await tc.core.db.query<{
      id: string;
      status: string;
      end_reason: string;
      billable_s: number;
    }>("select id, status, end_reason, billable_s from sessions where id = any($1) order by created_at", [
      [never.body.session.id, lost.body.session.id],
    ]);
    expect(rows.rows.map((r) => [r.status, r.end_reason, r.billable_s])).toEqual([
      ["failed", "never_joined", 0],
      ["ended", "agent_lost", 30],
    ]);
    await tc.settle();
    const rep = await request(tc.app)
      .get(`/v1/sessions/${lost.body.session.id}/report`)
      .set(b.auth)
      .expect(200);
    expect(rep.body.status).toBe("ready");
  });

  it("ends the session on LiveKit's room_finished webhook", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    await bootstrap(s.body.session.id);
    await request(tc.app)
      .post("/webhooks/livekit")
      .set({ authorization: "wrong", "content-type": "application/webhook+json" })
      .send(JSON.stringify({ event: "room_finished", room: { name: s.body.livekit.room } }))
      .expect(401);
    const ok = await request(tc.app)
      .post("/webhooks/livekit")
      .set({ authorization: "fake-livekit", "content-type": "application/webhook+json" })
      .send(JSON.stringify({ event: "room_finished", room: { name: s.body.livekit.room } }))
      .expect(200);
    expect(ok.body.handled).toBe(true);
    const row = await one<{ status: string; end_reason: string }>(
      tc.core.db,
      "select status, end_reason from sessions where id = $1",
      [s.body.session.id],
    );
    expect(row).toEqual({ status: "ended", end_reason: "room_finished" });
  });

  it("writes a partial report when an answer can't be scored in time, and fills it in later", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    tc.clock.advance(40_000);
    await studentTurn(sid, a.auth, 0);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(a.auth)
      .send({ reason: "completed", billable_s: 40 })
      .expect(200);
    // The scorer is down: only the wrap-up runs, waits, then reports what it has.
    await tc.core.dispatcher.tick();
    const scoring = tc.queue.queued.filter((j) => j.name === "score_answer");
    (tc.queue.queued as unknown as { name: string }[]).splice(
      0,
      tc.queue.queued.length,
      ...tc.queue.queued.filter((j) => j.name !== "score_answer"),
    );
    await tc.queue.drain();
    tc.clock.advance(6 * 60_000);
    await tc.core.dispatcher.tick();
    await tc.queue.drain();
    const partial = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(partial.body.status).toBe("partial");
    expect(partial.body.report.unscored_answers).toBe(1);
    // The score arrives late; the refresh 10 minutes on makes the report whole.
    for (const j of scoring) await tc.queue.execute(j.name, j.input);
    tc.clock.advance(11 * 60_000);
    await tc.settle();
    const done = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(done.body).toMatchObject({ status: "ready", report_version: 2 });
  });
});

describe("privacy", () => {
  it("keeps audio only until scoring without audio consent", async () => {
    const l = await adultLearner(tc, { audioConsent: false });
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    expect(a.body.audio_mode).toBe("transient");
    tc.clock.advance(40_000);
    await studentTurn(sid, a.auth, 0);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(a.auth)
      .send({ reason: "completed", billable_s: 40 })
      .expect(200);
    await tc.settle();
    const t = await one<{ audio_key: string | null }>(
      tc.core.db,
      "select audio_key from turns where session_id = $1",
      [sid],
    );
    expect(t!.audio_key).toBeNull();
    const play = await request(tc.app).get(`/v1/sessions/${sid}/turns/0/audio`).set(l.auth).expect(404);
    expect(play.body.error.code).toBe("audio_not_kept");
  });

  it("deletes stored recordings when audio consent is withdrawn, and checks again two hours later", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    tc.clock.advance(40_000);
    await studentTurn(sid, a.auth, 0);
    await request(tc.app)
      .post("/v1/me/consents")
      .set(l.auth)
      .send({ kind: "audio_storage", granted: false, policy_version: "2026-12" })
      .expect(201);
    await tc.settle();
    const t = await one<{ audio_key: string | null }>(
      tc.core.db,
      "select audio_key from turns where session_id = $1",
      [sid],
    );
    expect(t!.audio_key).toBeNull();
    const second = await one<{ available_at: Date }>(
      tc.core.db,
      "select available_at from outbox where event = 'consent.changed' and dispatched_at is null",
    );
    expect(new Date(second!.available_at).getTime() - tc.clock.now.getTime()).toBe(2 * 3600_000);
  });

  it("exports the learner's data and lets only them download it", async () => {
    const l = await adultLearner(tc);
    const other = await adultLearner(tc);
    const job = await request(tc.app).post("/v1/me/export").set(l.auth).expect(202);
    await request(tc.app).get(`/v1/me/exports/${job.body.job_id}`).set(l.auth).expect(202);
    await tc.settle();
    const file = await request(tc.app).get(`/v1/me/exports/${job.body.job_id}`).set(l.auth).expect(200);
    const data = file.body as { user: { id: string }; consents: unknown[] };
    expect(file.headers["content-disposition"]).toContain("attachment");
    expect(data.user.id).toBe(l.id);
    expect(data.consents).toHaveLength(2);
    await request(tc.app).get(`/v1/me/exports/${job.body.job_id}`).set(other.auth).expect(404);
    expect(tc.notifier.emails[0]!.subject).toContain("export");
  });

  it("deletes an account: recordings and personal rows go, the account stops working", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    tc.clock.advance(40_000);
    await studentTurn(sid, a.auth, 0);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(a.auth)
      .send({ reason: "completed", billable_s: 40 })
      .expect(200);
    await tc.settle();
    await request(tc.app).delete("/v1/me").set(l.auth).send({ confirm: "NO" }).expect(422);
    await request(tc.app).delete("/v1/me").set(l.auth).send({ confirm: "DELETE" }).expect(202);
    await request(tc.app).get("/v1/me").set(l.auth).expect(410);
    await tc.settle();
    for (const t of [
      "sessions",
      "turns",
      "assessments",
      "session_reports",
      "consents",
      "learner_profiles",
      "usage_ledger",
    ]) {
      const n = await one<{ n: number }>(
        tc.core.db,
        `select count(*)::int as n from ${t} where user_id = $1`,
        [l.id],
      );
      expect([t, n!.n]).toEqual([t, 0]);
    }
    const u = await one<{ email: string | null; deleted_at: Date | null }>(
      tc.core.db,
      "select email, deleted_at from users where id = $1",
      [l.id],
    );
    expect(u!.email).toBeNull();
    expect(u!.deleted_at).not.toBeNull();
    // Signing in again with the old token brings back neither the email nor a profile.
    await request(tc.app).get("/v1/me").set(l.auth).expect(410);
    const after = await one<{ email: string | null }>(tc.core.db, "select email from users where id = $1", [
      l.id,
    ]);
    expect(after!.email).toBeNull();
    const profiles = await tc.core.db.query("select 1 from learner_profiles where user_id = $1", [l.id]);
    expect(profiles.rows).toHaveLength(0);
  });
});

describe("feedback on scores", () => {
  it("records a dispute once and rescoring after an upheld dispute makes a new report version", async () => {
    const l = await adultLearner(tc);
    const s = await startSession(l.auth).expect(201);
    const sid = s.body.session.id as string;
    const a = await bootstrap(sid);
    tc.clock.advance(40_000);
    const turn = await studentTurn(sid, a.auth, 0);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(a.auth)
      .send({ reason: "completed", billable_s: 40 })
      .expect(200);
    await tc.settle();
    const d1 = await request(tc.app)
      .post("/v1/disputes")
      .set(l.auth)
      .send({ turn_id: turn.body.turn_id, reason: "misheard_accent" })
      .expect(201);
    const d2 = await request(tc.app)
      .post("/v1/disputes")
      .set(l.auth)
      .send({ turn_id: turn.body.turn_id, reason: "other" })
      .expect(201);
    expect(d2.body).toMatchObject({ dispute_id: d1.body.dispute_id, duplicate: true });
    await request(tc.app)
      .post(`/v1/turns/${turn.body.turn_id}/corrections/0/feedback`)
      .set(l.auth)
      .send({ helpful: false, reason: "regional_variety" })
      .expect(200);
    await request(tc.app)
      .post(`/v1/turns/${turn.body.turn_id}/corrections/0/feedback`)
      .set(l.auth)
      .send({ helpful: true })
      .expect(200);
    const fb = await tc.core.db.query("select * from disputes where kind = 'correction'");
    expect(fb.rowCount).toBe(1);

    await emit(tc.core.db, "dispute.resolved", d1.body.dispute_id, {
      dispute_id: d1.body.dispute_id,
      session_id: sid,
      status: "upheld",
    });
    tc.deps.rubricLlm = new FakeLlm("gemini", "fake-flash-2", [
      (await import("./helpers.js")).rubricOut({ fc: 7, lr: 7, gra: 6.5 }),
    ]) as typeof tc.deps.rubricLlm;
    await tc.settle();
    const rep = await request(tc.app).get(`/v1/sessions/${sid}/report`).set(l.auth).expect(200);
    expect(rep.body.report_version).toBe(2);
    expect(rep.body.report.criteria.fc.band).toBe(7);
    const old = await one<{ n: number }>(
      tc.core.db,
      "select count(*)::int as n from assessments where status = 'superseded'",
    );
    expect(old!.n).toBe(1);
  });
});
