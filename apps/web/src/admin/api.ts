import { ApiFailure, type Fetcher } from "@ai-tutor/core";
import { API_URL } from "../api.js";

/** An /admin error with the details the API sent along (for example the support refund limit). */
export class AdminFailure extends ApiFailure {
  constructor(
    status: number,
    code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(status, code, message);
  }
}

export type Role = "student" | "support" | "grader" | "admin";
export interface StaffMe {
  id: string;
  email: string | null;
  role: Role;
  aal: "aal1" | "aal2";
  mfa_at: number | null;
}
export interface UserRow {
  id: string;
  email: string | null;
  display_name: string | null;
  role: Role;
  country: string | null;
  created_at: string;
  deleted_at: string | null;
  plan_code: string | null;
  plan_status: string | null;
}
export interface Payment {
  id: string;
  provider: string;
  amount_minor: number;
  currency: string;
  status: string;
  created_at: string;
  refunded_minor: number;
}
export interface UserDetail {
  user: UserRow & { timezone: string | null };
  profile: { goal: string | null; cefr: string | null; target_band: number | null } | null;
  plan: { code: string; status: string; provider: string | null; period_end: string | null };
  minutes: { remaining_seconds: number; used_seconds: number; allowance_seconds: number };
  subscriptions: {
    id: string;
    plan_code: string;
    provider: string;
    status: string;
    period_end: string | null;
    cancel_at: string | null;
    region_mismatch: boolean;
  }[];
  payments: Payment[];
  sessions: {
    id: string;
    mode: string;
    status: string;
    billable_s: number;
    device: string;
    created_at: string;
  }[];
  cost_this_month_usd: number;
  disputes: { id: string; kind: string; reason: string; status: string; created_at: string }[];
  grants: { quantity: number; reason: string; at: string }[];
}
export type RefundReason = "duplicate" | "requested_by_customer" | "service_issue" | "fraudulent" | "other";
export interface GradingItem {
  id: string;
  kind: string;
  question: string | null;
  part: number | null;
  transcript: string | null;
  has_audio: boolean;
  audio_url: string | null;
}
export interface Dispute {
  id: string;
  user_id: string;
  email: string | null;
  kind: string;
  reason: string;
  note: string | null;
  status: "open" | "upheld" | "rejected";
  resolution: string | null;
  created_at: string;
  score: Record<string, unknown> | null;
  turn_text: string | null;
  question_text: string | null;
}
export interface Finding {
  id: string;
  session_id: string | null;
  check_name: string;
  passed: boolean;
  detail: {
    note?: string;
    turns?: number[];
    mode?: string;
    release_variant?: string | null;
    review?: "open" | "confirmed" | "dismissed";
    review_note?: string;
  } | null;
  created_at: string;
  mode?: string | null;
  release_variant?: string | null;
}
export interface FindingRate {
  check_name: string;
  total: number;
  failed: number;
}
export interface FindingTurn {
  idx: number;
  speaker: "student" | "tutor";
  text: string;
}

export type ReleaseKind = "prompt" | "config" | "calibration" | "policy";
export interface Release {
  id: string;
  kind: ReleaseKind;
  target: string;
  from_version: string;
  to_version: string;
  rationale: string;
  gate_results: {
    passed?: boolean;
    checks?: { name: string; passed: boolean; detail: string }[];
    suites?: string[];
    error?: string;
  } | null;
  status: string;
  canary_pct: number | null;
  /** For a draft from the weekly propose_changes job: the problem, its evidence and a suggested edit. */
  proposal?: ReleaseProposal | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
}
export interface ReleaseProposal {
  mode: string;
  problem: string;
  count: number;
  examples: { tutor: string[]; learner: string | null; note: string }[];
  draft: { summary: string; change: string; expected_effect: string } | null;
  drafted_by: string | null;
}
export interface ConfigEntry {
  key: string;
  value?: unknown;
  version: number;
  updated_at: string;
}
export interface Costs {
  from: string;
  to: string;
  group: string[];
  rows: { day?: string; provider?: string; kind?: string; quantity: number; cost_usd: number }[];
  total_usd: number;
  top_users: { user_id: string; email: string | null; plan_code: string; cost_usd: number }[];
  alerts: {
    user_id: string;
    email: string | null;
    plan_code: string;
    cost_usd: number;
    threshold_usd: number;
  }[];
}
export interface AuditEntry {
  id: string;
  actor: string | null;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  target: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  created_at: string;
}

const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1]));
  return s.size ? `?${s}` : "";
};

/** The staff console's client for /admin. Every call sends the staff member's sign-in token. */
export class AdminApi {
  constructor(
    private readonly token: () => Promise<string | null>,
    private readonly base = API_URL,
    private readonly fetcher: Fetcher = (u, i) => fetch(u, i),
  ) {}

