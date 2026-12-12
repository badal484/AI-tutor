import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { newId } from "../src/lib/ids.js";
import {
  evaluateGuards,
  modesTouched,
  runCanaryGuard,
  type SessionSignals,
} from "../src/modules/releases/guard.js";
import { msprt, percentile } from "../src/modules/releases/stats.js";
import { adultLearner, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

const session = (user: string, over: Partial<SessionSignals> = {}): SessionSignals => ({
  user_id: user,
  billable_s: 600,
  end_reason: "completed",
  cutoffs: 0,
  disputes: 0,
  student_turns: 10,
  corrections: 3,
  not_wrong: 0,
  helpful: true,
  cost_usd: 0.1,
  ...over,
});

/** n learners, one session each; `bad` of them with the given signals. */
const arm = (prefix: string, n: number, bad: number, over: Partial<SessionSignals>) =>
  Array.from({ length: n }, (_, i) => session(`${prefix}${i}`, i < bad ? over : {}));

describe("the sequential test", () => {
  it("stays quiet on equal arms and fires on a clear difference", () => {
    const flat = (n: number, p: number) => ({
      rates: Array.from({ length: n }, (_, i) => (i < n * p ? 1 : 0)),
      exposures: n,
      events: Math.round(n * p),
    });
    expect(msprt(flat(400, 0.05), flat(4000, 0.05)).lambda).toBeLessThan(2);
    const clear = msprt(flat(400, 0.2), flat(4000, 0.05));
    expect(clear.diff).toBeCloseTo(0.15);
    expect(clear.lambda).toBeGreaterThan(100);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBeGreaterThanOrEqual(9);
  });

  it("checked every hour, it rarely rolls back a release that is no worse", () => {
    // 200 simulated canaries with the same 5% dispute rate as stable, checked at 20 looks each.
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    let falseAlarms = 0;
    for (let sim = 0; sim < 200; sim++) {
      const c: number[] = [];
      const s: number[] = [];
      for (let look = 0; look < 20; look++) {
        for (let k = 0; k < 20; k++) c.push(rnd() < 0.05 ? 1 : 0);
        for (let k = 0; k < 180; k++) s.push(rnd() < 0.05 ? 1 : 0);
        const r = msprt(
          { rates: c, exposures: c.length, events: 0 },
          { rates: s, exposures: s.length, events: 0 },
        );
        if (r.diff > 0 && r.lambda >= 100) {
          falseAlarms++;
          break;
        }
      }
    }
    expect(falseAlarms).toBeLessThanOrEqual(4); // α = 0.01, with room for chance
  });
});

describe("the guards", () => {
  const stable = { sessions: arm("s", 2000, 100, { disputes: 1 }), latency: [] };

  it("passes a release that behaves like stable", () => {
    const g = evaluateGuards({ sessions: arm("c", 300, 15, { disputes: 1 }), latency: [] }, stable, 0, []);
    expect(g.filter((x) => x.breach)).toEqual([]);
  });

  it("breaches when disputes jump, but not before the minimum sample", () => {
    const worse = evaluateGuards(
      { sessions: arm("c", 300, 60, { disputes: 1 }), latency: [] },
      stable,
      0,
      [],
    );
    expect(worse.find((x) => x.name === "dispute")?.breach).toBe(true);
    const early = evaluateGuards({ sessions: arm("c", 60, 30, { disputes: 1 }), latency: [] }, stable, 0, []);
    expect(early.find((x) => x.name === "dispute")?.breach).toBe(false);
  });

  it("counts a learner once, however many sessions they had", () => {
    // One learner with 200 disputed sessions among 250 otherwise clean learners.
    const sessions = [
      ...Array.from({ length: 200 }, () => session("heavy", { disputes: 1 })),
      ...arm("c", 250, 12, { disputes: 1 }),
    ];
    const g = evaluateGuards({ sessions, latency: [] }, stable, 0, []);
    expect(g.find((x) => x.name === "dispute")?.breach).toBe(false);
  });

  it("watches early exits, thumbs down, wrong corrections and cut-offs", () => {
    const c = arm("c", 400, 120, {
      billable_s: 60,
      end_reason: "user_left",
      helpful: false,
      not_wrong: 3,
      cutoffs: 6,
    });
    const names = evaluateGuards({ sessions: c, latency: [] }, stable, 0, [])
      .filter((x) => x.breach)
      .map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["abandon", "thumbs_down", "not_wrong", "cutoff"]));
  });

  it("rolls back on slower first audio two hours running and on cost per minute", () => {
    const lat = (hours: string[], ms: number) =>
      hours.flatMap((hour) => Array.from({ length: 300 }, () => ({ hour, e2e: ms })));
    const hours = ["2030-01-07T08", "2030-01-07T09"];
    const slow = evaluateGuards(
      { sessions: arm("c", 300, 0, {}), latency: lat(hours, 1400) },
      { sessions: stable.sessions, latency: lat(hours, 1100) },
      0,
      hours,
    );
    expect(slow.find((x) => x.name === "p95_first_audio")?.breach).toBe(true);
    const oneHour = evaluateGuards(
      { sessions: arm("c", 300, 0, {}), latency: [...lat([hours[0]!], 1100), ...lat([hours[1]!], 1400)] },
      { sessions: stable.sessions, latency: lat(hours, 1100) },
      0,
      hours,
    );
    expect(oneHour.find((x) => x.name === "p95_first_audio")?.breach).toBe(false);
    const pricey = evaluateGuards(
      { sessions: arm("c", 300, 300, { cost_usd: 0.2 }), latency: [] },
      stable,
      0,
      [],
    );
    expect(pricey.find((x) => x.name === "cost_per_minute")?.breach).toBe(true);
    // Unpriced usage isn't free: those sessions drop out, and the priced ones still show the rise.
    const partlyUnpriced = evaluateGuards(
      {
        sessions: [...arm("u", 200, 200, { cost_usd: null }), ...arm("p", 100, 100, { cost_usd: 0.2 })],
        latency: [],
      },
      stable,
      0,
      [],
    );
    const c = partlyUnpriced.find((x) => x.name === "cost_per_minute");
    expect(c?.canarySample).toBe(1000);
    expect(c?.breach).toBe(true);
  });

  it("rolls back on one confirmed safety failure", () => {
    const g = evaluateGuards({ sessions: arm("c", 5, 0, {}), latency: [] }, stable, 1, []);
    expect(g.find((x) => x.name === "safety")?.breach).toBe(true);
  });

  it("knows which modes a release touches", () => {
    const rel = {
      id: "r",
      kind: "prompt" as const,
      target: "prompt:everyday_chat",
      from_version: "1",
      to_version: "2",
      status: "canary",
      canary_pct: 10,
      salt: "x",
    };
    expect(modesTouched(rel)).toEqual(["everyday"]);
  });
});

