import { shortHash } from "../lib/hash.js";
import { logger } from "../lib/logger.js";
import type { OutboxRow } from "./outbox.js";

/**
 * Product events (LLD observability: PostHog, pseudonymous, 12 months). Fire and forget: an event that
 * cannot be sent is dropped, never retried into the lesson's way. The person is the same 12-character
 * hash of the user id the logs use, so PostHog never holds the raw id, an email or a name; GeoIP is off.
 * The session_id goes on every lesson event, so a complaint can be followed from PostHog to the trace.
 */
export type EventProps = Record<string, string | number | boolean | null>;

export interface ProductEvent {
  /** Dedupe key: PostHog keeps one event per uuid, so a row sent twice counts once. */
  uuid: string;
  userId: string;
  event: string;
  props: EventProps;
  at: Date;
}

export interface ProductEvents {
  capture(e: ProductEvent): void;
  flush(): Promise<void>;
  /** Deletes the learner's PostHog person and events (delete_user). */
  deleteUser(userId: string): Promise<void>;
}

export const noEvents: ProductEvents = {
  capture: () => undefined,
  flush: async () => undefined,
  deleteUser: async () => undefined,
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Which outbox rows are product events, and what they carry. Only labels and counts go through: no
 * text, ids other than the session's, or anything the learner typed.
 */
export function productEventFor(row: OutboxRow): Omit<ProductEvent, "at"> | null {
  const p = row.payload;
  const userId = str(p.user_id);
  if (!userId) return null;
  const base = { uuid: row.id, userId };
  const session = str(p.session_id);
  const withSession = (props: EventProps): EventProps =>
    session ? { session_id: session, ...props } : props;
  switch (row.event) {
    case "session.started":
      return {
        ...base,
        event: "lesson_started",
        props: withSession({
          mode: str(p.mode),
          release_variant: str(p.release_variant),
          device: str(p.device),
        }),
      };
    case "session.ended":
      if (p.resweep === true) return null; // the sweeper's second pass over the same lesson
      return {
        ...base,
        // A learner who leaves before the tutor closes the lesson is an early abandonment.
        event: p.reason === "user_left" ? "lesson_abandoned" : "lesson_ended",
        props: withSession({
          mode: str(p.mode),
          reason: str(p.reason),
          scoreable_answers: typeof p.scoreable_turns === "number" ? p.scoreable_turns : null,
        }),
      };
    case "report.ready":
    case "report.partial":
      return {
        ...base,
        event: row.event === "report.ready" ? "report_ready" : "report_partial",
        props: withSession({ version: typeof p.version === "number" ? p.version : null }),
      };
    case "assessment.disputed":
      return { ...base, event: "score_disputed", props: withSession({}) };
    case "correction.feedback":
      return {
        ...base,
        event: "correction_feedback",
        props: withSession({ helpful: p.helpful === true, reason: str(p.reason) }),
      };
    case "subscription.changed":
      return {
        ...base,
        event: "subscription_changed",
        props: {
          provider: str(p.provider),
          from: str(p.from),
          to: str(p.to),
          plan_code: str(p.plan_code),
          kind: str(p.kind),
        },
      };
    case "consent.changed":
      if (Number(p.pass ?? 1) !== 1) return null; // the audio cleanup's second pass, not a new decision
      return { ...base, event: "consent_withdrawn", props: { kind: str(p.kind) } };
    default:
      return null;
  }
}

export interface PostHogConfig {
  /** Project API key (phc_...), for sending events. */
  apiKey: string;
  /** Ingestion host, e.g. https://eu.i.posthog.com. */
  host: string;
  /** For deleting a person: a personal API key with person:write, the project id and the app host. */
  personalApiKey?: string;
  projectId?: string;
  apiHost?: string;
}

const BATCH = 100;
const FLUSH_MS = 10_000;

/** Batches events to PostHog's /batch/ endpoint every 10 seconds or 100 events. */
export class PostHogEvents implements ProductEvents {
  private queue: Record<string, unknown>[] = [];
  private timer: NodeJS.Timeout | null = null;
  private sending: Promise<void> = Promise.resolve();
  private readonly host: string;

  constructor(
    private readonly cfg: PostHogConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.host = cfg.host.replace(/\/+$/, "");
  }

  /** Learners deleted while this process ran: their events are dropped, never sent after the erasure. */
  private readonly forgotten = new Set<string>();

  capture(e: ProductEvent): void {
    if (this.forgotten.has(shortHash(e.userId))) return;
    this.queue.push({
      uuid: e.uuid,
      event: e.event,
      distinct_id: shortHash(e.userId),
      timestamp: e.at.toISOString(),
      properties: { ...e.props, $geoip_disable: true, $lib: "ai-tutor-api" },
    });
    if (this.queue.length >= BATCH) void this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), FLUSH_MS);
      this.timer.unref();
    }
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch = this.queue.splice(0, this.queue.length);
    if (batch.length === 0) return this.sending;
    this.sending = this.sending.then(async () => {
      for (let i = 0; i < batch.length; i += BATCH) {
        try {
          const res = await this.fetchImpl(`${this.host}/batch/`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ api_key: this.cfg.apiKey, batch: batch.slice(i, i + BATCH) }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!res.ok) logger.warn({ status: res.status }, "posthog dropped a batch");
        } catch (err) {
          logger.warn({ err: (err as Error).message }, "posthog unreachable; events dropped");
        }
      }
    });
    return this.sending;
  }

  async deleteUser(userId: string): Promise<void> {
    // Drop what is still waiting to go and let a batch already on its way land first, so nothing
    // recreates the person after it is deleted.
    const hash = shortHash(userId);
    this.forgotten.add(hash);
    this.queue = this.queue.filter((ev) => ev.distinct_id !== hash);
    await this.sending;
    const { personalApiKey, projectId } = this.cfg;
    if (!personalApiKey || !projectId) {
      logger.warn("POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID is not set; the PostHog person stays");
      return;
    }
    const base = (this.cfg.apiHost ?? this.host.replace(".i.posthog.com", ".posthog.com")).replace(
      /\/+$/,
      "",
    );
    const auth = { authorization: `Bearer ${personalApiKey}` };
    const id = encodeURIComponent(hash);
    const res = await this.fetchImpl(`${base}/api/projects/${projectId}/persons/?distinct_id=${id}`, {
      headers: auth,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`posthog person lookup answered ${res.status}`);
    const body = (await res.json()) as { results?: { id?: unknown }[] };
    for (const p of body.results ?? []) {
      if (typeof p.id !== "string" && typeof p.id !== "number") continue;
      const del = await this.fetchImpl(
        `${base}/api/projects/${projectId}/persons/${encodeURIComponent(String(p.id))}/?delete_events=true`,
        { method: "DELETE", headers: auth, signal: AbortSignal.timeout(15_000) },
      );
      if (!del.ok && del.status !== 404) throw new Error(`posthog person delete answered ${del.status}`);
    }
  }
}
