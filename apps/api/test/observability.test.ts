import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newId } from "../src/lib/ids.js";
import { setErrorReporter, scrubEvent, type ErrorTags } from "../src/platform/errors.js";
import { emit } from "../src/platform/outbox.js";
import { readDbSnapshot, registry, scrapeAllowed } from "../src/platform/metrics.js";
import { STRIPE_ENV } from "./billing-helpers.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  setErrorReporter(null);
  await tc?.cleanup();
  tc = undefined;
});

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/** The value of one series of a metric, or 0 when it has none yet. */
async function value(name: string, labels: Record<string, string> = {}): Promise<number> {
  const m = registry.getSingleMetric(name);
  if (!m) throw new Error(`no metric ${name}`);
  const data = await m.get();
  const match = data.values.filter((v) =>
    Object.entries(labels).every(([k, want]) => String((v.labels as Record<string, unknown>)[k]) === want),
  );
  return match.reduce((s, v) => s + v.value, 0);
}

describe("the /metrics endpoint", () => {
  it("is open in development, needs the token when one is set, and is off in production without one", () => {
    expect(scrapeAllowed(undefined, undefined, "development")).toBe("ok");
    expect(scrapeAllowed(undefined, undefined, "production")).toBe("off");
    expect(scrapeAllowed(undefined, "s3cret-token", "production")).toBe("unauthorized");
    expect(scrapeAllowed("Bearer wrong-token", "s3cret-token", "production")).toBe("unauthorized");
    expect(scrapeAllowed("Bearer s3cret-token", "s3cret-token", "production")).toBe("ok");
  });

  it("serves Prometheus text with the database gauges, behind the scrape token", async () => {
    tc = await makeCore({ env: { METRICS_TOKEN: "scrape-token-123" } });
    await request(tc.app).get("/metrics").expect(401);
    await request(tc.app).get("/metrics").set(bearer("nope")).expect(401);
    const res = await request(tc.app).get("/metrics").set(bearer("scrape-token-123")).expect(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    for (const name of [
      "outbox_undispatched",
      "outbox_oldest_undispatched_seconds",
      "score_pending_total",
      "user_month_cost_ratio_max",
      "http_request_duration_seconds",
      "tutor_first_audio_ms",
      "ai_cost_usd_total",
    ]) {
      expect(res.text).toContain(`# TYPE ${name}`);
    }
  });

  it("is a 404 in production when no token is set", async () => {
    tc = await makeCore({ env: { NODE_ENV: "production" } });
    await request(tc.app).get("/metrics").expect(404);
  });
});

describe("what the API measures", () => {
  it("records each tutor turn's hops by mode, and times requests by route template, not by id", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const s = await request(tc.app).post("/v1/sessions").set(learner.auth).send({ mode: "ielts_coach" });
    expect(s.status).toBe(201);
    const sid = s.body.session.id as string;
    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set(bearer(agentToken(sid, null)))
      .expect(200);
    const auth = bearer(agentToken(sid, boot.body.epoch as number));
    const before = await value("tutor_turns_total", { mode: "ielts_coach", interrupted: "yes" });
    await request(tc.app)
      .post(`/internal/sessions/${sid}/turns`)
      .set(auth)
      .send({
        idx: 0,
        speaker: "tutor",
        text: "Let's start with your hometown.",
        start_ms: 0,
        end_ms: 2000,
        interrupted: true,
        latency: { eot_ms: 300, llm_ttft_ms: 350, tts_ttfb_ms: 200, e2e_ms: 850 },
      })
      .expect(201);
    expect(await value("tutor_turns_total", { mode: "ielts_coach", interrupted: "yes" })).toBe(before + 1);

    const text = await registry.metrics();
    const e2e = text
      .split("\n")
      .find((l) => l.startsWith("tutor_first_audio_ms_count{") && l.includes('hop="e2e"'));
    expect(e2e).toContain('mode="ielts_coach"');
    expect(e2e).toContain('variant="stable"');
    expect(Number(e2e?.split(" ").pop())).toBeGreaterThanOrEqual(1);
    const under900 = text
      .split("\n")
      .find(
        (l) =>
          l.startsWith("tutor_first_audio_ms_bucket{") && l.includes('hop="e2e"') && l.includes('le="900"'),
      );
    expect(Number(under900?.split(" ").pop())).toBeGreaterThanOrEqual(1);

    expect(text).toContain('route="/internal/sessions/:id/turns"');
    expect(text).not.toContain(sid);
  });

  it("counts the agent's health signals and rejects ones it doesn't know", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const s = await request(tc.app).post("/v1/sessions").set(learner.auth).send({ mode: "everyday" });
    const sid = s.body.session.id as string;
    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set(bearer(agentToken(sid, null)))
      .expect(200);
    const auth = bearer(agentToken(sid, boot.body.epoch as number));
    const cut = { mode: "everyday", cefr: "B1", variant: "stable" };
    const before = await value("tutor_turn_cutoff_total", cut);
    const send = (body: object) =>
      request(tc!.app).post(`/internal/sessions/${sid}/signals`).set(auth).send(body);
    await send({ kind: "turn_cutoff", cefr: "B1" }).expect(202);
    await send({ kind: "turn_cutoff", cefr: "B1+" }).expect(202); // counted as unknown
    await send({ kind: "fallback", adapter: "stt", provider: "deepgram.STT" }).expect(202);
    await send({ kind: "provider_error", provider: "google.LLM", error_kind: "llm_error" }).expect(202);
    await send({ kind: "provider_error", provider: "has spaces in it", error_kind: "x" }).expect(422);
    await send({ kind: "something_else" }).expect(422);
    expect(await value("tutor_turn_cutoff_total", cut)).toBe(before + 1);
    expect(
      await value("tutor_turn_cutoff_total", { mode: "everyday", cefr: "unknown" }),
    ).toBeGreaterThanOrEqual(1);
    expect(await value("provider_fallback_total", { adapter: "stt" })).toBeGreaterThanOrEqual(1);
    expect(
      await value("provider_errors_total", { provider: "google.LLM", kind: "llm_error" }),
    ).toBeGreaterThanOrEqual(1);
    // Only the agent holding this session's token can send them.
    await request(tc.app).post(`/internal/sessions/${sid}/signals`).send({ kind: "turn_cutoff" }).expect(401);

    const snap = await readDbSnapshot({ db: tc.core.db, fxToUsd: async () => ({}) });
    expect(snap.roomsLive).toEqual([{ agent: "tutor-ap-south", count: 1 }]);
  });

  it("counts provider cost by plan when the usage ledger is written", async () => {
    tc = await makeCore();
    const userId = newId();
    await tc.core.users.ensure(userId, "cost@example.com");
    const before = await value("ai_cost_usd_total", { provider: "gemini", kind: "llm_in_tok", plan: "free" });
    const wrote = await tc.core.usage.record(tc.core.db, {
      userId,
      kind: "llm_in_tok",
      quantity: 10_000,
      unitCostUsd: 0.0000003,
      provider: "gemini",
      idemKey: "cost-test-1",
    });
    expect(wrote).toBe(true);
    const after = await value("ai_cost_usd_total", { provider: "gemini", kind: "llm_in_tok", plan: "free" });
    expect(after - before).toBeCloseTo(0.003, 6);
    // A repeat of the same idempotency key writes nothing and counts nothing.
    await tc.core.usage.record(tc.core.db, {
      userId,
      kind: "llm_in_tok",
      quantity: 10_000,
      unitCostUsd: 0.0000003,
      provider: "gemini",
      idemKey: "cost-test-1",
    });
    expect(await value("ai_cost_usd_total", { provider: "gemini", kind: "llm_in_tok", plan: "free" })).toBe(
      after,
    );

    const snap = await readDbSnapshot({ db: tc.core.db, fxToUsd: async () => ({ USD: 1, INR: 0.012 }) });
    // Free has no price, so the ratio is against $1: $0.003 is 0.003.
    expect(snap.costRatio.find((c) => c.plan === "free")?.ratio).toBeCloseTo(0.003, 6);
  });

  it("reads the outbox backlog and late scores from the database", async () => {
    tc = await makeCore();
    const now = new Date();
    await emit(tc.core.db, "turn.completed", "s-1", { session_id: "s-1" });
    await tc.core.db.query("update outbox set created_at = $1 where dispatched_at is null", [
      new Date(now.getTime() - 300_000),
    ]);
    const snap = await readDbSnapshot({ db: tc.core.db, fxToUsd: async () => ({}), now: () => now });
    expect(snap.outboxUndispatched).toBeGreaterThanOrEqual(1);
    expect(snap.outboxOldestS).toBeGreaterThanOrEqual(299);
    expect(snap.scorePending).toBe(0);
  });

  it("counts a late answer once even when it has a row per engine run", async () => {
    tc = await makeCore();
    const now = new Date();
    const old = new Date(now.getTime() - 3_600_000);
    const [turn, sid, user] = [newId(), newId(), newId()];
    for (const engine of ["e1", "e2"]) {
      await tc.core.db.query(
        `insert into assessments (id, turn_id, session_id, user_id, engine_version, status, created_at)
         values ($1, $2, $3, $4, $5, 'pending', $6)`,
        [newId(), turn, sid, user, engine, old],
      );
    }
    const snap = await readDbSnapshot({ db: tc.core.db, fxToUsd: async () => ({}), now: () => now });
    expect(snap.scorePending).toBe(1);
    expect(snap.answers24h).toBe(1);
  });

  it("counts a payment webhook whose signature fails", async () => {
    tc = await makeCore({ env: STRIPE_ENV });
    const before = await value("webhook_failures_total", { provider: "stripe", stage: "verify" });
    const res = await request(tc.app)
      .post("/webhooks/stripe")
      .set("content-type", "application/json")
      .set("stripe-signature", "t=1,v1=deadbeef")
      .send('{"id":"evt_1","type":"invoice.paid"}');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await value("webhook_failures_total", { provider: "stripe", stage: "verify" })).toBe(before + 1);
  });
});

