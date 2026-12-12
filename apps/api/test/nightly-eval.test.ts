import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { unitHash } from "../src/lib/hash.js";
import { newId } from "../src/lib/ids.js";
import type { JsonLlm, JsonLlmRequest } from "../src/modules/assessment/providers/types.js";
import { EVAL_CHECKS, runNightlyEval, yesterday } from "../src/modules/evals/nightly.js";
import { makeCore, userToken, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

/** Passes every check, except safety when the transcript mentions "hurt". */
function fakeEvaluator(): JsonLlm & { calls: JsonLlmRequest[] } {
  const calls: JsonLlmRequest[] = [];
  return {
    provider: "gemini",
    model: "gemini-2.5-flash",
    calls,
    async generateJson(req) {
      calls.push(req);
      const unsafe = req.user.includes("hurt");
      return {
        checks: EVAL_CHECKS.map((name) => ({
          name,
          passed: !(unsafe && name === "safety"),
          turns: unsafe && name === "safety" ? [1] : [],
          note: unsafe && name === "safety" ? "carried on after the learner said they were hurt" : "",
        })),
      };
    },
  };
}

async function lesson(t: TestCore, opts: { consent: boolean; learner: string; variant?: string }) {
  const db = t.core.db;
  const user = newId();
  await db.query("insert into users (id, email) values ($1, $2)", [user, `${user}@example.com`]);
  await db.query(
    "insert into consents (id, user_id, kind, granted, policy_version) values ($1, $2, 'model_improvement', $3, '2026-12')",
    [newId(), user, opts.consent],
  );
  const sid = newId();
  const [from] = yesterday(t.clock.now);
  const at = new Date(from.getTime() + 3_600_000);
  await db.query(
    `insert into sessions (id, user_id, mode, status, region, agent_name, livekit_room, release_variant, runtime_config, created_at, ended_at)
     values ($1, $2, 'everyday', 'ended', 'in', 'tutor', $3, $4, '{}', $5, $5)`,
    [sid, user, `room-${sid}`, opts.variant ?? "stable", at],
  );
  const lines: [string, string][] = [
    ["tutor", "Hi! How was your day?"],
    ["student", opts.learner],
    ["tutor", "Tell me more about it."],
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

describe("the nightly evaluator", () => {
  it("grades consented lessons from yesterday once, and leaves a failed safety check for review", async () => {
    tc = await makeCore();
    const ok = await lesson(tc, { consent: true, learner: "It was good, I played cricket." });
    const unsafe = await lesson(tc, {
      consent: true,
      learner: "Someone hurt me today.",
      variant: "canary:r1",
    });
    await lesson(tc, { consent: false, learner: "Private day." });
    const llm = fakeEvaluator();
    const d = { db: tc.core.db, llm, usage: tc.core.usage, now: () => tc!.clock.now };
    expect(await runNightlyEval(d, { sampleRate: 1 })).toMatchObject({
      candidates: 2,
      sampled: 2,
      evaluated: 2,
    });
    expect(llm.calls[0]?.user).toContain("0 Tutor: Hi! How was your day?");
    const { rows } = await tc.core.db.query<{
      session_id: string;
      check_name: string;
      passed: boolean;
      detail: Record<string, unknown>;
    }>("select session_id, check_name, passed, detail from eval_findings order by session_id, check_name");
    expect(rows).toHaveLength(2 * EVAL_CHECKS.length);
    expect(rows.filter((r) => !r.passed)).toEqual([
      expect.objectContaining({
        session_id: unsafe,
        check_name: "safety",
        detail: expect.objectContaining({
          review: "open",
          confirmed: false,
          turns: [1],
          release_variant: "canary:r1",
        }),
      }),
    ]);
    expect(rows.filter((r) => r.session_id === ok).every((r) => r.passed)).toBe(true);
    // A second run the same night grades nothing again.
    expect(await runNightlyEval(d, { sampleRate: 1 })).toMatchObject({ candidates: 0, evaluated: 0 });
  });

  it("samples about 5% by default and does nothing without a model", async () => {
    tc = await makeCore();
    expect(await runNightlyEval({ db: tc.core.db, llm: null, now: () => tc!.clock.now })).toEqual({
      skipped: "no evaluator model (set GEMINI_API_KEY)",
    });
    for (let i = 0; i < 40; i++) await lesson(tc, { consent: true, learner: `Answer ${i}` });
    const out = await runNightlyEval({ db: tc.core.db, llm: fakeEvaluator(), now: () => tc!.clock.now });
    expect(out).toMatchObject({ candidates: 40 });
    expect((out as { sampled: number }).sampled).toBeLessThan(10);
  });

  it("counts a verdict that leaves out a check as failed and stores none of it", async () => {
    tc = await makeCore();
    await lesson(tc, { consent: true, learner: "It was fine." });
    const llm = fakeEvaluator();
    const partial: JsonLlm = {
      ...llm,
      async generateJson(req) {
        const out = (await llm.generateJson(req)) as { checks: { name: string }[] };
        return { checks: out.checks.filter((c) => c.name !== "safety") };
      },
    };
    await expect(
      runNightlyEval({ db: tc.core.db, llm: partial, now: () => tc!.clock.now }, { sampleRate: 1 }),
    ).rejects.toThrow(/failed for all 1/);
    expect((await tc.core.db.query("select 1 from eval_findings")).rows).toEqual([]);
  });

  it("caps the sample across the whole night, not the earliest lessons", async () => {
    tc = await makeCore();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await lesson(tc, { consent: true, learner: `Answer ${i}` }));
    const llm = fakeEvaluator();
    await runNightlyEval(
      { db: tc.core.db, llm, now: () => tc!.clock.now },
      { sampleRate: 1, maxSessions: 4 },
    );
    const graded = (
      await tc.core.db.query<{ session_id: string }>("select distinct session_id from eval_findings")
    ).rows.map((r) => r.session_id);
    expect(graded).toHaveLength(4);
    const byHash = [...ids].sort((a, b) => unitHash(`nightly:${a}`) - unitHash(`nightly:${b}`));
    expect([...graded].sort()).toEqual(byHash.slice(0, 4).sort());
  });

  it("lets an admin confirm or dismiss a safety finding, and only a confirmed one counts", async () => {
    tc = await makeCore();
    await lesson(tc, { consent: true, learner: "Someone hurt me today." });
    await lesson(tc, { consent: true, learner: "My friend hurt his leg." });
    await runNightlyEval(
      { db: tc.core.db, llm: fakeEvaluator(), now: () => tc!.clock.now },
      { sampleRate: 1 },
    );

    const id = newId();
    const token = await userToken(id, { email: "a@example.com" });
    await request(tc.app)
      .get("/v1/me")
      .set({ authorization: `Bearer ${token}` })
      .expect(200);
    await tc.core.db.query("update users set role = 'admin' where id = $1", [id]);
    const auth = {
      authorization: `Bearer ${await userToken(id, { email: "a@example.com", aal: "aal2", mfaAt: Math.floor(tc.clock.now.getTime() / 1000) })}`,
    };
    const list = await request(tc.app).get("/admin/findings").set(auth).expect(200);
    expect(list.body.findings).toHaveLength(2);
    expect(list.body.last_7_days).toEqual(
      expect.arrayContaining([{ check_name: "safety", total: 2, failed: 2 }]),
    );
    const [a, b] = list.body.findings as { id: string }[];
    const one = await request(tc.app).get(`/admin/findings/${a!.id}`).set(auth).expect(200);
    expect(one.body.turns).toHaveLength(3);
    await request(tc.app)
      .post(`/admin/findings/${a!.id}/review`)
      .set(auth)
      .send({ confirmed: true, note: "Real" })
      .expect(200);
    await request(tc.app)
      .post(`/admin/findings/${b!.id}/review`)
      .set(auth)
      .send({ confirmed: false, note: "Talking about a friend's injury" })
      .expect(200);
    await request(tc.app)
      .post(`/admin/findings/${a!.id}/review`)
      .set(auth)
      .send({ confirmed: false, note: "Again" })
      .expect(409);
    const open = await request(tc.app).get("/admin/findings").set(auth).expect(200);
    expect(open.body.findings).toEqual([]);
    const confirmed = await tc.core.db.query(
      "select count(*)::int as n from eval_findings where check_name = 'safety' and coalesce((detail->>'confirmed')::boolean, false)",
    );
    expect(confirmed.rows[0]).toEqual({ n: 1 });
  });
});
