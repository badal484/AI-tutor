import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one } from "../src/db/db.js";
import { migrate, MIGRATIONS_DIR } from "../src/db/migrate.js";
import { PgliteDb } from "../src/db/pglite.js";
import { MemoryRateLimiter } from "../src/http/rateLimit.js";
import { signServiceToken, verifyServiceToken } from "../src/http/serviceToken.js";
import { makeUserAuth, requireRecentMfa, type UserPrincipal } from "../src/http/userAuth.js";
import { ConfigRegistry, applyRelease, inCanary, pickRegion } from "../src/modules/config/registry.js";
import { DEFAULT_RUNTIME } from "../src/modules/config/runtime.js";
import { FormatPlanner } from "../src/modules/content/planner.js";
import { seedContent } from "../src/modules/content/repo.js";
import { countStreak } from "../src/modules/reports/service.js";
import { isStale } from "../src/modules/sessions/service.js";
import { isAdult } from "../src/modules/users/service.js";
import { cefrFromBand } from "../src/workflows/assessment.js";
import { cronMatches } from "../src/platform/cron.js";
import { OutboxDispatcher } from "../src/platform/dispatcher.js";
import { InlineQueue, type WorkflowDef } from "../src/platform/jobs.js";
import { emit } from "../src/platform/outbox.js";
import { JWT_SECRET, userToken } from "./core-helpers.js";

let db: PgliteDb;
beforeAll(async () => {
  db = await PgliteDb.open();
  await migrate(db, MIGRATIONS_DIR);
  await seedContent(db);
});
afterAll(async () => db.close());

describe("migrations", () => {
  it("rolls a failed migration back whole and leaves the connection usable", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await writeFile(
      join(dir, "9999_broken.sql"),
      "create table half_made (id int);\nselect * from no_such_table;",
    );
    await expect(migrate(db, dir)).rejects.toThrow();
    const made = await db.query("select 1 from pg_class where relname = 'half_made'");
    expect(made.rows).toEqual([]);
    const rec = await db.query("select 1 from schema_migrations where name = '9999_broken.sql'");
    expect(rec.rows).toEqual([]);
    expect((await db.query<{ one: number }>("select 1 as one")).rows[0]?.one).toBe(1);
  });

  it("is idempotent and creates monthly partitions ahead", async () => {
    expect(await migrate(db, MIGRATIONS_DIR)).toEqual([]);
    const parts = await db.query<{ relname: string }>(
      "select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid join pg_class p on p.oid = i.inhparent where p.relname = 'turns' order by 1",
    );
    expect(parts.rows.length).toBeGreaterThanOrEqual(3);
    expect(parts.rows.map((r) => r.relname)).toContain("turns_default");
  });

  it("allows only one open session per user", async () => {
    const uid = "0193a000-0000-7000-8000-0000000000aa";
    await db.query("insert into users (id) values ($1)", [uid]);
    const ins = (id: string) =>
      db.query(
        "insert into sessions (id, user_id, mode, status, region, agent_name, livekit_room, runtime_config) values ($1,$2,'everyday','created','ap-south','a','r','{}')",
        [id, uid],
      );
    await ins("0193a000-0000-7000-8000-0000000000b1");
    await expect(ins("0193a000-0000-7000-8000-0000000000b2")).rejects.toThrow();
  });
});

describe("jobs and the outbox", () => {
  it("skips a second run of a workflow whose key already succeeded, and marks the event done", async () => {
    let runs = 0;
    const def: WorkflowDef = {
      name: "t_once",
      idemKey: (i) => String(i.k),
      retries: 0,
      timeoutSeconds: 10,
      run: async () => ++runs,
    };
    const queue = new InlineQueue(db, [def], { mode: "deferred" });
    const dispatcher = new OutboxDispatcher(db, queue, {
      "memory.updated": (row) => [{ workflow: "t_once", input: row.payload }],
    });
    const id1 = await emit(db, "memory.updated", null, { k: "a" });
    await emit(db, "memory.updated", null, { k: "a" });
    await dispatcher.tick();
    await queue.drain();
    expect(runs).toBe(1);
    const r = await one<{ result_at: Date | null }>(db, "select result_at from outbox where id = $1", [id1]);
    expect(r!.result_at).not.toBeNull();
  });

  it("retries a failing workflow, then records the failure", async () => {
    let calls = 0;
    const def: WorkflowDef = {
      name: "t_flaky",
      idemKey: () => "x",
      retries: 2,
      timeoutSeconds: 10,
      run: async () => {
        calls++;
        throw new Error("boom");
      },
    };
    const queue = new InlineQueue(db, [def], { mode: "deferred", sleep: async () => undefined });
    await queue.execute("t_flaky", {});
    expect(calls).toBe(3);
    const r = await one<{ status: string; error: string }>(
      db,
      "select status, error from job_runs where workflow = 't_flaky'",
    );
    expect(r).toEqual({ status: "failed", error: "boom" });
  });

  it("backs off an event whose enqueue fails", async () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const broken = { enqueue: async () => Promise.reject(new Error("engine down")) };
    const dispatcher = new OutboxDispatcher(
      db,
      broken,
      { "release.approved": () => [{ workflow: "x", input: {} }] },
      () => now,
    );
    const id = await emit(db, "release.approved", null, {}, { availableAt: now });
    await dispatcher.tick();
    const r = await one<{ attempts: number; available_at: Date; dispatched_at: Date | null }>(
      db,
      "select attempts, available_at, dispatched_at from outbox where id = $1",
      [id],
    );
    expect(r!.attempts).toBe(1);
    expect(r!.dispatched_at).toBeNull();
    expect(new Date(r!.available_at).getTime() - now.getTime()).toBe(10_000);
  });
});

