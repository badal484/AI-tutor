import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { one } from "../src/db/db.js";
import type { FactCurator, ProposedFact } from "../src/modules/memory/facts.js";
import { refreshCohortPriors } from "../src/workflows/maintenance.js";
import { toneWav } from "./helpers.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore;
afterEach(async () => tc?.cleanup());

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const LEARNER_TEXT =
  "I love playing cricket on Sundays and yesterday I goed to the market with my friends, " +
  "then we cooked dinner together at home and watched a long film about a famous team from Mumbai";

/** A curator that proposes whatever the test sets, and records what it was shown. */
class FakeCurator implements FactCurator {
  proposals: ProposedFact[] = [];
  calls = 0;
  async propose(): Promise<ProposedFact[]> {
    this.calls++;
    return this.proposals;
  }
}

/** One full live session: start, two scoreable turns, the given tutor events, end, wrap-up. */
async function runSession(
  auth: Record<string, string>,
  events: { kind: string; data?: Record<string, unknown> }[],
  mode = "everyday",
): Promise<string> {
  const start = await request(tc.app).post("/v1/sessions").set(auth).send({ mode }).expect(201);
  const sid = start.body.session.id as string;
  const boot = await request(tc.app)
    .get(`/internal/sessions/${sid}/bootstrap`)
    .set(bearer(agentToken(sid, null)))
    .expect(200);
  const a = bearer(agentToken(sid, boot.body.epoch as number));
  for (const idx of [1, 2]) {
    const up = await request(tc.app)
      .post(`/internal/sessions/${sid}/turns/${idx}/audio`)
      .set(a)
      .set("content-type", "audio/wav")
      .send(toneWav(30))
      .expect(201);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/turns`)
      .set(a)
      .send({
        idx,
        speaker: "student",
        text: LEARNER_TEXT,
        audio_key: up.body.audio_key,
        start_ms: idx * 40_000,
        end_ms: idx * 40_000 + 30_000,
        question_text: "What did you do last weekend?",
        part: 1,
        scoreable: true,
      })
      .expect(201);
  }
  let seq = 0;
  for (const e of events) {
    await request(tc.app)
      .post(`/internal/sessions/${sid}/events`)
      .set(a)
      .send({ fsm_seq: ++seq, kind: e.kind, fsm_state: {}, data: e.data })
      .expect(200);
  }
  await request(tc.app)
    .post(`/internal/sessions/${sid}/end`)
    .set(a)
    .send({ reason: "completed", billable_s: 90 })
    .expect(200);
  await tc.settle();
  return sid;
}

const flag = {
  kind: "error",
  mistake_key: "tense:irregular_past",
  said: "I goed",
  better: "I went",
  turn_idx: 1,
};

describe("learner memory after a session", () => {
  it("records the mistake, schedules its review, updates skills and keeps checked facts", async () => {
    const curator = new FakeCurator();
    curator.proposals = [
      {
        kind: "interest",
        text: "Plays cricket on Sundays",
        quote: "playing cricket on Sundays",
        confidence: 0.9,
        sensitive: false,
      },
      {
        kind: "interest",
        text: "Likes football",
        quote: "I like football",
        confidence: 0.9,
        sensitive: false,
      },
    ];
    tc = await makeCore({ curator });
    const l = await adultLearner(tc);
    const sid = await runSession(l.auth, [{ kind: "flag_error", data: flag }]);

    const mistake = await one<{ id: string; status: string; occurrences: number; examples: unknown[] }>(
      tc.core.db,
      "select id, status, occurrences, examples from mistakes where user_id = $1 and mistake_key = 'tense:irregular_past'",
      [l.id],
    );
    expect(mistake).toMatchObject({ status: "practising", occurrences: 1 });
    const logs = await tc.core.db.query<{ rating: number }>(
      "select rating from review_logs where mistake_id = $1",
      [mistake!.id],
    );
    expect(logs.rows.map((r) => r.rating)).toEqual([1]); // Again: the error came back in free talk

    const mem = await request(tc.app).get("/v1/me/memory").set(l.auth).expect(200);
    expect(mem.body.facts.map((f: { text: string }) => f.text)).toEqual(["Plays cricket on Sundays"]);
    expect(mem.body.mistakes[0]).toMatchObject({
      key: "tense:irregular_past",
      example: { said: "I goed", better: "I went" },
    });
    expect(mem.body.mistakes[0].next_review_at).toBeTruthy();
    expect(mem.body.skills.length).toBeGreaterThan(0);
    expect(mem.body.settings).toMatchObject({ strictness: 1, desired_retention: 0.85, remember_facts: true });

    // Running the wrap-up again changes nothing and doesn't call the model again.
    await tc.core.memory.applySession(tc.core.db, sid);
    const again = await one<{ n: number }>(tc.core.db, "select count(*)::int as n from review_logs");
    expect(again!.n).toBe(1);
    expect(curator.calls).toBe(1);
  });

  it("rates the next session's drill and retry, and plans the review into the next lesson", async () => {
    tc = await makeCore();
    const l = await adultLearner(tc);
    await runSession(l.auth, [{ kind: "flag_error", data: flag }]);

    // A day later the card is due and the planner brings it back with its example.
    tc.clock.advance(2 * 86_400_000);
    const due = await request(tc.app).get("/v1/reviews/due").set(l.auth).expect(200);
    expect(due.body.reviews.map((r: { mistake_key: string }) => r.mistake_key)).toContain(
      "tense:irregular_past",
    );
    const next = await request(tc.app).get("/v1/lessons/next?mode=everyday").set(l.auth).expect(200);
    expect(next.body.reviews).toBe(1);
    const plan = await tc.core.planner.plan(tc.core.db, l.id, "everyday", { seed: "t" });
    expect(plan.review_items[0]).toMatchObject({
      mistake_key: "tense:irregular_past",
      said: "I goed",
      better: "I went",
    });

    await runSession(l.auth, [
      {
        kind: "drill_result",
        data: { mistake_key: "tense:irregular_past", ok: true, said: "I goed", better: "I went" },
      },
      {
        kind: "retry_result",
        data: { mistake_key: "article:other", ok: true, said: "to market", better: "to the market" },
      },
    ]);
    const logs = await tc.core.db.query<{ rating: number }>(
      `select r.rating from review_logs r join mistakes m on m.id = r.mistake_id
       where m.mistake_key = 'tense:irregular_past' order by r.reviewed_at`,
    );
    expect(logs.rows.map((r) => r.rating)).toEqual([1, 3]); // Again, then Good in the drill
  });

  it("honours edits, deletions and turning fact memory off", async () => {
    const curator = new FakeCurator();
    curator.proposals = [
      {
        kind: "interest",
        text: "Plays cricket on Sundays",
        quote: "playing cricket on Sundays",
        confidence: 0.9,
        sensitive: false,
      },
    ];
    tc = await makeCore({ curator });
    const l = await adultLearner(tc);
    await runSession(l.auth, []);
    const mem = await request(tc.app).get("/v1/me/memory").set(l.auth).expect(200);
    const id = mem.body.facts[0].id as string;

    await request(tc.app)
      .patch(`/v1/me/memory/facts/${id}`)
      .set(l.auth)
      .send({ text: "Plays cricket" })
      .expect(200);
    await request(tc.app).delete(`/v1/me/memory/facts/${id}`).set(l.auth).expect(200);
    await request(tc.app).delete(`/v1/me/memory/facts/${id}`).set(l.auth).expect(404);

    // The same wording proposed again stays out, because the learner removed it.
    curator.proposals = [
      {
        kind: "interest",
        text: "Plays cricket on Sundays",
        quote: "playing cricket on Sundays",
        confidence: 0.9,
        sensitive: false,
      },
    ];
    await runSession(l.auth, []);
    let after = await request(tc.app).get("/v1/me/memory").set(l.auth).expect(200);
    expect(after.body.facts).toEqual([]);

    const s = await request(tc.app)
      .patch("/v1/me/settings/learning")
      .set(l.auth)
      .send({ remember_facts: false, strictness: 2, desired_retention: 0.9 })
      .expect(200);
    expect(s.body).toMatchObject({ remember_facts: false, strictness: 2, desired_retention: 0.9 });
    await request(tc.app)
      .patch("/v1/me/settings/learning")
      .set(l.auth)
      .send({ desired_retention: 0.99 })
      .expect(422);

    const callsBefore = curator.calls;
    curator.proposals = [
      {
        kind: "goal",
        text: "Wants a new job",
        quote: "I love playing cricket",
        confidence: 0.9,
        sensitive: false,
      },
    ];
    await runSession(l.auth, []);
    expect(curator.calls).toBe(callsBefore); // memory off: the model isn't even asked
    after = await request(tc.app).get("/v1/me/memory").set(l.auth).expect(200);
    expect(after.body.facts).toEqual([]);
  });

  it("moves the level at most one step per learner day", async () => {
    tc = await makeCore();
    const l = await adultLearner(tc);
    await request(tc.app).patch("/v1/me/profile").set(l.auth).send({ timezone: "Asia/Kolkata" }).expect(200);
    await tc.core.db.query(
      "insert into learner_params (user_id, key, value, changed_at) values ($1, 'level', '\"A1\"', $2)",
      [l.id, new Date(tc.clock.now.getTime() - 3 * 86_400_000)],
    );
    const level = async () =>
      (await one<{ v: string }>(
        tc.core.db,
        "select value #>> '{}' as v from learner_params where user_id = $1 and key = 'level'",
        [l.id],
      ))!.v;
    await runSession(l.auth, []);
    expect(await level()).toBe("A2"); // the report's band is well above A1, so one step up
    await runSession(l.auth, []);
    expect(await level()).toBe("A2"); // same learner day: no second step
    tc.clock.advance(86_400_000);
    await runSession(l.auth, []);
    expect(await level()).toBe("B1");
  });

  it("builds cohort priors only from groups of at least 50 learners", async () => {
    tc = await makeCore();
    const db = tc.core.db;
    const now = tc.clock.now;
    await refreshCohortPriors(db, now);
    const none = await one<{ n: number }>(db, "select count(*)::int as n from cohort_priors");
    expect(none!.n).toBe(0);
  });
});
