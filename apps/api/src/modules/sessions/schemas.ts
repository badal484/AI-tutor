import { z } from "zod";
import { MODES } from "../config/runtime.js";

export const CreateSessionSchema = z
  .object({
    mode: z.enum(MODES),
    lesson_code: z.string().max(60).optional(),
    takeover: z.boolean().default(false),
    device: z.string().max(80).optional(),
  })
  .strict();
export type CreateSession = z.infer<typeof CreateSessionSchema>;

const WordSchema = z.object({
  w: z.string().max(100),
  start_ms: z.number().int().min(0),
  end_ms: z.number().int().min(0),
  conf: z.number().min(0).max(1).optional(),
});

export const TurnSchema = z
  .object({
    idx: z.number().int().min(0).max(10_000),
    speaker: z.enum(["student", "tutor"]),
    text: z.string().max(8000),
    audio_key: z.string().max(300).nullable().default(null),
    audio_file_id: z.string().max(200).nullable().default(null),
    start_ms: z.number().int().min(0),
    end_ms: z.number().int().min(0),
    words: z.array(WordSchema).max(3000).default([]),
    question_id: z.uuid().nullable().default(null),
    question_text: z.string().max(1000).nullable().default(null),
    part: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .nullable()
      .default(null),
    scoreable: z.boolean().default(false),
    interrupted: z.boolean().default(false),
    latency: z.record(z.string(), z.number()).nullable().default(null),
  })
  .strict()
  .refine((t) => t.end_ms >= t.start_ms, "end_ms is before start_ms")
  .refine((t) => t.speaker === "student" || !t.scoreable, "only student turns are scoreable");
export type TurnIn = z.infer<typeof TurnSchema>;

/**
 * What the agent's own provider calls used since its last report (LiveKit metrics: LLM tokens, speech
 * seconds, voice characters). Each batch is numbered within the agent's epoch, so a batch the agent
 * sends again after a lost answer is written once.
 */
export const UsageBatchSchema = z
  .object({
    batch: z.number().int().min(1),
    items: z
      .array(
        z
          .object({
            kind: z.enum(["llm_in_tok", "llm_out_tok", "stt_s", "tts_chars"]),
            provider: z.string().regex(/^[a-z0-9_.-]{1,40}$/i),
            model: z.string().regex(/^[a-z0-9_.:/-]{0,80}$/i),
            quantity: z.number().int().min(0).max(100_000_000),
          })
          .strict(),
      )
      .max(24),
  })
  .strict();
export type UsageBatch = z.infer<typeof UsageBatchSchema>;

export const HeartbeatSchema = z
  .object({
    hb_seq: z.number().int().min(1),
    billable_s: z.number().int().min(0), // wall time minus reconnecting time, cumulative for the session
    usage: UsageBatchSchema.optional(),
  })
  .strict();

export const EVENT_KINDS = [
  "flag_error",
  "start_drill",
  "drill_result",
  "retry_result",
  "next_question",
  "part_changed",
  "state",
] as const;
export const EventSchema = z
  .object({
    fsm_seq: z.number().int().min(1),
    kind: z.enum(EVENT_KINDS),
    fsm_state: z.record(z.string(), z.unknown()),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((e) => JSON.stringify(e.fsm_state).length <= 32_000, "fsm_state is too large")
  .refine((e) => JSON.stringify(e.data ?? {}).length <= 4_000, "data is too large");

export const AGENT_END_REASONS = [
  "completed",
  "user_left",
  "minutes_exhausted",
  "max_duration",
  "agent_error",
  "replaced",
] as const;
export const EndSchema = z
  .object({
    reason: z.enum(AGENT_END_REASONS),
    billable_s: z.number().int().min(0).optional(),
    usage: z.array(UsageBatchSchema).max(2).optional(),
  })
  .strict();

const CEFR = new Set(["A1", "A2", "B1", "B2", "C1", "C2"]);
const LABEL = z.string().regex(/^[a-z0-9_.:-]{1,40}$/i, "a short provider or error name");

/**
 * Health signals from the agent (LLD observability): counted in metrics only, never stored, and not
 * ordered by fsm_seq, so a late or repeated one changes nothing but a counter.
 */
export const SignalSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("turn_cutoff"),
      // Any other level reads as "unknown", so a label can never grow past these seven.
      cefr: z
        .string()
        .max(8)
        .optional()
        .transform((v) => (v && CEFR.has(v) ? v : "unknown")),
    })
    .strict(),
  z
    .object({
      kind: z.literal("fallback"),
      adapter: z.enum(["stt", "llm", "tts"]),
      provider: LABEL.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("provider_error"), provider: LABEL, error_kind: LABEL }).strict(),
]);
export type Signal = z.infer<typeof SignalSchema>;
