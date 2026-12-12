import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { GeminiEmbedder, GeminiJsonLlm } from "../src/modules/assessment/providers/llm.js";
import { DEFAULT_UNIT_COSTS_USD, lookupUnitCost, normalizeProvider } from "../src/modules/usage/prices.js";
import { metered } from "../src/modules/usage/service.js";
import { registry } from "../src/platform/metrics.js";
import { collectUsage, sumUses, type MeteredUse } from "../src/platform/usage-meter.js";
import { rollupCosts } from "../src/workflows/maintenance.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";
import { toneWav } from "./helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

type Row = {
  kind: string;
  quantity: string;
  unit_cost_usd: string | null;
  provider: string | null;
  reason: string | null;
};
const ledger = async (t: TestCore, sessionId: string) =>
  (
    await t.core.db.query<Row>(
      "select kind, quantity::text, unit_cost_usd::text, provider, reason from usage_ledger where session_id = $1 order by kind, reason",
      [sessionId],
    )
  ).rows;

describe("the price table", () => {
  it("picks the most specific price and understands the agent's provider names", () => {
    const t = { ...DEFAULT_UNIT_COSTS_USD, "google:gemini-2.5-flash-lite:llm_in_tok": 0.1e-6 };
    expect(lookupUnitCost(t, "Google", "gemini-2.5-flash-lite", "llm_in_tok")).toBe(0.1e-6);
    expect(lookupUnitCost(t, "gemini", "gemini-2.5-flash", "llm_in_tok")).toBe(0.3e-6);
    expect(lookupUnitCost(t, "google", "gemini-3-pro", "llm_out_tok")).toBe(2.5e-6);
    expect(lookupUnitCost(t, "deepgram.STT", "flux-general-en", "stt_s")).toBeCloseTo(0.0077 / 60);
    expect(lookupUnitCost(t, "azure-pa", "en-US", "assess_s")).toBeCloseTo(1 / 3600);
    expect(lookupUnitCost(t, "mystery", "x", "llm_in_tok")).toBeNull();
    expect(normalizeProvider("Deepgram")).toBe("deepgram");
  });

  it("adds up uses and collects them only inside a collector", async () => {
    const uses: MeteredUse[] = [];
    const llm = new GeminiJsonLlm("key", "gemini-2.5-flash");
    (llm as unknown as { client: unknown }).client = {
      models: {
        generateContent: async () => ({
          text: "{}",
          usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30 },
        }),
      },
    };
    await llm.generateJson({ system: "s", user: "u", schemaName: "x", jsonSchema: {} }); // not collected
    await collectUsage(uses, async () => {
      await llm.generateJson({ system: "s", user: "u", schemaName: "x", jsonSchema: {} });
      await llm.generateJson({ system: "s", user: "u", schemaName: "x", jsonSchema: {} });
    });
    expect(sumUses(uses)).toEqual([
      { kind: "llm_in_tok", provider: "google", model: "gemini-2.5-flash", quantity: 240 },
      { kind: "llm_out_tok", provider: "google", model: "gemini-2.5-flash", quantity: 60 },
    ]);
  });
});