describe("config registry", () => {
  it("assigns the canary by user, the same way every time", () => {
    const rel = { salt: "s1", canary_pct: 10 };
    const users = Array.from({ length: 2000 }, (_, i) => `user-${i}`);
    const share = users.filter((u) => inCanary(u, rel)).length / users.length;
    expect(share).toBeGreaterThan(0.07);
    expect(share).toBeLessThan(0.13);
    expect(users.map((u) => inCanary(u, rel))).toEqual(users.map((u) => inCanary(u, rel)));
  });

  it("applies a prompt release and the kill switches", async () => {
    const cfg = applyRelease(
      DEFAULT_RUNTIME.ielts_coach,
      {
        id: "r1",
        kind: "prompt",
        target: "prompt:tutor_live",
        from_version: "1",
        to_version: "2",
        status: "canary",
        canary_pct: 100,
        salt: "x",
      },
      "ielts_coach",
    );
    expect(cfg).toMatchObject({ prompt_version: 2, release_variant: "canary:r1" });
    await db.query(
      `insert into feature_flags (key, rule) values ('kill:llm:gemini', '{"on": true}'), ('kill:stt:flux', '{"on": true}')`,
    );
    const reg = new ConfigRegistry(db);
    const live = await reg.resolve("u1", "ielts_coach");
    expect(live).toMatchObject({ llm_primary: "gpt-4o-mini", stt: "deepgram:nova-3", eager_eot: false });
  });

  it("applies a lesson-type release to that lesson type only", () => {
    const rel = {
      id: "r2",
      kind: "policy" as const,
      target: "policy:correction:everyday",
      from_version: "{}",
      to_version: '{"explicit_min_severity":3}',
      status: "canary",
      canary_pct: 100,
      salt: "x",
    };
    expect(applyRelease(DEFAULT_RUNTIME.everyday, rel, "everyday").correction_policy).toMatchObject({
      explicit_min_severity: 3,
    });
    expect(applyRelease(DEFAULT_RUNTIME.ielts_coach, rel, "ielts_coach")).toBe(DEFAULT_RUNTIME.ielts_coach);
    const all = { ...rel, target: "policy:correction" };
    expect(applyRelease(DEFAULT_RUNTIME.ielts_coach, all, "ielts_coach").correction_policy).toMatchObject({
      explicit_min_severity: 3,
    });
  });

  it("picks the region for the learner's country, or the default", () => {
    const regions = [
      { region: "ap-south", agent_name: "tutor-ap-south", countries: ["*"] },
      { region: "us-east", agent_name: "tutor-us-east", countries: ["US", "CA"] },
    ];
    expect(pickRegion(regions, "us").agent_name).toBe("tutor-us-east");
    expect(pickRegion(regions, "IN").agent_name).toBe("tutor-ap-south");
    expect(pickRegion(regions, null).agent_name).toBe("tutor-ap-south");
  });
});

describe("lesson planner", () => {
  it("builds an IELTS mock: two Part 1 topics, one cue card, Part 3 on the cue card's topic", async () => {
    const plan = await new FormatPlanner().plan(db, "u1", "ielts_mock", { seed: "fixed" });
    const parts = plan.questions.map((q) => q.part);
    expect(parts.filter((p) => p === 2)).toHaveLength(1);
    expect(parts.filter((p) => p === 1).length).toBeGreaterThanOrEqual(4);
    const cue = plan.questions.find((q) => q.part === 2)!;
    expect(cue.cue?.length).toBeGreaterThan(2);
    expect(plan.questions.filter((q) => q.part === 3).every((q) => q.topic === cue.topic)).toBe(true);
    expect(await new FormatPlanner().plan(db, "u1", "ielts_mock", { seed: "fixed" })).toEqual(plan);
  });

  it("starts an interview with the introduction and puts the long turn last in placement", async () => {
    const iv = await new FormatPlanner().plan(db, "u1", "interview", { seed: "a" });
    expect(iv.questions[0]!.topic).toBe("introduction");
    const pl = await new FormatPlanner().plan(db, "u1", "placement");
    expect(pl.questions.at(-1)!.cue).not.toBeNull();
    expect(pl.minutes).toBe(5);
  });
});

