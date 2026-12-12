import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { shortHash } from "../src/lib/hash.js";
import { GeminiJsonLlm } from "../src/modules/assessment/providers/llm.js";
import { RetryLater, runGuarded, type WorkflowDef } from "../src/platform/jobs.js";
import { LangfuseTraceStore } from "../src/platform/langfuse.js";
import { logger } from "../src/lib/logger.js";
import {
  isLlmSpan,
  OnlySpans,
  parseHeaders,
  sessionLinks,
  sessionSpanContext,
  withTraceTags,
} from "../src/platform/tracing.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";
import { toneWav } from "./helpers.js";

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
provider.register();
afterAll(async () => {
  await provider.shutdown();
  trace.disable();
});

let tc: TestCore | undefined;
beforeEach(() => exporter.reset());
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

const SID = "0b6f3c2e-8d1a-4c55-9e3f-2a7b9c1d4e6f";
const spans = (name?: string): ReadableSpan[] =>
  exporter.getFinishedSpans().filter((s) => name === undefined || s.name === name);
const parentOf = (s: ReadableSpan) => s.parentSpanContext?.spanId;

describe("the lesson's trace ids", () => {
  it("uses the session id as the trace id and derives a fixed root span id from it", () => {
    const a = sessionSpanContext(SID)!;
    expect(a.traceId).toBe("0b6f3c2e8d1a4c559e3f2a7b9c1d4e6f");
    expect(a.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(sessionSpanContext(SID.toUpperCase())).toEqual(a);
    expect(sessionSpanContext("not-a-session")).toBeNull();
    expect(sessionLinks(undefined)).toEqual([]);
    expect(sessionLinks(SID)[0]!.context.traceId).toBe(a.traceId);
  });

  it("reads OTLP headers written as name=value pairs", () => {
    expect(parseHeaders("Authorization=Basic%20abc=,X-Scope-OrgID=7")).toEqual({
      Authorization: "Basic abc=",
      "X-Scope-OrgID": "7",
    });
    expect(parseHeaders(undefined)).toEqual({});
    expect(parseHeaders("broken,=x")).toEqual({});
  });
});

describe("HTTP spans", () => {
  it("names each request by method and route template, with a hashed user and no raw ids", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    await request(tc.app).get("/v1/me").set(learner.auth).expect(200);
    const s = spans("GET /v1/me").at(-1)!;
    expect(s.kind).toBe(SpanKind.SERVER);
    expect(s.attributes["http.route"]).toBe("/v1/me");
    expect(s.attributes["http.response.status_code"]).toBe(200);
    expect(s.attributes["user.id_hash"]).toBe(shortHash(learner.id));
    expect(JSON.stringify(s.attributes)).not.toContain(learner.id);
    expect(parentOf(s)).toBeUndefined();
  });

  it("links the agent's calls to the lesson's trace", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app).post("/v1/sessions").set(learner.auth).send({ mode: "everyday" });
    const sid = created.body.session.id as string;
    await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set({ authorization: `Bearer ${agentToken(sid, null)}` })
      .expect(200);
    const s = spans("GET /internal/sessions/:id/bootstrap").at(-1)!;
    expect(s.attributes.session_id).toBe(sid);
    expect(s.links[0]!.context).toMatchObject({ traceId: sid.replace(/-/g, "") });
  });

  it("marks server errors", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const users = tc.core.users as unknown as { me: () => Promise<never> };
    const me = users.me;
    users.me = () => Promise.reject(new Error("boom"));
    await request(tc.app).get("/v1/me").set(learner.auth).expect(500);
    users.me = me;
    expect(spans("GET /v1/me").at(-1)!.status.code).toBe(SpanStatusCode.ERROR);
  });
});

