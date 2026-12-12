import { ApiFailure } from "./errors";
import type {
  BillingPlans,
  PurchaseReceipt,
  ConsentKind,
  DisputeReason,
  Home,
  LearningSettings,
  LessonPreview,
  Me,
  MemoryView,
  Mode,
  Placement,
  ProfilePatch,
  ProgressPoint,
  ReportResponse,
  SessionSummary,
  StartedSession,
} from "./types";

/** The policy version the learner agrees to; bump it with the terms and privacy text. */
export const POLICY_VERSION = "2026-12";

export type Fetcher = typeof fetch;

/** A random v4-style id. Only used for idempotency keys, so it needn't be cryptographically strong. */
export function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    return (ch === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** One answer's recording: a signed link the player can open, or the bytes themselves. */
export type TurnAudio = { kind: "url"; url: string } | { kind: "bytes"; blob: Blob };

/** A finished data export: a link to it, or the JSON bytes. */
export type ExportStatus = { ready: false } | { ready: true; blob: Blob };

export interface LearnerApiOptions {
  /** The sign-in token for every call; null means signed out. */
  token: () => Promise<string | null>;
  /** API origin without a trailing slash, for example https://api.example.com. */
  base: string;
  /** Which app is talking ("web", "ios", "android"); stored on the session. */
  device: string;
  fetcher?: Fetcher;
  /** Makes idempotency keys; defaults to `randomId`. */
  newId?: () => string;
}

/** Learner API client (/v1), shared by the web and mobile apps. */
export class LearnerCoreApi {
  private readonly token: () => Promise<string | null>;
  private readonly base: string;
  private readonly device: string;
  private readonly fetcher: Fetcher;
  readonly newId: () => string;

  constructor(o: LearnerApiOptions) {
    this.token = o.token;
    this.base = o.base.replace(/\/$/, "");
    this.device = o.device;
    this.fetcher = o.fetcher ?? ((...a) => fetch(...a));
    this.newId = o.newId ?? randomId;
  }

  protected async raw(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.token();
    if (!token) throw new ApiFailure(401, "signed_out", "Please sign in again");
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const res = await this.fetcher(`${this.base}${path}`, { ...init, headers });
    if (!res.ok) {
      let code = "http_error";
      let message = `Request failed (${res.status})`;
      try {
        const body = (await res.json()) as { error?: { code: string; message: string } };
        if (body.error) ({ code, message } = body.error);
      } catch {
        // not JSON
      }
      throw new ApiFailure(res.status, code, message);
    }
    return res;
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
    const res = await this.raw(path, init);
    return { status: res.status, body: (res.status === 204 ? undefined : await res.json()) as T };
  }

  private async get<T>(path: string): Promise<T> {
    return (await this.json<T>(path)).body;
  }

  private async send<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    return (
      await this.json<T>(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
      })
    ).body;
  }

  me = () => this.get<Me>("/v1/me");
  billingPlans = () => this.get<BillingPlans>("/v1/billing/plans");
  /** A Stripe Checkout link for the plan; the page then goes there to pay. */
  checkout = (planCode: string, idempotencyKey: string) =>
    this.send<{ url: string }>(
      "POST",
      "/v1/billing/checkout",
      { plan_code: planCode },
      { "idempotency-key": idempotencyKey },
    );
  /** Stripe's customer portal, to change the card or cancel a card subscription. */
  billingPortal = () => this.send<{ url: string }>("POST", "/v1/billing/portal");
  /** Report an App Store or Google Play purchase so the server can confirm it with the store. */
  linkPurchase = (receipt: PurchaseReceipt) => this.send<unknown>("POST", "/v1/billing/iap", receipt);
  home = () => this.get<Home>("/v1/home");
  patchProfile = (p: ProfilePatch) => this.send<Me>("PATCH", "/v1/me/profile", p);
  /** Lets the server send this phone notifications, such as the daily practice reminder. */
  registerPushToken = (token: string, platform: "ios" | "android" | "web") =>
    this.send("POST", "/v1/me/push-tokens", { token, platform });
  /** Stops notifications to this phone, for whichever account it was linked to (on sign-out). */
  unregisterPushToken = (token: string) => this.send("DELETE", "/v1/me/push-tokens", { token });
  consent = (kind: ConsentKind, granted: boolean) =>
    this.send("POST", "/v1/me/consents", { kind, granted, policy_version: POLICY_VERSION });
  nextLesson = (mode: Mode) => this.get<LessonPreview>(`/v1/lessons/next?mode=${encodeURIComponent(mode)}`);
  placement = () => this.get<{ placement: Placement | null }>("/v1/placement");
  startSession = (mode: Mode, opts: { takeover?: boolean; idempotencyKey: string }) =>
    this.send<StartedSession>(
      "POST",
      "/v1/sessions",
      { mode, takeover: opts.takeover ?? false, device: this.device },
      { "idempotency-key": opts.idempotencyKey },
    );
  endSession = (id: string) => this.send<{ ended: boolean }>("POST", `/v1/sessions/${id}/end`);
  sessions = (before?: string) =>
    this.get<{ items: SessionSummary[] }>(
      `/v1/sessions${before ? `?before=${encodeURIComponent(before)}` : ""}`,
    );
  report = async (id: string) => {
    const r = await this.json<ReportResponse>(`/v1/sessions/${id}/report`);
    return { ...r.body, pending: r.status === 202 };
  };
  turnAudioSource = async (id: string, idx: number): Promise<TurnAudio> => {
    const res = await this.raw(`/v1/sessions/${id}/turns/${idx}/audio`);
    if ((res.headers.get("content-type") ?? "").includes("json"))
      return { kind: "url", url: ((await res.json()) as { url: string }).url };
    return { kind: "bytes", blob: await res.blob() };
  };
  progress = () => this.get<{ points: ProgressPoint[] }>("/v1/progress");
  dispute = (turnId: string, reason: DisputeReason, note?: string) =>
    this.send("POST", "/v1/disputes", { turn_id: turnId, reason, ...(note ? { note } : {}) });
  rateLesson = (id: string, helpful: boolean) =>
    this.send<{ session_id: string; helpful: boolean }>("PUT", `/v1/sessions/${id}/rating`, { helpful });
  correctionFeedback = (turnId: string, idx: number, helpful: boolean) =>
    this.send("POST", `/v1/turns/${turnId}/corrections/${idx}/feedback`, { helpful });
  memory = () => this.get<MemoryView>("/v1/me/memory");
  editFact = (id: string, text: string) => this.send("PATCH", `/v1/me/memory/facts/${id}`, { text });
  deleteFact = (id: string) => this.send("DELETE", `/v1/me/memory/facts/${id}`);
  learningSettings = (p: Partial<LearningSettings>) =>
    this.send<LearningSettings>("PATCH", "/v1/me/settings/learning", p);
  requestExport = () =>
    this.send<{ job_id: string }>("POST", "/v1/me/export", undefined, { "idempotency-key": this.newId() });
  exportFile = async (id: string): Promise<ExportStatus> => {
    const res = await this.raw(`/v1/me/exports/${id}`);
    if (res.status === 202) return { ready: false };
    return { ready: true, blob: await res.blob() };
  };
  /** The export as text, for apps that hand it to the system share sheet instead of saving a file. */
  exportText = async (id: string): Promise<{ ready: false } | { ready: true; text: string }> => {
    const res = await this.raw(`/v1/me/exports/${id}`);
    if (res.status === 202) return { ready: false };
    return { ready: true, text: await res.text() };
  };
  deleteAccount = () => this.send("DELETE", "/v1/me", { confirm: "DELETE" });
}