describe("tokens and auth", () => {
  it("signs and checks the agent's service token", () => {
    const t = signServiceToken("secret-0123456789", { sid: "s1", epoch: 3 }, 300, 1000);
    expect(verifyServiceToken("secret-0123456789", t, 1100)).toMatchObject({ sid: "s1", epoch: 3 });
    expect(() => verifyServiceToken("secret-0123456789", t, 1400)).toThrow(/expired/);
    expect(() => verifyServiceToken("other-secret-000000", t, 1100)).toThrow(/signature/);
  });

  it("requires two-factor sign-in for staff routes", async () => {
    const auth = makeUserAuth({ jwtSecret: JWT_SECRET, audience: "authenticated" }, async (id) =>
      id.endsWith("1") ? "admin" : "student",
    );
    const app = express();
    app.get("/admin", auth.requireRole("admin"), (_req, res) => void res.json({ ok: true }));
    app.use(
      (
        err: { status?: number; code?: string },
        _req: express.Request,
        res: express.Response,
        _n: express.NextFunction,
      ) => {
        res.status(err.status ?? 500).json({ code: err.code });
      },
    );
    const admin1 = await userToken("00000000-0000-7000-8000-000000000001");
    const admin2 = await userToken("00000000-0000-7000-8000-000000000001", { aal: "aal2" });
    const student = await userToken("00000000-0000-7000-8000-000000000002", { aal: "aal2" });
    expect((await request(app).get("/admin").set("authorization", `Bearer ${admin1}`)).body.code).toBe(
      "mfa_required",
    );
    await request(app).get("/admin").set("authorization", `Bearer ${admin2}`).expect(200);
    expect((await request(app).get("/admin").set("authorization", `Bearer ${student}`)).body.code).toBe(
      "forbidden",
    );
  });

  it("asks for a fresh second factor for high-risk actions", () => {
    const u = { aal: "aal2", mfaAt: 1000 } as UserPrincipal;
    expect(() => requireRecentMfa(u, 600, 1500)).not.toThrow();
    expect(() => requireRecentMfa(u, 600, 2000)).toThrow(/second factor/);
  });

  it("limits request bursts per key", () => {
    let t = 0;
    const rl = new MemoryRateLimiter(2, 1, () => t);
    expect([rl.take("a"), rl.take("a"), rl.take("a"), rl.take("b")]).toEqual([true, true, false, true]);
    t = 1000;
    expect(rl.take("a")).toBe(true);
  });
});

describe("small rules", () => {
  it("matches UTC cron expressions", () => {
    const d = new Date("2026-12-12T20:30:00Z");
    expect(cronMatches("30 20 * * *", d)).toBe(true);
    expect(cronMatches("*/5 * * * *", d)).toBe(true);
    expect(cronMatches("*/7 * * * *", d)).toBe(false);
    expect(cronMatches("0 9-17 * * 1-5", new Date("2026-12-14T10:00:00Z"))).toBe(true);
    expect(() => cronMatches("* * *", d)).toThrow();
  });

  it("counts a streak that survives until the learner's day is over", () => {
    expect(countStreak(["2026-12-12", "2026-12-11", "2026-12-10", "2026-12-08"], "2026-12-12")).toBe(3);
    expect(countStreak(["2026-12-11", "2026-12-10"], "2026-12-12")).toBe(2);
    expect(countStreak(["2026-12-10"], "2026-12-12")).toBe(0);
    expect(countStreak([], "2026-12-12")).toBe(0);
  });

  it("treats a session as stale per the edge-case rules", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    expect(
      isStale(
        { status: "created", created_at: ago(119_000), started_at: null, last_heartbeat_at: null },
        now,
      ),
    ).toBe(false);
    expect(
      isStale(
        { status: "created", created_at: ago(121_000), started_at: null, last_heartbeat_at: null },
        now,
      ),
    ).toBe(true);
    expect(
      isStale(
        {
          status: "live",
          created_at: ago(600_000),
          started_at: ago(500_000),
          last_heartbeat_at: ago(30_000),
        },
        now,
      ),
    ).toBe(false);
    expect(
      isStale(
        {
          status: "live",
          created_at: ago(600_000),
          started_at: ago(500_000),
          last_heartbeat_at: ago(50_000),
        },
        now,
      ),
    ).toBe(true);
  });

  it("only counts a learner as adult when even a late birthday makes them 18", () => {
    const now = new Date("2026-12-12T00:00:00Z");
    expect(isAdult(2007, now)).toBe(true);
    expect(isAdult(2008, now)).toBe(false);
  });

  it("maps IELTS bands to CEFR levels", () => {
    expect([3, 4.5, 6, 7, 8.5].map(cefrFromBand)).toEqual(["A2", "B1", "B2", "C1", "C2"]);
  });
});

describe("production without LiveKit keys", () => {
  it("refuses live sessions and webhooks instead of faking them", async () => {
    const { buildLiveKit } = await import("../src/core.js");
    const { loadEnv } = await import("../src/config/env.js");
    const lk = buildLiveKit(loadEnv({ NODE_ENV: "production", ADMIN_TOKEN: "a".repeat(32) }));
    expect(lk.id).toBe("disabled");
    await expect(lk.joinToken({} as never)).rejects.toMatchObject({ status: 503 });
    await expect(lk.receiveWebhook("{}", "fake-livekit")).rejects.toMatchObject({ status: 401 });
  });
});
