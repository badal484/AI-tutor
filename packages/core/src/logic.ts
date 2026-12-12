import type { Criterion, DisputeReason, Goal, Me, Mode, Overall } from "./types";
import { MODES } from "./types";

/** The lesson the home screen suggests for a learner's goal. */
export const modeForGoal = (g: Goal | null): Mode =>
  g === "interview" ? "interview" : g === "everyday" ? "everyday" : "ielts_coach";

export const isMode = (v: string | null | undefined): v is Mode =>
  !!v && (MODES as readonly string[]).includes(v);

/** Modes a learner can pick on the practice screen (placement is offered from home). */
export const PRACTICE_CHOICES: Mode[] = ["ielts_coach", "ielts_mock", "interview", "everyday"];
export const CRITERIA: Criterion[] = ["fc", "lr", "gra", "pron"];
export const DISPUTE_REASONS: DisputeReason[] = [
  "score_too_low",
  "score_too_high",
  "wrong_transcript",
  "misheard_accent",
  "other",
];
export const TARGET_BANDS = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9];
export const DAILY_MINUTES = [5, 10, 15, 20, 30];
/** Hours a daily practice reminder can be set for, all outside the default quiet hours (21:00 to 08:00). */
export const REMINDER_HOURS = [8, 9, 12, 13, 18, 19, 20] as const;
/** The reminder choice that turns reminders off (stored as reminder_hour null). */
export const NO_REMINDER = -1;
export const VARIETIES = ["international", "us", "uk"] as const;
export const GOALS: Goal[] = ["ielts", "interview", "everyday"];
export const RETENTIONS = [0.8, 0.85, 0.9, 0.95] as const;
export const retentionKey = (r: number) => `memory.retentionLevels.r${Math.round(r * 100)}`;

/** How often the report screen checks again while the report is being written. */
export const REPORT_POLL_MS = 3000;
/** How often the account screen checks whether the data export is ready. */
export const EXPORT_POLL_MS = 4000;
/** How long a learner who fails the age check is kept out on this device. */
export const AGE_BLOCK_MS = 24 * 3600_000;

/** Errors from starting a lesson that the practice screen explains in its own words. */
export const START_PROBLEMS = ["session_active", "minutes_exhausted", "mock_limit"] as const;

/** Where a signed-in learner must go before anything else: the age check and consents, then onboarding. */
export function gate(me: Me): "welcome" | "onboarding" | null {
  if (!me.adult_confirmed || !me.consents.terms) return "welcome";
  if (!me.profile.onboarding_done) return "onboarding";
  return null;
}

/** A band, a likely range or nothing, as the report shows it. */
export function overallLabel(
  o: Overall | null | undefined,
  fmt: (b: number) => string,
): { kind: "band"; text: string } | { kind: "range"; low: string; high: string } | null {
  if (!o) return null;
  if (o.band !== null) return { kind: "band", text: fmt(o.band) };
  if (o.range) return { kind: "range", low: fmt(o.range[0]), high: fmt(o.range[1]) };
  return null;
}

/** The consents a learner can change on the account screen, with their label keys. */
export const ACCOUNT_CONSENTS = [
  ["audio_storage", "account.consentAudio"],
  ["model_improvement", "account.consentImprove"],
  ["marketing", "account.consentMarketing"],
] as const;
