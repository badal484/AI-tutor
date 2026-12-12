import { createHash, randomBytes } from "node:crypto";
import {
  context,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  trace,
  type Attributes,
  type Span,
  type SpanContext,
} from "@opentelemetry/api";

/**
 * Traces for a live lesson (LLD observability). The lesson's trace id is its session UUID as 32 hex
 * digits and its root `session` span id is derived from the same id, exactly as the API derives them, so
 * the API's score_answer and session_wrapup spans link to this trace without anything passed between
 * the two. Spans carry ids, versions, timings and token counts; never transcripts, prompts or replies.
 * Nothing is exported until OTLP_TRACES_URL or the Langfuse keys are set.
 */
export const tracer = trace.getTracer("ai-tutor-agent");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sessionSpanContext(sessionId: string): SpanContext | null {
  if (!UUID.test(sessionId)) return null;
  const id = sessionId.toLowerCase();
  return {
    traceId: id.replace(/-/g, ""),
    spanId: createHash("sha256").update(`session:${id}`).digest("hex").slice(0, 16),
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
  };
}

/** The same 12-character hash the API's logs use for a user id. */
export const shortHash = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 12);

/** Random ids, except that a span started inside withIds gets the ids given (the lesson's root span). */
export class SessionIdGenerator {
  private next: { traceId: string; spanId: string } | null = null;
  generateTraceId(): string {
    return this.next?.traceId ?? randomBytes(16).toString("hex");
  }
  generateSpanId(): string {
    return this.next?.spanId ?? randomBytes(8).toString("hex");
  }
  /** startSpan is synchronous and creates one span, so the fixed ids cannot reach any other span. */
  withIds<T>(ids: { traceId: string; spanId: string }, fn: () => T): T {
    this.next = ids;
    try {
      return fn();
    } finally {
      this.next = null;
    }
  }
}

let ids: SessionIdGenerator | null = null;
/** For tests, which build their own provider with this generator. */
export function setIdGenerator(g: SessionIdGenerator | null): void {
  ids = g;
}

export interface TracingEnv {
  OTLP_TRACES_URL?: string;
  OTLP_TRACES_HEADERS?: string;
  LANGFUSE_PUBLIC_KEY?: string;
  LANGFUSE_SECRET_KEY?: string;
  LANGFUSE_BASE_URL?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_RELEASE?: string;
}

export function parseHeaders(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (raw ?? "").split(",")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && v) out[k] = decodeURIComponent(v);
  }
  return out;
}

export const isLlmSpan = (name: string): boolean => name.startsWith("llm.");

interface Processor {
  onStart(span: { name: string }, ctx: unknown): void;
  onEnd(span: { name: string }): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** Hands a backend only the spans it should store (Langfuse: the LLM calls). */
export class OnlySpans implements Processor {
  constructor(
    private readonly inner: Processor,
    private readonly accept: (name: string) => boolean,
  ) {}
  onStart(span: { name: string }, ctx: unknown): void {
    if (this.accept(span.name)) this.inner.onStart(span, ctx);
  }
  onEnd(span: { name: string }): void {
    if (this.accept(span.name)) this.inner.onEnd(span);
  }
  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }
  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}

let starting: Promise<() => Promise<void>> | null = null;

/**
 * Starts exporting once per process (LiveKit reuses job processes). Returns a flush to call when a
 * lesson ends, so its spans leave before the process takes the next job.
 */
export function initTracing(env: TracingEnv): Promise<() => Promise<void>> {
  starting ??= start(env);
  return starting;
}

async function start(env: TracingEnv): Promise<() => Promise<void>> {
  const otlp = await import("@opentelemetry/exporter-trace-otlp-proto");
  const exporters: { exporter: unknown; filter?: (n: string) => boolean }[] = [];
  if (env.OTLP_TRACES_URL)
    exporters.push({
      exporter: new otlp.OTLPTraceExporter({
        url: env.OTLP_TRACES_URL,
        headers: parseHeaders(env.OTLP_TRACES_HEADERS),
      }),
    });
  if (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY) {
    const base = (env.LANGFUSE_BASE_URL ?? "https://cloud.langfuse.com").replace(/\/+$/, "");
    const auth = Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString("base64");
    exporters.push({
      exporter: new otlp.OTLPTraceExporter({
        url: `${base}/api/public/otel/v1/traces`,
        headers: { Authorization: `Basic ${auth}` },
      }),
      filter: isLlmSpan,
    });
  }
  if (exporters.length === 0) return async () => undefined;
  const { BatchSpanProcessor } = await import("@opentelemetry/sdk-trace-base");
  const { NodeTracerProvider } = await import("@opentelemetry/sdk-trace-node");
  const { resourceFromAttributes } = await import("@opentelemetry/resources");
  const processors = exporters.map(({ exporter, filter }) => {
    const batch = new BatchSpanProcessor(exporter as ConstructorParameters<typeof BatchSpanProcessor>[0]);
    return filter ? new OnlySpans(batch, filter) : batch;
  });
  const gen = new SessionIdGenerator();
  ids = gen;
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      "service.name": "agent",
      "deployment.environment.name": env.SENTRY_ENVIRONMENT ?? "production",
      ...(env.SENTRY_RELEASE ? { "service.version": env.SENTRY_RELEASE } : {}),
    }),
    idGenerator: gen,
    spanProcessors: processors,
  });
  provider.register();
  return async () => {
    await provider.forceFlush().catch(() => undefined);
  };
}

