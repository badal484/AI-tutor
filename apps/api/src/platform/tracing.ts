import { createHash } from "node:crypto";
import {
  context,
  createContextKey,
  SpanStatusCode,
  TraceFlags,
  trace,
  type Attributes,
  type Link,
  type Span,
  type SpanContext,
  type SpanOptions,
} from "@opentelemetry/api";
import { logger } from "../lib/logger.js";

/**
 * Traces (LLD observability). The session_id is the trace root: a lesson's trace id is the session's
 * UUID written as 32 hex digits, and its root span id is derived from the same id, so the agent (which
 * opens the `session` span) and the API (whose workflow spans link to it) agree without passing
 * anything between them. Nothing is exported until an OTLP endpoint or Langfuse keys are set; until
 * then every span is a no-op.
 *
 * Spans carry ids, versions, timings, token counts and outcomes, never what a learner said or a prompt's
 * text: Langfuse keeps traces for 30 days and the privacy table lists them as personal data.
 */
export const tracer = trace.getTracer("ai-tutor-api");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The remote context of a lesson's root `session` span, or null when the id is not a UUID. */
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

/** A link from a span in another trace (a workflow run, an HTTP request) to the lesson it belongs to. */
export function sessionLinks(sessionId: string | undefined): Link[] {
  const ctx = sessionId ? sessionSpanContext(sessionId) : null;
  return ctx ? [{ context: ctx }] : [];
}

/**
 * Run fn inside an active span. An error marks the span failed with its class name only (messages can
 * hold provider text); `expected` lets a caller say which throws are not failures (a RetryLater).
 */
export function inSpan<T>(
  name: string,
  opts: SpanOptions,
  fn: (span: Span) => Promise<T>,
  expected?: (err: unknown) => boolean,
): Promise<T> {
  return tracer.startActiveSpan(name, opts, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      if (!expected?.(err)) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute("error.type", (err as Error)?.name || "Error");
      }
      throw err;
    } finally {
      span.end();
    }
  });
}

/** The lesson and (hashed) learner a piece of work is for, carried in context to the LLM spans. */
export interface TraceTags {
  sessionId?: string;
  userIdHash?: string;
}
const TAGS = createContextKey("ai-tutor.trace-tags");

export function withTraceTags<T>(tags: TraceTags, fn: () => T): T {
  return context.with(context.active().setValue(TAGS, { ...traceTags(), ...tags }), fn);
}

export function traceTags(): TraceTags {
  return (context.active().getValue(TAGS) as TraceTags | undefined) ?? {};
}

/**
 * Attributes for an `llm.call` span (LLD: model, prompt name and version, tokens). Langfuse groups
 * spans by its session and user attributes; the user is the same short hash the logs use, so the
 * delete_user workflow can find and delete them.
 */
export function llmAttributes(a: {
  provider: string;
  model: string;
  prompt: string;
  promptVersion?: string;
}): Attributes {
  const t = traceTags();
  return {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": a.provider,
    "gen_ai.request.model": a.model,
    prompt_name: a.prompt,
    ...(a.promptVersion ? { prompt_version: a.promptVersion } : {}),
    ...(t.sessionId ? { session_id: t.sessionId, "langfuse.session.id": t.sessionId } : {}),
    ...(t.userIdHash ? { "user.id_hash": t.userIdHash, "langfuse.user.id": t.userIdHash } : {}),
  };
}

/** Token counts as the GenAI conventions name them (Langfuse reads these). */
export function tokenAttributes(t: { input?: number; output?: number; cached?: number }): Attributes {
  const out: Attributes = {};
  if (typeof t.input === "number") out["gen_ai.usage.input_tokens"] = t.input;
  if (typeof t.output === "number") out["gen_ai.usage.output_tokens"] = t.output;
  if (typeof t.cached === "number") out["gen_ai.usage.cache_read.input_tokens"] = t.cached;
  return out;
}

/** Sets attributes on the active span, if there is one (providers report token counts this way). */
export function annotate(attrs: Attributes): void {
  trace.getActiveSpan()?.setAttributes(attrs);
}

export interface TracingEnv {
  NODE_ENV: string;
  OTLP_TRACES_URL?: string;
  OTLP_TRACES_HEADERS?: string;
  LANGFUSE_PUBLIC_KEY?: string;
  LANGFUSE_SECRET_KEY?: string;
  LANGFUSE_BASE_URL?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_RELEASE?: string;
}

/** "Authorization=Basic abc,X-Scope-OrgID=1" → a header record. Values may contain "=". */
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

/** Langfuse gets the LLM spans only (`llm.*`); Tempo gets everything. */
export const isLlmSpan = (name: string): boolean => name.startsWith("llm.");

type Shutdown = () => Promise<void>;

/** Starts exporting when an endpoint is set. Returns a shutdown that flushes what is buffered. */
export async function initTracing(env: TracingEnv, service: string): Promise<Shutdown> {
  const exporters: { exporter: unknown; filter?: (name: string) => boolean }[] = [];
  const otlp = await import("@opentelemetry/exporter-trace-otlp-proto");
  if (env.OTLP_TRACES_URL) {
    exporters.push({
      exporter: new otlp.OTLPTraceExporter({
        url: env.OTLP_TRACES_URL,
        headers: parseHeaders(env.OTLP_TRACES_HEADERS),
      }),
    });
  }
  if (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY) {
    const base = (env.LANGFUSE_BASE_URL ?? "https://cloud.langfuse.com").replace(/\/+$/, "");
    const auth = Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString("base64");
    exporters.push({
      exporter: new otlp.OTLPTraceExporter({
        url: `${base}/api/public/otel/v1/traces`,
        headers: { Authorization: `Basic ${auth}` },
      }),
      filter: (n) => isLlmSpan(n),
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
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      "service.name": service,
      "deployment.environment.name": env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
      ...(env.SENTRY_RELEASE ? { "service.version": env.SENTRY_RELEASE } : {}),
    }),
    spanProcessors: processors,
  });
  provider.register();
  logger.info({ exporters: exporters.length }, "tracing on");
  return async () => {
    await provider.shutdown().catch(() => undefined);
  };
}

interface Processor {
  onStart(span: { name: string }, ctx: unknown): void;
  onEnd(span: { name: string }): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** Hands a backend only the spans it should store; the rest never leave the process for it. */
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
