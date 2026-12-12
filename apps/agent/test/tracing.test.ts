import { createHash } from "node:crypto";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  isLlmSpan,
  OnlySpans,
  parseHeaders,
  SessionIdGenerator,
  SessionTrace,
  sessionSpanContext,
  setIdGenerator,
  shortHash,
  type SessionInfo,
} from "../src/tracing.js";

const exporter = new InMemorySpanExporter();
const ids = new SessionIdGenerator();
setIdGenerator(ids);
const provider = new NodeTracerProvider({
  idGenerator: ids,
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});
provider.register();
afterAll(async () => {
  setIdGenerator(null);
  await provider.shutdown();
  trace.disable();
});
beforeEach(() => exporter.reset());

const SID = "0b6f3c2e-8d1a-4c55-9e3f-2a7b9c1d4e6f";
const info = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId: SID,
  userId: "user-123",
  mode: "ielts_coach",
  releaseVariant: "stable",
  promptName: "tutor_ielts_coach",
  promptVersion: 4,
  region: "ap-south",
  resumed: false,
  sttProvider: "deepgram.STT",
  llmProvider: "google.LLM",
  ...over,
});
const finished = (name: string): ReadableSpan[] => exporter.getFinishedSpans().filter((s) => s.name === name);

describe("the lesson's trace", () => {
  it("uses the ids the API derives from the session id, and never the raw user id", () => {
    const t = new SessionTrace(info());
    t.end("completed");
    const root = finished("session")[0]!;
    const want = createHash("sha256").update(`session:${SID}`).digest("hex").slice(0, 16);
    expect(root.spanContext().traceId).toBe(SID.replace(/-/g, ""));
    expect(root.spanContext().spanId).toBe(want);
    expect(sessionSpanContext(SID)!.spanId).toBe(want);
    expect(root.parentSpanContext).toBeUndefined();
    expect(root.attributes).toMatchObject({
      mode: "ielts_coach",
      release_variant: "stable",
      prompt_version: 4,
      region: "ap-south",
      "user.id_hash": shortHash("user-123"),
      end_reason: "completed",
    });
    expect(JSON.stringify(root.attributes)).not.toContain("user-123");
    // Ids after the root are random again.
    const t2 = new SessionTrace(info({ sessionId: "11111111-2222-4333-8444-555555555555" }));
    t2.end("completed");
    expect(finished("session")[1]!.spanContext().spanId).not.toBe(want);
  });

  it("opens session.resume under the same root when a later job picks the lesson up", () => {
    const t = new SessionTrace(info({ resumed: true }));
    t.end("agent_error");
    const span = finished("session.resume")[0]!;
    expect(span.spanContext().traceId).toBe(SID.replace(/-/g, ""));
    expect(span.parentSpanContext?.spanId).toBe(sessionSpanContext(SID)!.spanId);
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("writes turn spans with their hops and the LLM calls under them", () => {
    const t = new SessionTrace(info());
    const end = 1_800_000_000_000;
    t.llmCall({
      endMs: end - 200,
      durationMs: 600,
      ttftMs: 310,
      provider: "google",
      model: "gemini-flash",
      inputTokens: 900,
      outputTokens: 40,
      cachedTokens: 600,
    });
    t.setProvider("stt", "deepgram.STT_nova");
    t.turn(3, {
      latency: { eot_ms: 400, llm_ttft_ms: 310, tts_ttfb_ms: 150, e2e_ms: 860 },
      interrupted: true,
      endMs: end,
    });
    t.turn(5, { latency: null, interrupted: false, endMs: end + 5000 });
    t.end("completed");
    t.turn(6, { latency: null, interrupted: false, endMs: end + 9000 }); // after the end: ignored
    const root = finished("session")[0]!;
    const turn = finished("turn.3")[0]!;
    expect(turn.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(turn.attributes).toMatchObject({
      e2e_ms: 860,
      interrupted: true,
      stt_provider: "deepgram.STT_nova",
      llm_provider: "google.LLM",
    });
    // The turn starts at the earlier of its LLM call and its measured end-to-end time.
    expect(turn.startTime[0] * 1000 + turn.startTime[1] / 1e6).toBe(end - 860);
    const call = finished("llm.call")[0]!;
    expect(call.kind).toBe(SpanKind.CLIENT);
    expect(call.parentSpanContext?.spanId).toBe(turn.spanContext().spanId);
    expect(call.attributes).toMatchObject({
      "gen_ai.request.model": "gemini-flash",
      "gen_ai.usage.input_tokens": 900,
      "gen_ai.usage.cache_read.input_tokens": 600,
      prompt_name: "tutor_ielts_coach",
      prompt_version: "4",
      "langfuse.session.id": SID,
      turn_idx: 3,
    });
    expect(finished("turn.5")).toHaveLength(1);
    expect(finished("turn.6")).toHaveLength(0);
    expect(finished("llm.call")).toHaveLength(1);
  });

  it("times the rolling summary as its own LLM call", async () => {
    const t = new SessionTrace(info());
    await expect(t.summary(async () => "ok")).resolves.toBe("ok");
    await expect(t.summary(() => Promise.reject(new RangeError("slow")))).rejects.toThrow("slow");
    t.end("completed");
    const calls = finished("llm.call");
    expect(calls.map((c) => c.attributes.prompt_name)).toEqual(["rolling_summary", "rolling_summary"]);
    expect(calls[1]!.attributes["error.type"]).toBe("RangeError");
  });
});

describe("exporters", () => {
  it("sends Langfuse only the LLM spans and reads OTLP headers", () => {
    const got: string[] = [];
    const only = new OnlySpans(
      {
        onStart: (s) => got.push(s.name),
        onEnd: (s) => got.push(`/${s.name}`),
        forceFlush: async () => undefined,
        shutdown: async () => undefined,
      },
      isLlmSpan,
    );
    for (const name of ["session", "turn.1", "llm.call"]) {
      only.onStart({ name }, null);
      only.onEnd({ name });
    }
    expect(got).toEqual(["llm.call", "/llm.call"]);
    expect(parseHeaders("Authorization=Basic%20x")).toEqual({ Authorization: "Basic x" });
  });
});
