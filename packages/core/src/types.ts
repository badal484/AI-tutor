/** Response shapes of the learner API (/v1), as the API returns them. */

export const MODES = ["ielts_coach", "ielts_mock", "interview", "everyday", "placement"] as const;
export type Mode = (typeof MODES)[number];
export type Goal = "ielts" | "interview" | "everyday";
export type ConsentKind = "terms" | "audio_storage" | "model_improvement" | "marketing";
export type Criterion = "fc" | "lr" | "gra" | "pron";

export interface Me {
  id: string;
  email: string | null;
  display_name: string | null;
  role: string;
  timezone: string | null;
  country: string | null;
  adult_confirmed: boolean;
  target_variety: "international" | "us" | "uk" | null;
  voice_accent: string | null;
  reminder_hour: number | null;
  profile: {
    goal: Goal | null;
    exam_date: string | null;
    target_band: number | null;
    cefr: string | null;
    first_language: string | null;
    accent_group: string | null;
    daily_minutes: number;
    preferences: Record<string, unknown>;
    onboarding_done: boolean;
  };
  consents: Record<ConsentKind, boolean>;
  plan: { code: string; status: string; provider: string | null; period_end: string | null };
  minutes: { remaining_seconds: number; used_seconds: number; allowance_seconds: number; period_end: string };
}

export interface ProfilePatch {
  display_name?: string;
  birth_year?: number;
  timezone?: string;
  country?: string;
  goal?: Goal;
  exam_date?: string | null;
  target_band?: number | null;
  first_language?: string;
  accent_group?: string;
  target_variety?: "international" | "us" | "uk";
  daily_minutes?: number;
  reminder_hour?: number | null;
  onboarding_done?: boolean;
}

export interface Overall {
  band: number | null;
  range: [number, number] | null;
  public?: boolean;
  why_range_only?: string[];
}

export interface Home {
  me: Me;
  last_report: { session_id: string; status: string; overall: Overall | null; at: string } | null;
  streak_days: number;
  due_reviews: number;
  now: string;
}

export interface LessonPreview {
  mode: Mode;
  minutes: number;
  objectives: string[];
  questions: number;
  reviews: number;
  target_structures: string[];
  intro_line: string | null;
}

export interface SessionSummary {
  id: string;
  mode: Mode;
  status: string;
  end_reason: string | null;
  billable_s: number;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  report_status?: string | null;
}

export interface StartedSession {
  session: SessionSummary;
  livekit: { url: string; room: string; token: string; expires_at: string };
  plan: { minutes: number; questions: number; intro_line: string | null };
  remaining_s: number;
}

export interface Correction {
  quote: string;
  fix: string;
  category: string;
  kind: "error" | "variety" | "style";
  severity: "minor" | "major";
  mistake_key?: string;
}

export interface ReportAnswer {
  turn_id: string;
  idx: number;
  part: number | null;
  question: string | null;
  transcript: string;
  status: string;
  bands: Partial<Record<Criterion, number | null>> | null;
  flags: string[];
  corrections: Correction[];
}

export interface Report {
  session_id: string;
  mode: Mode;
  speaking_seconds: number;
  scored_seconds: number;
  overall: Overall;
  criteria: Partial<Record<Criterion, { band: number; range: [number, number] }>>;
  answers: ReportAnswer[];
  unscored_answers: number;
  failed_answers: number;
}

export interface ReportResponse {
  status: string;
  report_version?: number;
  report: Report | null;
  /** The learner's thumbs up (true) or down (false) on the whole lesson, once given. */
  rating?: boolean | null;
}

export interface ProgressPoint {
  session_id: string;
  mode: Mode;
  at: string;
  overall: number | null;
  range: [number, number] | null;
  criteria: Partial<Record<Criterion, number>>;
  scored_seconds: number;
}

export interface MemoryView {
  facts: {
    id: string;
    kind: string;
    text: string;
    quote: string | null;
    confidence: number;
    created_at: string;
  }[];
  mistakes: {
    key: string;
    description: string;
    status: "open" | "practising" | "fixed";
    occurrences: number;
    example: { said: string; better: string } | null;
    last_seen_at: string;
    next_review_at: string | null;
  }[];
  skills: { skill: string; label: string; mastery: number; observations: number }[];
  settings: LearningSettings & { level: string | null };
  due_reviews: number;
}

export interface LearningSettings {
  strictness: 0 | 1 | 2;
  desired_retention: number;
  remember_facts: boolean;
}

export interface Placement {
  cefr: string | null;
  band: number | null;
  created_at: string;
}

export type DisputeReason =
  "score_too_low" | "score_too_high" | "wrong_transcript" | "misheard_accent" | "other";

/** GET /v1/billing/plans: the plans for the learner's price region and the plan they're on, if any. */
export interface BillingPlan {
  code: string;
  name: string;
  price_minor: number;
  currency: string;
  interval: "month" | "year";
  voice_minutes: number;
  mock_tests: number;
  features: Record<string, unknown>;
  /** Card payment through Stripe Checkout is switched on for this plan. */
  stripe: boolean;
  apple_product_id: string | null;
  google_product_id: string | null;
}

export interface BillingPlans {
  region: string;
  current: {
    plan_code: string | null;
    provider: "stripe" | "apple" | "google_play" | string;
    status: string;
    period_end: string | null;
    cancel_at: string | null;
    can_manage_on_web: boolean;
  } | null;
  plans: BillingPlan[];
}

/** POST /v1/billing/iap: what the phone sends after the store confirms a purchase. */
export type PurchaseReceipt =
  | { provider: "apple"; signed_transaction?: string; transaction_id?: string }
  | { provider: "google_play"; purchase_token: string; product_id?: string };
