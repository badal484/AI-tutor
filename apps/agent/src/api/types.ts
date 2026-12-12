import { z } from "zod";

/** What the API's bootstrap returns (GET /internal/sessions/:id/bootstrap). Mirrors apps/api. */
export const MODES = ["ielts_mock", "ielts_coach", "interview", "everyday", "placement"] as const;
export type Mode = (typeof MODES)[number];

export const RuntimeConfigSchema = z.object({
  prompt_name: z.string(),
  prompt_version: z.number().int(),
  llm_primary: z.string(),
  llm_fallback: z.string(),
  stt: z.string(),
  stt_fallback: z.string(),
  tts_voice: z.string(),
  tts_fallback: z.string(),
  eager_eot: z.boolean(),
  max_session_s: z.number().int().positive(),
  endpointing_min_delay_s: z.number().positive(),
  endpointing_max_delay_s: z.number().positive(),
  low_level_extra_delay_s: z.number().min(0),
  interruption_min_duration_s: z.number().positive(),
  correction_policy: z.object({
    explicit_every_n_turns: z.number().int().positive(),
    explicit_min_severity: z.number().int().min(1).max(3),
    strictness: z.number().int().min(0).max(2),
  }),
  rolling_summary_every_n_turns: z.number().int().positive(),
  release_variant: z.string(),
});
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

export const PlannedQuestionSchema = z.object({
  id: z.string(),
  part: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  text: z.string(),
  cue: z.array(z.string()).nullable(),
  topic: z.string(),
  skills: z.array(z.string()),
});
export type PlannedQuestion = z.infer<typeof PlannedQuestionSchema>;

export const LessonPlanSchema = z.object({
  mode: z.enum(MODES),
  minutes: z.number(),
  objectives: z.array(z.string()),
  questions: z.array(PlannedQuestionSchema),
  review_items: z.array(
    z.object({
      mistake_key: z.string(),
      prompt: z.string(),
      said: z.string().optional(),
      better: z.string().optional(),
    }),
  ),
  target_structures: z.array(z.string()),
  intro_line: z.string(),
});
export type LessonPlan = z.infer<typeof LessonPlanSchema>;

export const LearnerCardSchema = z.object({
  name: z.string().nullable(),
  goal: z.string().nullable(),
  cefr: z.string().nullable(),
  target_band: z.number().nullable(),
  exam_date: z.string().nullable(),
  first_language: z.string().nullable(),
  target_variety: z.string(),
  voice_accent: z.string().nullable(),
  facts: z.array(z.object({ kind: z.string(), text: z.string() })),
  focus_mistakes: z.array(z.object({ key: z.string(), example: z.string().nullable() })),
});
export type LearnerCard = z.infer<typeof LearnerCardSchema>;

export const BootstrapSchema = z.object({
  session_id: z.string(),
  user_id: z.string(),
  mode: z.enum(MODES),
  epoch: z.number().int(),
  fsm_seq: z.number().int(),
  hb_seq: z.number().int(),
  fsm_state: z.record(z.string(), z.unknown()),
  resume_idx: z.number().int(),
  recent_turns: z.array(
    z.object({
      idx: z.number().int(),
      speaker: z.string(),
      text: z.string(),
      question_id: z.string().nullable(),
      part: z.number().nullable(),
    }),
  ),
  runtime_config: RuntimeConfigSchema,
  plan: LessonPlanSchema,
  learner_card: LearnerCardSchema,
  audio_mode: z.enum(["stored", "transient"]),
  billable_s: z.number(),
  remaining_s: z.number(),
  max_session_s: z.number(),
  first_session: z.boolean().default(false),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export interface TurnWord {
  w: string;
  start_ms: number;
  end_ms: number;
  conf?: number;
}

/** POST /internal/sessions/:id/turns. */
export interface TurnIn {
  idx: number;
  speaker: "student" | "tutor";
  text: string;
  audio_key: string | null;
  audio_file_id: string | null;
  start_ms: number;
  end_ms: number;
  words: TurnWord[];
  question_id: string | null;
  question_text: string | null;
  part: 1 | 2 | 3 | null;
  scoreable: boolean;
  interrupted: boolean;
  latency: Record<string, number> | null;
}

export interface HeartbeatOut {
  applied: boolean;
  continue: boolean;
  reason?: string;
  remaining_s: number;
  warn_low_minutes?: boolean;
}

export const END_REASONS = [
  "completed",
  "user_left",
  "minutes_exhausted",
  "max_duration",
  "agent_error",
  "replaced",
] as const;
export type EndReason = (typeof END_REASONS)[number];

export const EVENT_KINDS = [
  "flag_error",
  "start_drill",
  "drill_result",
  "retry_result",
  "next_question",
  "part_changed",
  "state",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Health signals for the API's metrics (LLD observability). Best effort: a lost one costs a count. */
export type Signal =
  | { kind: "turn_cutoff"; cefr?: string }
  | { kind: "fallback"; adapter: "stt" | "llm" | "tts"; provider?: string }
  | { kind: "provider_error"; provider: string; error_kind: string };
