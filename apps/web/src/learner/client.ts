import { API_URL, ApiFailure } from "../api.js";
import type {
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
} from "./types.js";

/** The policy version the learner agrees to; bump it with the terms and privacy text. */
export const POLICY_VERSION = "2026-12";

export type Fetcher = typeof fetch;

/** Learner API client. The sign-in token comes from the auth provider on every call. */
export class LearnerApi {
  constructor(
    private readonly token: () => Promise<string | null>,
    private readonly base = API_URL,
    private readonly fetcher: Fetcher = (...a) => fetch(...a),
  ) {}

  private async raw(path: string, init: RequestInit = {}): Promise<Response> {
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

  private async send<T>(method: string, path: string, body?: unknown, headers: HeadersInit = {}): Promise<T> {
    return (
      await this.json<T>(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers,
      })
    ).body;
  }

  me = () => this.get<Me>("/v1/me");
  home = () => this.get<Home>("/v1/home");
  patchProfile = (p: ProfilePatch) => this.send<Me>("PATCH", "/v1/me/profile", p);
  consent = (kind: ConsentKind, granted: boolean) =>
    this.send("POST", "/v1/me/consents", { kind, granted, policy_version: POLICY_VERSION });
  nextLesson = (mode: Mode) => this.get<LessonPreview>(`/v1/lessons/next?mode=${encodeURIComponent(mode)}`);
  placement = () => this.get<{ placement: Placement | null }>("/v1/placement");
  startSession = (mode: Mode, opts: { takeover?: boolean; idempotencyKey: string }) =>
    this.send<StartedSession>(
      "POST",
      "/v1/sessions",
      { mode, takeover: opts.takeover ?? false, device: "web" },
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
  /** One answer's recording as a playable URL: a signed link, or the bytes as an object URL. */
  turnAudio = async (id: string, idx: number): Promise<string> => {
    const res = await this.raw(`/v1/sessions/${id}/turns/${idx}/audio`);
    if ((res.headers.get("content-type") ?? "").includes("json"))
      return ((await res.json()) as { url: string }).url;
    return URL.createObjectURL(await res.blob());
  };
  progress = () => this.get<{ points: ProgressPoint[] }>("/v1/progress");
  dispute = (turnId: string, reason: DisputeReason, note?: string) =>
    this.send("POST", "/v1/disputes", { turn_id: turnId, reason, ...(note ? { note } : {}) });
  correctionFeedback = (turnId: string, idx: number, helpful: boolean) =>
    this.send("POST", `/v1/turns/${turnId}/corrections/${idx}/feedback`, { helpful });
  memory = () => this.get<MemoryView>("/v1/me/memory");
  editFact = (id: string, text: string) => this.send("PATCH", `/v1/me/memory/facts/${id}`, { text });
  deleteFact = (id: string) => this.send("DELETE", `/v1/me/memory/facts/${id}`);
  learningSettings = (p: Partial<LearningSettings>) =>
    this.send<LearningSettings>("PATCH", "/v1/me/settings/learning", p);
  requestExport = () =>
    this.send<{ job_id: string }>("POST", "/v1/me/export", undefined, {
      "idempotency-key": crypto.randomUUID(),
    });
  exportStatus = async (id: string) => {
    const res = await this.raw(`/v1/me/exports/${id}`);
    if (res.status === 202) return { ready: false as const };
    return { ready: true as const, url: URL.createObjectURL(await res.blob()) };
  };
  deleteAccount = () => this.send("DELETE", "/v1/me", { confirm: "DELETE" });
}