describe("error reports", () => {
  it("sends an unexpected error with request, session and hashed user ids, and the learner gets a plain 500", async () => {
    tc = await makeCore();
    const seen: { err: unknown; tags?: ErrorTags }[] = [];
    setErrorReporter({ capture: (err, tags) => seen.push({ err, tags }), flush: async () => undefined });
    const learner = await adultLearner(tc);
    vi.spyOn(tc.core.users, "me").mockRejectedValueOnce(new Error("database went away"));
    const res = await request(tc.app)
      .get("/v1/me")
      .set(learner.auth)
      .set("x-request-id", "req-abc")
      .expect(500);
    expect(res.body.error.code).toBe("internal");
    expect(res.body.error.message).not.toContain("database");
    expect(seen).toHaveLength(1);
    expect((seen[0]!.err as Error).message).toBe("database went away");
    expect(seen[0]!.tags).toMatchObject({ request_id: "req-abc", route: "GET /v1/me" });
    const hash = String(seen[0]!.tags?.user_id_hash);
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(seen[0]!.tags)).not.toContain(learner.id);
  });

  it("strips bodies, headers, cookies, query strings, emails and IP addresses before sending", () => {
    const out = scrubEvent({
      message: "could not email asha.k@example.com",
      request: {
        url: "https://api.example.com/v1/me?token=abc",
        method: "POST",
        data: { text: "my answer" },
        headers: { authorization: "Bearer x" },
        cookies: { sb: "y" },
        query_string: "token=abc",
      },
      user: { id: "3f2a9c1b0d4e", email: "asha.k@example.com", ip_address: "1.2.3.4" },
      extra: { body: "secret", kept: 1 },
      breadcrumbs: [
        {
          category: "http",
          data: { url: "https://x.test/a?b=c", method: "GET", status_code: 200, body: "z" },
        },
      ],
    });
    expect(out.request).toEqual({ method: "POST", url: "https://api.example.com/v1/me" });
    expect(out.user).toEqual({ id: "3f2a9c1b0d4e" });
    expect(out.message).toBe("could not email [email]");
    expect(out.extra).toEqual({ kept: 1 });
    expect(out.breadcrumbs?.[0]?.data).toEqual({ url: "https://x.test/a", method: "GET", status_code: 200 });
  });
});