describe("workflow spans", () => {
  const ctx = (db: TestCore["core"]["db"]) => ({ db, now: () => new Date(), attempt: 1, log: logger });

  it("opens a root span per run, linked to the lesson, with LLM calls tagged for Langfuse", async () => {
    tc = await makeCore();
    const def: WorkflowDef = {
      name: "score_answer",
      idemKey: () => `k-${Math.random()}`,
      retries: 0,
      timeoutSeconds: 10,
      run: async () => {
        // No key: the call fails before any request, but its span is still written.
        await new GeminiJsonLlm(undefined, "gemini-test")
          .generateJson({
            system: "s",
            user: "secret words",
            schemaName: "rubric",
            jsonSchema: {},
            promptVersion: "v3",
          })
          .catch(() => undefined);
        return { ok: true };
      },
    };
    await withTraceTags({ userIdHash: "abc123" }, () =>
      runGuarded(def, { session_id: SID, turn_id: "t1" }, ctx(tc!.core.db)),
    );
    const wf = spans("score_answer").at(-1)!;
    expect(parentOf(wf)).toBeUndefined();
    expect(wf.links[0]!.context.traceId).toBe(SID.replace(/-/g, ""));
    expect(wf.attributes).toMatchObject({
      workflow: "score_answer",
      attempt: 1,
      skipped: false,
      session_id: SID,
    });
    const llm = spans("llm.call").at(-1)!;
    expect(parentOf(llm)).toBe(wf.spanContext().spanId);
    expect(llm.kind).toBe(SpanKind.CLIENT);
    expect(llm.attributes).toMatchObject({
      "gen_ai.provider.name": "gemini",
      "gen_ai.request.model": "gemini-test",
      prompt_name: "rubric",
      prompt_version: "v3",
      "langfuse.session.id": SID,
      "langfuse.user.id": "abc123",
      "error.type": "ConfigError",
    });
    expect(llm.status.code).toBe(SpanStatusCode.ERROR);
    expect(JSON.stringify(llm.attributes)).not.toContain("secret words");
  });

  it("does not count a rescheduled run as a failure, but does count a thrown error", async () => {
    tc = await makeCore();
    const base = { idemKey: () => `k-${Math.random()}`, retries: 0, timeoutSeconds: 10 };
    await expect(
      runGuarded(
        { ...base, name: "wait", run: () => Promise.reject(new RetryLater(10)) },
        {},
        ctx(tc.core.db),
      ),
    ).rejects.toBeInstanceOf(RetryLater);
    await expect(
      runGuarded(
        { ...base, name: "fail", run: () => Promise.reject(new TypeError("x")) },
        {},
        ctx(tc.core.db),
      ),
    ).rejects.toThrow("x");
    expect(spans("wait")[0]!.status.code).toBe(SpanStatusCode.UNSET);
    expect(spans("fail")[0]!.status.code).toBe(SpanStatusCode.ERROR);
    expect(spans("fail")[0]!.attributes["error.type"]).toBe("TypeError");
  });

  it("gives every scoring step its own span under the run, tagged with the learner's hash", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "ielts_coach" });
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
    const run = spans("score_answer").find((s) => s.attributes.skipped === false)!;
    expect(run.attributes.session_id).toBe(sid);
    expect(String(run.attributes.engine_version)).toMatch(/.+/);
    const steps = spans().filter(
      (s) => s.name.startsWith("score.") && parentOf(s) === run.spanContext().spanId,
    );
    expect(steps.map((s) => s.name)).toEqual([
      "score.transcribe",
      "score.pronounce",
      "score.features",
      "score.rubric",
      "score.calibrate",
    ]);
    expect(steps.every((s) => s.attributes.cached === false)).toBe(true);
  });
});

describe("Langfuse", () => {
  it("receives only the LLM spans", async () => {
    const got: string[] = [];
    const inner = {
      onStart: (s: { name: string }) => got.push(`start:${s.name}`),
      onEnd: (s: { name: string }) => got.push(`end:${s.name}`),
      forceFlush: async () => undefined,
      shutdown: async () => undefined,
    };
    const only = new OnlySpans(inner, isLlmSpan);
    only.onStart({ name: "GET /v1/me" }, null);
    only.onStart({ name: "llm.call" }, null);
    only.onEnd({ name: "llm.call" });
    only.onEnd({ name: "session_wrapup" });
    expect(got).toEqual(["start:llm.call", "end:llm.call"]);
  });

  it("finds a learner's traces page by page and deletes them in batches", async () => {
    const calls: { method: string; url: string; auth?: string; body?: unknown }[] = [];
    const pages = [Array.from({ length: 100 }, (_, i) => ({ id: `t${i}` })), [{ id: "t100" }]];
    const fake = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({
        method: init.method ?? "GET",
        url,
        auth: headers.authorization,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (init.method === "DELETE") return new Response("{}", { status: 200 });
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ data: pages[page - 1] ?? [], meta: { totalPages: 2 } });
    }) as unknown as typeof fetch;
    const store = new LangfuseTraceStore("pk-lf-1", "sk-lf-2", "https://lf.example/", fake);
    expect(await store.deleteUser("abc123")).toBe(101);
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET", "DELETE", "DELETE"]);
    expect(calls[0]!.url).toBe("https://lf.example/api/public/traces?userId=abc123&limit=100&page=1");
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from("pk-lf-1:sk-lf-2").toString("base64")}`);
    expect((calls[2]!.body as { traceIds: string[] }).traceIds).toHaveLength(100);
    expect((calls[3]!.body as { traceIds: string[] }).traceIds).toEqual(["t100"]);
  });

  it("deletes what it found and asks to be run again when a learner has more than 20,000 traces", async () => {
    let deleted = 0;
    const fake = (async (url: string, init: RequestInit) => {
      if (init.method === "DELETE") {
        deleted += (JSON.parse(String(init.body)) as { traceIds: string[] }).traceIds.length;
        return new Response("{}", { status: 200 });
      }
      const page = Number(new URL(url).searchParams.get("page"));
      const data = Array.from({ length: 100 }, (_, i) => ({ id: `p${page}-${i}` }));
      return Response.json({ data, meta: { totalPages: 250 } });
    }) as unknown as typeof fetch;
    const store = new LangfuseTraceStore("pk", "sk", undefined, fake);
    await expect(store.deleteUser("abc")).rejects.toMatchObject({ provider: "langfuse", retryable: true });
    expect(deleted).toBe(20_000);
  });

  it("retries later when Langfuse is down", async () => {
    const fake = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    const store = new LangfuseTraceStore("pk", "sk", undefined, fake);
    await expect(store.deleteUser("abc")).rejects.toMatchObject({ provider: "langfuse", retryable: true });
  });

  it("deletes the learner's traces when the account is deleted", async () => {
    const asked: string[] = [];
    tc = await makeCore({ traces: { deleteUser: async (h) => (asked.push(h), 3) } });
    const learner = await adultLearner(tc);
    await request(tc.app).delete("/v1/me").set(learner.auth).send({ confirm: "DELETE" }).expect(202);
    await tc.settle();
    expect(asked).toEqual([shortHash(learner.id)]);
  });
});