  private async raw(path: string, init: RequestInit = {}): Promise<Response> {
    const t = await this.token();
    const headers = new Headers(init.headers);
    if (t) headers.set("authorization", `Bearer ${t}`);
    if (init.body) headers.set("content-type", "application/json");
    const res = await this.fetcher(`${this.base.replace(/\/$/, "")}/admin${path}`, { ...init, headers });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string } & Record<string, unknown>;
      };
      const { code, message, ...details } = body.error ?? {};
      throw new AdminFailure(res.status, code ?? "http_error", message ?? `HTTP ${res.status}`, details);
    }
    return res;
  }
  private get = async <T>(path: string) => (await (await this.raw(path)).json()) as T;
  private send = async <T>(method: string, path: string, body?: unknown, key?: string) =>
    (await (
      await this.raw(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: key ? { "idempotency-key": key } : {},
      })
    ).json()) as T;

  me = () => this.get<StaffMe>("/me");
  searchUsers = (term: string) => this.get<{ users: UserRow[] }>(`/users${q({ q: term })}`);
  user = (id: string) => this.get<UserDetail>(`/users/${encodeURIComponent(id)}`);
  grantMinutes = (id: string, minutes: number, reason: string, key: string) =>
    this.send<{ granted_seconds: number; remaining_seconds: number }>(
      "POST",
      `/users/${encodeURIComponent(id)}/grant-minutes`,
      { minutes, reason },
      key,
    );
  refund = (
    b: { payment_id: string; amount_minor?: number; reason_code: RefundReason; note?: string },
    key: string,
  ) =>
    this.send<{ id: string; status: string; amount_minor: number; currency: string }>(
      "POST",
      "/refunds",
      b,
      key,
    );
  costs = (p: { from?: string; to?: string; group?: string }) => this.get<Costs>(`/costs${q(p)}`);
  configKeys = () => this.get<{ keys: ConfigEntry[] }>("/config");
  config = (key: string) => this.get<ConfigEntry>(`/config/${encodeURIComponent(key)}`);
  putConfig = (key: string, b: { value: unknown; reason: string; expected_version?: number }) =>
    this.send<ConfigEntry>("PUT", `/config/${encodeURIComponent(key)}`, b);
  releases = () => this.get<{ releases: Release[] }>("/releases");
  proposeRelease = (b: {
    kind: ReleaseKind;
    target: string;
    from_version: string;
    to_version: string;
    rationale: string;
    canary_pct?: number;
  }) => this.send<Release>("POST", "/releases", b);
  approveRelease = (id: string) => this.send<Release>("POST", `/releases/${encodeURIComponent(id)}/approve`);
  submitDraft = (id: string, b: { to_version: string; rationale?: string; canary_pct?: number }) =>
    this.send<Release>("POST", `/releases/${encodeURIComponent(id)}/submit`, b);
  dismissDraft = (id: string, reason: string) =>
    this.send<Release>("POST", `/releases/${encodeURIComponent(id)}/dismiss`, { reason });
  rollbackRelease = (id: string, reason?: string) =>
    this.send<Release>("POST", `/releases/${encodeURIComponent(id)}/rollback`, reason ? { reason } : {});
  nextGrading = () => this.get<{ item: GradingItem | null; remaining?: number }>("/grading/next");
  /** The answer's recording, for storage that doesn't sign links: an object URL for the audio player. */
  gradingAudio = async (id: string) =>
    URL.createObjectURL(await (await this.raw(`/grading/${encodeURIComponent(id)}/audio`)).blob());
  grade = (id: string, b: { fc: number; lr: number; gra: number; p: number; note?: string }) =>
    this.send<{ item_id: string }>("POST", `/grading/${encodeURIComponent(id)}`, b);
  disputes = (status: "open" | "all" | "upheld" | "rejected") =>
    this.get<{ disputes: Dispute[] }>(`/disputes${q({ status })}`);
  resolveDispute = (id: string, b: { status: "upheld" | "rejected"; note: string }) =>
    this.send<Dispute>("POST", `/disputes/${encodeURIComponent(id)}/resolve`, b);
  findings = (status: "open" | "all") =>
    this.get<{ findings: Finding[]; last_7_days: FindingRate[] }>(`/findings${q({ status })}`);
  finding = (id: string) =>
    this.get<{ finding: Finding; turns: FindingTurn[] }>(`/findings/${encodeURIComponent(id)}`);
  reviewFinding = (id: string, b: { confirmed: boolean; note: string }) =>
    this.send<Finding>("POST", `/findings/${encodeURIComponent(id)}/review`, b);
  audit = (target?: string) => this.get<{ entries: AuditEntry[] }>(`/audit${q({ target })}`);
}
