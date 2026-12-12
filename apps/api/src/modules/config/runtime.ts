import { z } from "zod";

export const MODES = ["ielts_mock", "ielts_coach", "interview", "everyday", "placement"] as const;
export type Mode = (typeof MODES)[number];

/**
 * Everything that decides how one session behaves, resolved once at session start and frozen for the
 * session's life, so a learner never hears two prompt versions in one conversation (LLD config section).
 */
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
  low_level_extra_delay_s: z.number().min(0), // added for CEFR A2/B1 learners, who pause mid-sentence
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

const base = {
  prompt_name: "tutor_live",
  prompt_version: 1,
  llm_primary: "gemini-2.5-flash-lite",
  llm_fallback: "gpt-4o-mini",
  stt: "deepgram:flux-general-en",
  stt_fallback: "deepgram:nova-3",
  tts_voice: "aura-2-thalia-en",
  tts_fallback: "gemini-tts",
  eager_eot: true,
  max_session_s: 20 * 60,
  endpointing_min_delay_s: 0.5,
  endpointing_max_delay_s: 3.0,
  low_level_extra_delay_s: 0.3,
  interruption_min_duration_s: 0.5,
  correction_policy: { explicit_every_n_turns: 4, explicit_min_severity: 2, strictness: 1 },
  rolling_summary_every_n_turns: 6,
  release_variant: "stable",
} satisfies RuntimeConfig;

/** Code defaults; app_config's runtime:<mode> rows override any field without a deploy. */
export const DEFAULT_RUNTIME: Record<Mode, RuntimeConfig> = {
  ielts_mock: { ...base, prompt_name: "examiner_mock", max_session_s: 16 * 60 },
  ielts_coach: { ...base },
  interview: { ...base, prompt_name: "interview_coach" },
  everyday: { ...base, prompt_name: "everyday_chat" },
  placement: { ...base, prompt_name: "placement", max_session_s: 7 * 60 },
};