describe("what a lesson costs", () => {
  it("writes the agent's usage once per batch, prices it, and prices voice seconds", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "everyday" })
      .expect(201);
    const sid = created.body.session.id as string;
    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set({ authorization: `Bearer ${agentToken(sid, null)}` })
      .expect(200);
    const auth = { authorization: `Bearer ${agentToken(sid, boot.body.epoch as number)}` };
    const batch = {
      batch: 1,
      items: [
        { kind: "llm_in_tok", provider: "google", model: "gemini-2.5-flash", quantity: 1000 },
        { kind: "stt_s", provider: "deepgram", model: "flux-general-en", quantity: 15 },
      ],
    };
    tc.clock.advance(15_000);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(auth)
      .send({ hb_seq: 1, billable_s: 15, usage: batch })
      .expect(200);
    tc.clock.advance(15_000);
    // The agent never heard back, so it sends batch 1 again with the next heartbeat.
    await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set(auth)
      .send({ hb_seq: 2, billable_s: 30, usage: batch })
      .expect(200);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(auth)
      .send({
        reason: "completed",
        billable_s: 31,
        usage: [
          {
            batch: 2,
            items: [{ kind: "tts_chars", provider: "deepgram", model: "aura-2-thalia-en", quantity: 400 }],
          },
        ],
      })
      .expect(200);
    const rows = await ledger(tc, sid);
    const live = rows.filter((r) => r.reason === "live_lesson");
    expect(live.map((r) => [r.kind, Number(r.quantity)])).toEqual([
      ["llm_in_tok", 1000],
      ["stt_s", 15],
      ["tts_chars", 400],
    ]);
    expect(Number(live[0]!.unit_cost_usd)).toBeCloseTo(0.3e-6);
    const voice = rows.filter((r) => r.kind === "voice_s");
    expect(voice.reduce((n, r) => n + Number(r.quantity), 0)).toBe(31);
    expect(voice.every((r) => r.provider === "livekit" && Number(r.unit_cost_usd) > 0)).toBe(true);
    const metric = await registry.getSingleMetricAsString("ai_cost_usd_total");
    expect(metric).toContain('provider="deepgram",kind="stt_s"');
  });

  it("rejects usage it can't read", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "everyday" })
      .expect(201);
    const sid = created.body.session.id as string;
    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set({ authorization: `Bearer ${agentToken(sid, null)}` })
      .expect(200);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/heartbeat`)
      .set({ authorization: `Bearer ${agentToken(sid, boot.body.epoch as number)}` })
      .send({
        hb_seq: 1,
        billable_s: 1,
        usage: { batch: 1, items: [{ kind: "voice_s", provider: "x", model: "", quantity: 1 }] },
      })
      .expect(422);
  });

  it("writes what scoring an answer used, and rolls the day up by plan", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "ielts_coach" })
      .expect(201);
    const sid = created.body.session.id as string;
    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set({ authorization: `Bearer ${agentToken(sid, null)}` })
      .expect(200);
    const auth = { authorization: `Bearer ${agentToken(sid, boot.body.epoch as number)}` };
    const up = await request(tc.app)
      .post(`/internal/sessions/${sid}/turns/0/audio`)
      .set(auth)
      .set("content-type", "audio/wav")
      .send(toneWav(30))
      .expect(201);
    await request(tc.app)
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
    await tc.settle();
    const scoring = (await ledger(tc, sid)).filter((r) => r.reason === "score_answer");
    expect(scoring.map((r) => [r.kind, r.provider, Number(r.quantity)])).toEqual([
      ["assess_s", "fake-pa", 30],
      ["stt_s", "fake-stt", 30],
    ]);
    // A provider the price table doesn't know is still counted, with no cost.
    expect(scoring.every((r) => r.unit_cost_usd === null)).toBe(true);

    await tc.core.db.query(
      `insert into usage_ledger (id, user_id, session_id, kind, quantity, unit_cost_usd, provider, model, idem_key, at)
       values (gen_random_uuid(), $1, $2, 'llm_out_tok', 2000, 0.0000025, 'google', 'gemini-2.5-flash', 'x1', $3)`,
      [learner.id, sid, tc.clock.now],
    );
    tc.clock.advance(86_400_000);
    await rollupCosts(tc.core.db, tc.clock.now);
    await rollupCosts(tc.core.db, tc.clock.now); // running it again replaces the totals
    const days = await tc.core.db.query<{ plan_code: string; quantity: string; cost_usd: string }>(
      "select plan_code, quantity::text, cost_usd::text from cost_daily where provider = 'google' and kind = 'llm_out_tok' order by plan_code",
    );
    expect(days.rows.map((r) => [r.plan_code, Number(r.quantity), Number(r.cost_usd)])).toEqual([
      ["all", 2000, 0.005],
      ["free", 2000, 0.005],
    ]);
  });

  it("writes a usage batch once even when two copies arrive at different moments", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const uses: MeteredUse[] = [
      { kind: "llm_in_tok", provider: "google", model: "gemini-2.5-flash", quantity: 10 },
    ];
    const who = { userId: learner.id, reason: "dup" };
    const [a, b] = await Promise.all([
      tc.core.usage.recordUses(tc.core.db, who, "run-1", uses),
      tc.core.usage.recordUses(tc.core.db, who, "run-1", uses),
    ]);
    tc.clock.advance(60_000);
    const c = await tc.core.usage.recordUses(tc.core.db, who, "run-1", uses);
    expect(a + b + c).toBe(1);
    const r = await tc.core.db.query("select 1 from usage_ledger where reason = 'dup'");
    expect(r.rows).toHaveLength(1);
  });

  it("meters the embeddings used to check an answer is on topic", async () => {
    const emb = new GeminiEmbedder("key", "gemini-embedding-001");
    (emb as unknown as { client: unknown }).client = {
      models: { embedContent: async () => ({ embeddings: [{ values: [1, 0] }, { values: [0, 1] }] }) },
    };
    const uses: MeteredUse[] = [];
    await collectUsage(uses, () => emb.embed(["a".repeat(40), "b".repeat(41)]));
    expect(uses).toEqual([
      { kind: "llm_in_tok", provider: "gemini", model: "gemini-embedding-001", quantity: 21 },
    ]);
    expect(lookupUnitCost(DEFAULT_UNIT_COSTS_USD, "gemini", "gemini-embedding-001", "llm_in_tok")).toBe(
      0.15e-6,
    );
  });

  it("writes what a job used even when the job fails", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const llm = new GeminiJsonLlm("key", "gemini-2.5-flash");
    (llm as unknown as { client: unknown }).client = {
      models: {
        generateContent: async () => ({ text: "not json", usageMetadata: { promptTokenCount: 50 } }),
      },
    };
    await expect(
      metered(tc.core.usage, tc.core.db, { userId: learner.id, reason: "test" }, () =>
        llm.generateJson({ system: "s", user: "u", schemaName: "x", jsonSchema: {} }),
      ),
    ).rejects.toThrow();
    const r = await tc.core.db.query<{ quantity: string }>(
      "select quantity::text from usage_ledger where user_id = $1 and reason = 'test'",
      [learner.id],
    );
    expect(r.rows.map((x) => Number(x.quantity))).toEqual([50]);
  });
});
