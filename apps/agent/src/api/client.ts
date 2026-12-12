import type { UsageBatch } from "../core/usage.js";
import { signServiceToken } from "./token.js";
import {
  BootstrapSchema,
  type Bootstrap,
  type EndReason,
  type EventKind,
  type HeartbeatOut,
  type TurnIn,
  type Signal,
} from "./types.js";

/** Another agent took over this session (a higher epoch): stop at once and say nothing. */
export class SupersededError extends Error {
  constructor() {
    super("another agent owns this session");
  }
}

/** The session ended on the API side (takeover, sweeper, the learner ended it). */
export class SessionClosedError extends Error {
  constructor(readonly reason: string | null) {
    super(`session closed${reason ? `: ${reason}` : ""}`);
  }
}

export class ApiCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  secret: string;
  sessionId: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Per-request timeout. Heartbeats use a shorter one so a slow API never stalls the loop. */
  timeoutMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The agent's side of /internal (LLD agent endpoints). */
export class TutorApi {
  private epoch: number | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: ApiClientOptions) {
    this.fetchImpl = o.fetch ?? fetch;
    this.sleep = o.sleep ?? realSleep;
  }

  get currentEpoch(): number | null {
    return this.epoch;
  }

  private url(path: string): string {
    return `${this.o.baseUrl.replace(/\/$/, "")}/internal/sessions/${encodeURIComponent(this.o.sessionId)}${path}`;
  }

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { raw?: { bytes: Uint8Array; contentType: string }; timeoutMs?: number } = {},
  ): Promise<T> {
    const token = signServiceToken(this.o.secret, { sid: this.o.sessionId, epoch: this.epoch });
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    let payload: RequestInit["body"] | undefined;
    if (opts.raw) {
      headers["content-type"] = opts.raw.contentType;
      payload = opts.raw.bytes as unknown as RequestInit["body"];
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path), {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(opts.timeoutMs ?? this.o.timeoutMs ?? 10_000),
      });
    } catch (e) {
      throw new ApiCallError(0, "network", e instanceof Error ? e.message : String(e));
    }
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (res.ok) return json as T;
    const err = (json.error ?? {}) as { code?: string; message?: string; details?: { reason?: string } };
    if (res.status === 409 && err.code === "stale_agent") throw new SupersededError();
    if (res.status === 409 && err.code === "session_closed") {
      throw new SessionClosedError(err.details?.reason ?? null);
    }
    throw new ApiCallError(res.status, err.code ?? "http_error", err.message ?? `HTTP ${res.status}`);
  }

  /** Retries network errors, 429 and 5xx with exponential backoff; never retries a 4xx. */
  async withRetry<T>(fn: () => Promise<T>, tries = 3, baseMs = 500): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof ApiCallError) || !e.retryable || i >= tries - 1) throw e;
        await this.sleep(baseMs * 2 ** i);
      }
    }
  }

  async bootstrap(): Promise<Bootstrap> {
    this.epoch = null;
    const raw = await this.withRetry(() => this.call<unknown>("GET", "/bootstrap"), 4);
    const b = BootstrapSchema.parse(raw);
    this.epoch = b.epoch;
    return b;
  }

  uploadTurnAudio(idx: number, bytes: Uint8Array, contentType: string) {
    return this.withRetry(() =>
      this.call<{ audio_key: string; audio_file_id: string | null }>(
        "POST",
        `/turns/${idx}/audio`,
        undefined,
        {
          raw: { bytes, contentType },
          timeoutMs: 30_000,
        },
      ),
    );
  }

  saveTurn(turn: TurnIn) {
    return this.call<{ created: boolean }>("POST", "/turns", turn);
  }

  heartbeat(hbSeq: number, billableS: number, usage?: UsageBatch) {
    return this.call<HeartbeatOut>(
      "POST",
      "/heartbeat",
      { hb_seq: hbSeq, billable_s: billableS, ...(usage ? { usage } : {}) },
      { timeoutMs: 5_000 },
    );
  }

  event(fsmSeq: number, kind: EventKind, fsmState: Record<string, unknown>, data?: Record<string, unknown>) {
    return this.call<{ applied: boolean }>("POST", "/events", {
      fsm_seq: fsmSeq,
      kind,
      fsm_state: fsmState,
      data,
    });
  }

  /** Sends a health signal; never throws and never retries, because it only feeds a counter. */
  async signal(sig: Signal): Promise<void> {
    await this.call<unknown>("POST", "/signals", sig, { timeoutMs: 3_000 }).catch(() => undefined);
  }

  end(reason: EndReason, billableS: number, usage?: UsageBatch[]) {
    const body = { reason, billable_s: Math.floor(billableS), ...(usage?.length ? { usage } : {}) };
    return this.withRetry(() => this.call<unknown>("POST", "/end", body), 4);
  }
}
