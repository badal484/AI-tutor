/**
 * Unrecoverable errors go to Sentry when SENTRY_DSN is set (LLD observability), tagged with the
 * session id. Nothing the learner said or recorded is sent: no transcripts, audio, headers or bodies.
 */
export type ErrorTags = Record<string, string | undefined>;

interface Reporter {
  capture(err: unknown, tags?: ErrorTags): void;
}

let reporter: Reporter | null = null;
let starting: Promise<void> | null = null;

export function reportError(err: unknown, tags?: ErrorTags): void {
  try {
    reporter?.capture(err, tags);
  } catch {
    // reporting must never take the lesson down
  }
}

/** Tests swap in a recorder; pass null to report nothing. */
export function setErrorReporter(r: Reporter | null): void {
  reporter = r;
}

/** Strips what an event could carry about the learner before it leaves the process. */
export function scrubEvent<E extends { request?: unknown; user?: unknown; extra?: Record<string, unknown> }>(
  e: E,
): E {
  delete e.request;
  delete e.user;
  if (e.extra) for (const k of ["text", "transcript", "instructions", "prompt"]) delete e.extra[k];
  return e;
}

/** Starts Sentry once per process when a DSN is set; the SDK is loaded only then. */
export function initErrorReporting(env: {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  SENTRY_RELEASE?: string;
}): Promise<void> {
  if (!env.SENTRY_DSN) return Promise.resolve();
  starting ??= import("@sentry/node").then((Sentry) => {
    Sentry.init({
      dsn: env.SENTRY_DSN,
      environment: env.SENTRY_ENVIRONMENT ?? "production",
      ...(env.SENTRY_RELEASE ? { release: env.SENTRY_RELEASE } : {}),
      tracesSampleRate: 0,
      // Traces go through our own OpenTelemetry provider (platform/tracing); Sentry only reports errors.
      enableOpenTelemetrySetup: false,
      initialScope: { tags: { service: "agent" } },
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
      beforeSend: (event) => scrubEvent(event),
    });
    reporter = {
      capture(err, tags) {
        Sentry.withScope((scope) => {
          for (const [k, v] of Object.entries(tags ?? {})) if (v !== undefined) scope.setTag(k, v);
          Sentry.captureException(err);
        });
      },
    };
  });
  return starting;
}
