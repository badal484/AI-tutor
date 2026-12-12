import type { Bootstrap, LessonPlan, Mode, PlannedQuestion, RuntimeConfig } from "../src/api/types.js";

export const CFG: RuntimeConfig = {
  prompt_name: "tutor_live",
  prompt_version: 1,
  llm_primary: "gemini-2.5-flash-lite",
  llm_fallback: "gpt-4o-mini",
  stt: "deepgram:flux-general-en",
  stt_fallback: "deepgram:nova-3",
  tts_voice: "aura-2-thalia-en",
  tts_fallback: "gemini-tts",
  eager_eot: true,
  max_session_s: 1800,
  endpointing_min_delay_s: 0.5,
  endpointing_max_delay_s: 3,
  low_level_extra_delay_s: 0.3,
  interruption_min_duration_s: 0.5,
  correction_policy: { explicit_every_n_turns: 3, explicit_min_severity: 2, strictness: 1 },
  rolling_summary_every_n_turns: 6,
  release_variant: "stable",
};

export const q = (
  id: string,
  part: 1 | 2 | 3 | null,
  text: string,
  topic = "home",
  cue: string[] | null = null,
): PlannedQuestion => ({
  id,
  part,
  text,
  cue,
  topic,
  skills: [],
});

export const MOCK_PLAN: LessonPlan = {
  mode: "ielts_mock",
  minutes: 14,
  objectives: [],
  questions: [
    q("p1a", 1, "Do you live in a house or a flat?", "home"),
    q("p1b", 1, "What do you like about your area?", "home"),
    q("p1c", 1, "Do you enjoy cooking?", "food"),
    q("p2", 2, "Describe a place you like to visit.", "places", [
      "where it is",
      "how often you go",
      "why you like it",
    ]),
    q("p3a", 3, "Why do people like to travel?", "places"),
    q("p3b", 3, "Will tourism grow in the future?", "places"),
  ],
  review_items: [],
  target_structures: [],
  intro_line: "",
};

export function plan(mode: Mode, questions: PlannedQuestion[], extra: Partial<LessonPlan> = {}): LessonPlan {
  return { ...MOCK_PLAN, mode, questions, ...extra };
}

export function bootstrap(over: Partial<Bootstrap> = {}): Bootstrap {
  return {
    session_id: "s1",
    user_id: "u1",
    mode: "ielts_mock",
    epoch: 1,
    fsm_seq: 0,
    hb_seq: 0,
    fsm_state: {},
    resume_idx: 0,
    recent_turns: [],
    runtime_config: CFG,
    plan: MOCK_PLAN,
    learner_card: {
      name: "Asha",
      goal: "ielts",
      cefr: "B1",
      target_band: 7,
      exam_date: null,
      first_language: "hi",
      target_variety: "any",
      voice_accent: null,
      facts: [],
      focus_mistakes: [{ key: "article_missing", example: "I went to market" }],
    },
    audio_mode: "stored",
    billable_s: 0,
    remaining_s: 3600,
    max_session_s: 1800,
    first_session: true,
    ...over,
  };
}
