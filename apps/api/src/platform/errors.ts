import { logger } from "../lib/logger.js";

/**
 * Exceptions go to Sentry when SENTRY_DSN is set (LLD observability), tagged with the same ids as
 * the logs: request_id, session_id and a hash of the user id. Nothing else about the learner is sent:
 * no request bodies, headers, cookies, query strings, emails or IP addresses.
 */
export type ErrorTags = Record<string, string | number | undefined>;

export interface ErrorReporter {
  capture(err: unknown, tags?: ErrorTags): void;
  flush(): Promise<void>;
}

const none: ErrorReporter = { capture: () => undefined, flush: async () => undefined };
let reporter: ErrorReporter = none;

export function reportError(err: unknown, tags?: ErrorTags): void {
  try {
    reporter.capture(err, tags);
  } catch {
    // reporting must never break the request or the job that failed
  }
}

export const flushErrors = (): Promise<void> => reporter.flush();

/** Tests swap in a recorder; pass null to go back to reporting nothing. */
export function setErrorReporter(r: ErrorReporter | null): void {
  reporter = r ?? none;
}

/** The part of a Sentry event this app fills in; the rest passes through. */
export interface ScrubbableEvent {
  request?: {
    url?: string;
    method?: string;
    data?: unknown;
    headers?: unknown;
    cookies?: unknown;
    query_string?: unknown;
    env?: unknown;
  };
  user?: { id?: string; email?: string; ip_address?: string; username?: string; [k: string]: unknown };
  extra?: Record<string, unknown>;
  breadcrumbs?: { category?: string; data?: Record<string, unknown> }[];
  [k: string]: unknown;
}

const EMAIL = /[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi;

/** Removes personal data before an event leaves the process (PII scrubbing on). */
export function scrubEvent<E extends ScrubbableEvent>(event: E): E {
  if (event.request) {
    const url = event.request.url?.split("?")[0];
    event.request = { method: event.request.method, ...(url ? { url } : {}) };
  }
  if (event.user) event.user = event.user.id ? { id: event.user.id } : {};
  if (event.extra) delete event.extra.body;
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map((b) => {
      if (b.category !== "http" || !b.data) return b;
      const { url, method, status_code } = b.data as { url?: string; method?: string; status_code?: number };
      return { ...b, data: { url: typeof url === "string" ? url.split("?")[0] : url, method, status_code } };
    });
  }
  if (typeof event.message === "string")
    (event as ScrubbableEvent).message = event.message.replace(EMAIL, "[email]");
  return event;
}

export interface SentrySettings {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_RELEASE?: string;
  NODE_ENV: string;
}

/** Starts Sentry when a DSN is set. The SDK is loaded only then, so local runs and tests never load it. */
export async function initErrorReporting(env: SentrySettings, service: string): Promise<boolean> {
  if (!env.SENTRY_DSN) return false;
  const Sentry = await import("@sentry/node");
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    ...(env.SENTRY_RELEASE ? { release: env.SENTRY_RELEASE } : {}),
    // Collect nothing about the learner or the request beyond what scrubEvent keeps.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    tracesSampleRate: 0,
    // Traces go through our own OpenTelemetry provider (platform/tracing); Sentry only reports errors.
    enableOpenTelemetrySetup: false,
    initialScope: { tags: { service } },
    beforeSend: (event) => scrubEvent(event as unknown as ScrubbableEvent) as unknown as typeof event,
  });
  reporter = {
    capture(err, tags) {
      Sentry.withScope((scope) => {
        for (const [k, v] of Object.entries(tags ?? {})) if (v !== undefined) scope.setTag(k, String(v));
        Sentry.captureException(err);
      });
    },
    flush: async () => {
      await Sentry.flush(2000);
    },
  };
  logger.info({ service }, "error reporting to Sentry is on");
  return true;
}