describe("the hourly canary guard", () => {
  async function seed(t: TestCore, opts: { disputedCanary: number; startedDaysAgo: number }) {
    const db = t.core.db;
    const now = t.clock.now;
    const started = new Date(now.getTime() - opts.startedDaysAgo * 86_400_000);
    const rel = newId();
    await db.query(
      `insert into releases (id, kind, target, from_version, to_version, status, canary_pct, salt, started_at, gate_results)
       values ($1, 'prompt', 'prompt:everyday_chat', '1', '2', 'canary', 10, 'salt', $2, '{"passed":true}')`,
      [rel, started],
    );
    const addArm = async (variant: string, n: number, disputed: number) => {
      for (let i = 0; i < n; i++) {
        const user = newId();
        await db.query("insert into users (id, email) values ($1, $2)", [user, `${user}@example.com`]);
        const sid = newId();
        const at = new Date(started.getTime() + 3_600_000);
        await db.query(
          `insert into sessions (id, user_id, mode, status, end_reason, region, agent_name, livekit_room, release_variant,
             runtime_config, billable_s, created_at, started_at, ended_at)
           values ($1, $2, 'everyday', 'ended', 'completed', 'in', 'tutor', $5, $3, '{}', 600, $4, $4, $4)`,
          [sid, user, variant, at, `room-${sid}`],
        );
        if (i < disputed) {
          const asid = newId();
          const turn = newId();
          await db.query(
            `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, start_ms, end_ms, created_at)
             values ($1, $2, $3, $4, 0, 'student', 'hi', 0, 1000, $3)`,
            [turn, sid, at, user],
          );
          await db.query(
            `insert into assessments (id, turn_id, session_id, user_id, engine_version, status) values ($1, $2, $3, $4, 'e', 'done')`,
            [asid, turn, sid, user],
          );
          await db.query(
            `insert into disputes (id, user_id, kind, assessment_id, turn_id, reason) values ($1, $2, 'score', $3, $4, 'other')`,
            [newId(), user, asid, turn],
          );
        }
      }
    };
    await addArm(`canary:${rel}`, 320, opts.disputedCanary);
    await addArm("stable", 600, 30);
    return rel;
  }

  it("rolls back a worse canary, tells ops and records it", async () => {
    tc = await makeCore();
    const rel = await seed(tc, { disputedCanary: 80, startedDaysAgo: 1 });
    const out = await runCanaryGuard({
      db: tc.core.db,
      notifier: tc.notifier,
      now: () => tc!.clock.now,
      alertEmail: "ops@example.com",
    });
    expect(out.results).toEqual([expect.objectContaining({ action: "rolled_back", breaches: ["dispute"] })]);
    const row = await tc.core.db.query<{ status: string }>("select status from releases where id = $1", [
      rel,
    ]);
    expect(row.rows[0]?.status).toBe("rolled_back");
    const a = await tc.core.db.query<{ reason: string; actor_role: string }>(
      "select reason, actor_role from audit_log where target = $1",
      [`release:${rel}`],
    );
    expect(a.rows[0]?.actor_role).toBe("system");
    expect(a.rows[0]?.reason).toMatch(/^canary_guard: dispute/);
    expect(tc.notifier.emails.map((e) => e.subject)).toEqual(["Release rolled back: prompt:everyday_chat 2"]);
    const m = await tc.core.db.query("select arm from release_metrics where release_id = $1 order by arm", [
      rel,
    ]);
    expect(m.rows.map((r) => (r as { arm: string }).arm)).toEqual(["canary", "stable"]);
    // A second look acts no more.
    const again = await runCanaryGuard({ db: tc.core.db, notifier: tc.notifier, now: () => tc!.clock.now });
    expect(again.releases).toBe(0);
  });

  it("promotes a clean canary after 7 days and moves the stable prompt", async () => {
    tc = await makeCore();
    const rel = await seed(tc, { disputedCanary: 16, startedDaysAgo: 8 });
    const out = await runCanaryGuard({ db: tc.core.db, notifier: tc.notifier, now: () => tc!.clock.now });
    expect(out.results).toEqual([expect.objectContaining({ action: "promoted" })]);
    const cfg = await tc.core.db.query<{ value: { prompt_version: number } }>(
      "select value from app_config where key = 'runtime:everyday'",
    );
    expect(cfg.rows[0]?.value.prompt_version).toBe(2);
    const ev = await tc.core.db.query("select event from outbox where aggregate_id = $1", [rel]);
    expect(ev.rows.map((r) => (r as { event: string }).event)).toContain("release.promoted");
  });

  it("waits while a clean canary is young", async () => {
    tc = await makeCore();
    await seed(tc, { disputedCanary: 16, startedDaysAgo: 2 });
    const out = await runCanaryGuard({ db: tc.core.db, notifier: tc.notifier, now: () => tc!.clock.now });
    expect(out.results).toEqual([expect.objectContaining({ action: "none" })]);
  });
});

describe("lesson ratings", () => {
  it("lets a learner rate their own ended lesson, once, and change their mind", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "everyday" })
      .expect(201);
    const sid = created.body.session.id as string;
    await request(tc.app)
      .put(`/v1/sessions/${sid}/rating`)
      .set(learner.auth)
      .send({ helpful: true })
      .expect(409);
    await tc.core.db.query("update sessions set status = 'ended' where id = $1", [sid]);
    await request(tc.app)
      .put(`/v1/sessions/${sid}/rating`)
      .set(learner.auth)
      .send({ helpful: true })
      .expect(200);
    await request(tc.app)
      .put(`/v1/sessions/${sid}/rating`)
      .set(learner.auth)
      .send({ helpful: false })
      .expect(200);
    const other = await adultLearner(tc);
    await request(tc.app)
      .put(`/v1/sessions/${sid}/rating`)
      .set(other.auth)
      .send({ helpful: true })
      .expect(404);
    const r = await tc.core.db.query<{ helpful: boolean }>(
      "select helpful from session_ratings where session_id = $1",
      [sid],
    );
    expect(r.rows).toEqual([{ helpful: false }]);
  });
});