/** One LLM call as LiveKit's metrics event reports it. */
export interface LlmCall {
  endMs: number;
  durationMs: number;
  ttftMs: number;
  provider?: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface SessionInfo {
  sessionId: string;
  userId: string;
  mode: string;
  releaseVariant: string;
  promptName: string;
  promptVersion: number;
  region: string;
  /** A later job for the same lesson (after a reconnect or a deploy). */
  resumed: boolean;
  sttProvider: string;
  llmProvider: string;
}

/** The trace the controller writes to: one span per tutor turn, and the end of the lesson. */
export interface TurnTrace {
  turn(idx: number, t: { latency: Record<string, number> | null; interrupted: boolean; endMs: number }): void;
  end(reason: string): void;
}

/**
 * The `session` root span and its `turn.{idx}` children. The first job of a lesson opens the root span
 * with the lesson's fixed ids; a resumed job opens `session.resume` under that same root.
 */
export class SessionTrace implements TurnTrace {
  private readonly root: Span;
  private readonly tags: Attributes;
  private stt: string;
  private llm: string;
  private calls: LlmCall[] = [];
  private ended = false;

  constructor(private readonly info: SessionInfo) {
    this.stt = info.sttProvider;
    this.llm = info.llmProvider;
    const userHash = shortHash(info.userId);
    this.tags = {
      session_id: info.sessionId,
      "langfuse.session.id": info.sessionId,
      "user.id_hash": userHash,
      "langfuse.user.id": userHash,
    };
    const attributes: Attributes = {
      ...this.tags,
      mode: info.mode,
      release_variant: info.releaseVariant,
      prompt_name: info.promptName,
      prompt_version: info.promptVersion,
      region: info.region,
      resumed: info.resumed,
    };
    const lesson = sessionSpanContext(info.sessionId);
    if (!lesson) {
      this.root = tracer.startSpan("session", { root: true, attributes });
    } else if (info.resumed) {
      const parent = trace.setSpanContext(ROOT_CONTEXT, lesson);
      this.root = tracer.startSpan("session.resume", { attributes }, parent);
    } else {
      const fixed = { traceId: lesson.traceId, spanId: lesson.spanId };
      this.root = ids
        ? ids.withIds(fixed, () => tracer.startSpan("session", { root: true, attributes }))
        : tracer.startSpan("session", { root: true, attributes });
    }
  }

  get spanContext(): SpanContext {
    return this.root.spanContext();
  }

  /** A fallback switched the active provider for later turns. */
  setProvider(adapter: "stt" | "llm", name: string): void {
    if (adapter === "stt") this.stt = name;
    else this.llm = name;
  }

  /** Held until the tutor turn it belongs to is saved, then written as that turn's child. */
  llmCall(c: LlmCall): void {
    if (!this.ended) this.calls.push(c);
  }

  turn(
    idx: number,
    t: { latency: Record<string, number> | null; interrupted: boolean; endMs: number },
  ): void {
    if (this.ended) return;
    const calls = this.calls;
    this.calls = [];
    const e2e = t.latency?.e2e_ms;
    const earliest = Math.min(t.endMs, ...calls.map((c) => c.endMs - c.durationMs));
    const startMs = typeof e2e === "number" ? Math.min(earliest, t.endMs - e2e) : earliest;
    const parent = trace.setSpan(context.active(), this.root);
    const span = tracer.startSpan(
      `turn.${idx}`,
      {
        startTime: startMs,
        attributes: {
          session_id: this.info.sessionId,
          turn_idx: idx,
          interrupted: t.interrupted,
          stt_provider: this.stt,
          llm_provider: this.llm,
          ...(t.latency ?? {}),
        },
      },
      parent,
    );
    const turnCtx = trace.setSpan(context.active(), span);
    for (const c of calls) {
      const s = tracer.startSpan(
        "llm.call",
        {
          kind: SpanKind.CLIENT,
          startTime: c.endMs - c.durationMs,
          attributes: {
            ...this.tags,
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": c.provider ?? this.llm,
            "gen_ai.request.model": c.model ?? this.llm,
            prompt_name: this.info.promptName,
            prompt_version: String(this.info.promptVersion),
            turn_idx: idx,
            ttft_ms: Math.round(c.ttftMs),
            "gen_ai.usage.input_tokens": c.inputTokens,
            "gen_ai.usage.output_tokens": c.outputTokens,
            "gen_ai.usage.cache_read.input_tokens": c.cachedTokens,
          },
        },
        turnCtx,
      );
      s.end(c.endMs);
    }
    span.end(t.endMs);
  }

  /** The rolling summary's own LLM call, outside any turn. */
  async summary<T>(fn: () => Promise<T>): Promise<T> {
    const parent = trace.setSpan(context.active(), this.root);
    const span = tracer.startSpan(
      "llm.call",
      {
        kind: SpanKind.CLIENT,
        attributes: {
          ...this.tags,
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": this.llm,
          "gen_ai.request.model": this.llm,
          prompt_name: "rolling_summary",
        },
      },
      parent,
    );
    try {
      return await fn();
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttribute("error.type", (err as Error)?.name || "Error");
      throw err;
    } finally {
      span.end();
    }
  }

  end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.root.setAttribute("end_reason", reason);
    if (reason === "agent_error") this.root.setStatus({ code: SpanStatusCode.ERROR });
    this.root.end();
  }
}
