import { z } from "zod";

export const CRITERIA = ["fc", "lr", "gra", "pron"] as const;
export type Criterion = (typeof CRITERIA)[number];
export const CRITERION_NAMES: Record<Criterion, string> = {
  fc: "Fluency and coherence",
  lr: "Lexical resource",
  gra: "Grammatical range and accuracy",
  pron: "Pronunciation",
};

/** One recognised word with timings in milliseconds from the start of the answer. */
export interface Word {
  w: string; // the word as spoken, lower case, no punctuation ("um" kept)
  punctuated: string; // with punctuation and casing, as smart_format returns it
  startMs: number;
  endMs: number;
  conf: number;
}

export interface Transcript {
  text: string;
  words: Word[];
  provider: string;
  model: string;
}

export interface PhonemeScore {
  phoneme: string;
  accuracy: number;
  nbest: { phoneme: string; score: number }[];
}

export interface PronWord {
  word: string;
  accuracy: number;
  errorType: string; // None | Mispronunciation | Omission | Insertion | UnexpectedBreak | MissingBreak | Monotone
  offsetMs: number;
  durationMs: number;
  phonemes: PhonemeScore[];
}

export interface PronResult {
  locale: string;
  accuracy: number; // 0 to 100
  fluency: number;
  prosody: number | null; // en-US only
  completeness: number;
  pronScore: number;
  words: PronWord[];
  segments: number;
}

export interface Features {
  duration_s: number;
  word_count: number;
  speech_rate_wpm: number;
  articulation_rate: number; // words per minute of speaking time (pauses over 250 ms removed)
  mean_length_of_run: number;
  long_pauses_per_min: number;
  mean_long_pause_s: number;
  mid_clause_pause_ratio: number;
  filler_rate: number; // per 100 words
  self_repair_rate: number; // per 100 words
  discourse_markers: number; // distinct
  distinct_words: number;
  mtld: number;
  repeated_content_word_share: number;
  above_b1_share: number | null; // null until a CEFR word list is installed
  sentences: number;
  clauses_per_sentence: number;
  subordinate_share: number;
  answer_relevance: number | null; // cosine; null without an embeddings provider
}

/** A flagged item. Only kind "error" may count against a band (Global-readiness review, item 2). */
export const FlaggedItemSchema = z.object({
  quote: z.string(),
  fix: z.string(),
  category: z.string(),
  kind: z.enum(["error", "variety", "style"]),
  severity: z.enum(["minor", "major"]),
  /** A mistake taxonomy key (rubric v2), or "other"; learner memory re-checks it deterministically. */
  mistake_key: z.string().optional(),
});
export type FlaggedItem = z.infer<typeof FlaggedItemSchema>;

/** Rubric v2: was one of the learner's open mistake patterns used correctly in this answer? */
export const PatternCheckSchema = z.object({
  mistake_key: z.string(),
  used_correctly: z.boolean(),
  quote: z.string(),
});
export type PatternCheck = z.infer<typeof PatternCheckSchema>;

export const RawCriterionSchema = z.object({
  evidence_for: z.array(z.string()),
  evidence_against: z.array(z.string()),
  band: z
    .number()
    .min(0)
    .max(9)
    .refine((b) => Number.isInteger(b * 2), "band must be a half-band step"),
});
export type RawCriterion = z.infer<typeof RawCriterionSchema>;

export const RubricOutSchema = z.object({
  errors: z.array(FlaggedItemSchema),
  fc: RawCriterionSchema,
  lr: RawCriterionSchema,
  gra: RawCriterionSchema,
  intelligibility_notes: z.array(z.string()),
  pattern_checks: z.array(PatternCheckSchema).optional(),
});
export type RubricOut = z.infer<typeof RubricOutSchema>;

export interface RubricResult {
  out: RubricOut;
  provider: string;
  model: string;
  promptVersion: string;
  droppedQuotes: number; // evidence quotes not found in the transcript, removed
}

export interface CriterionResult {
  criterion: Criterion;
  raw: number; // LLM raw band (fc, lr, gra) or Azure PronScore 0..100 (pron)
  band: number; // calibrated half band
  ciLow: number;
  ciHigh: number;
  calibrated: boolean; // false = provisional mapping, no human-fitted model yet
  evidence: string[];
}

export interface AnswerScore {
  answerId: string;
  engineVersion: string;
  durationS: number;
  status: "done" | "failed";
  failure?: { step: string; message: string };
  criteria: Partial<Record<Criterion, CriterionResult>>;
  flags: string[]; // e.g. "low_relevance", "short_answer"
  createdAt: string;
}

export interface QuestionContext {
  part: 1 | 2 | 3;
  question: string;
  /** The learner's top open mistake keys, so the rubric can check for correct use (rubric v2). */
  openPatterns?: { key: string; description: string }[];
}
