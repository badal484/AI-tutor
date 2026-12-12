import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ConfigError } from "../../../lib/errors.js";
import { shortHash } from "../../../lib/hash.js";
import { withRetry, type RetryPolicy, type Sleep, realSleep } from "../../../lib/retry.js";
import { MISTAKE_TAXONOMY } from "../../content/taxonomy.js";
import type { JsonLlm } from "../providers/types.js";
import {
  RubricOutSchema,
  type Features,
  type QuestionContext,
  type RubricOut,
  type RubricResult,
  type Transcript,
} from "../types.js";

export const PROMPTS_DIR = fileURLToPath(new URL("../../../../prompts/", import.meta.url));
export const DEFAULT_RUBRIC_FILE = "rubric/v2.md";
export const DEFAULT_DESCRIPTORS_FILE = "descriptors/ielts_speaking_paraphrase_v1.md";

export interface RubricPrompt {
  system: string;
  /** e.g. "rubric/v1#a1b2c3d4e5f6": file name plus a hash of the text, so any edit changes the engine version. */
  version: string;
}

export async function loadRubricPrompt(
  rubricFile = DEFAULT_RUBRIC_FILE,
  descriptorsFile = DEFAULT_DESCRIPTORS_FILE,
  dir = PROMPTS_DIR,
): Promise<RubricPrompt> {
  const template = await readFile(`${dir}${rubricFile}`, "utf8");
  const descriptors = (await readFile(`${dir}${descriptorsFile}`, "utf8"))
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!template.includes("{{DESCRIPTORS}}"))
    throw new ConfigError(`${rubricFile} has no {{DESCRIPTORS}} slot`);
  const system = template.replace("{{DESCRIPTORS}}", descriptors).replace("{{TAXONOMY}}", taxonomyList());
  return { system, version: `${rubricFile.replace(/\.md$/, "")}#${shortHash(system)}` };
}

/** The mistake keys, one line each, for rubric v2's {{TAXONOMY}} slot. */
export function taxonomyList(): string {
  return MISTAKE_TAXONOMY.map((t) => `- ${t.key}: ${t.description}`).join("\n");
}

const criterionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["evidence_for", "evidence_against", "band"],
  properties: {
    evidence_for: { type: "array", items: { type: "string" } },
    evidence_against: { type: "array", items: { type: "string" } },
    band: { type: "number", minimum: 0, maximum: 9 },
  },
};

/** JSON schema sent to the model. Strict-mode friendly: every property required, no extras. */
export const RUBRIC_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["fc", "lr", "gra", "errors", "intelligibility_notes", "pattern_checks"],
  properties: {
    fc: criterionSchema,
    lr: criterionSchema,
    gra: criterionSchema,
    errors: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["quote", "fix", "category", "kind", "severity", "mistake_key"],
        properties: {
          quote: { type: "string" },
          fix: { type: "string" },
          category: { type: "string" },
          kind: { type: "string", enum: ["error", "variety", "style"] },
          severity: { type: "string", enum: ["minor", "major"] },
          mistake_key: { type: "string" },
        },
      },
    },
    intelligibility_notes: { type: "array", items: { type: "string" } },
    pattern_checks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["mistake_key", "used_correctly", "quote"],
        properties: {
          mistake_key: { type: "string" },
          used_correctly: { type: "boolean" },
          quote: { type: "string" },
        },
      },
    },
  },
};

const DELIVERY_FEATURES: (keyof Features)[] = [
  "duration_s",
  "word_count",
  "speech_rate_wpm",
  "articulation_rate",
  "mean_length_of_run",
  "long_pauses_per_min",
  "mean_long_pause_s",
  "mid_clause_pause_ratio",
  "filler_rate",
  "self_repair_rate",
  "discourse_markers",
  "distinct_words",
  "mtld",
  "repeated_content_word_share",
  "above_b1_share",
  "clauses_per_sentence",
  "subordinate_share",
];

export function buildUserMessage(transcript: Transcript, features: Features, ctx: QuestionContext): string {
  const measured = Object.fromEntries(
    DELIVERY_FEATURES.filter((k) => features[k] !== null).map((k) => [k, features[k]]),
  );
  return [
    `IELTS Speaking Part ${ctx.part}.`,
    `Question: ${ctx.question}`,
    "",
    "Transcript (automatic, fillers kept):",
    "<<<",
    transcriptWithFillers(transcript),
    ">>>",
    "",
    "Measured features (rates are per minute unless named per 100 words; pauses in seconds):",
    JSON.stringify(measured),
    ...(ctx.openPatterns?.length
      ? [
          "",
          "Open mistake patterns for this learner (fill pattern_checks only for these keys):",
          ...ctx.openPatterns.map((p) => `- ${p.key}: ${p.description}`),
        ]
      : []),
  ].join("\n");
}

/** The words as spoken, with punctuation, so fillers the formatter may drop stay visible to the rater. */
export function transcriptWithFillers(t: Transcript): string {
  return t.words.length ? t.words.map((w) => w.punctuated).join(" ") : t.text;
}

const normalizeForMatch = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Drop quotes the model did not copy from the transcript, so every piece of evidence is checkable. */
export function keepVerifiedQuotes(
  out: RubricOut,
  transcript: Transcript,
): { out: RubricOut; dropped: number } {
  const hay = ` ${normalizeForMatch(transcriptWithFillers(transcript))} `;
  let dropped = 0;
  const ok = (q: string): boolean => {
    const n = normalizeForMatch(q);
    const found = n.length > 0 && hay.includes(` ${n} `);
    if (!found) dropped += 1;
    return found;
  };
  const crit = (c: RubricOut["fc"]) => ({
    ...c,
    evidence_for: c.evidence_for.filter(ok),
    evidence_against: c.evidence_against.filter(ok),
  });
  const result: RubricOut = {
    fc: crit(out.fc),
    lr: crit(out.lr),
    gra: crit(out.gra),
    errors: out.errors.filter((e) => ok(e.quote)),
    intelligibility_notes: out.intelligibility_notes,
    ...(out.pattern_checks ? { pattern_checks: out.pattern_checks.filter((p) => ok(p.quote)) } : {}),
  };
  return { out: result, dropped };
}

export interface RubricDeps {
  primary: JsonLlm;
  fallback?: JsonLlm | null;
  prompt: RubricPrompt;
  retry?: RetryPolicy;
  sleep?: Sleep;
}

/** LLD step 4: two tries on the primary model, then the fallback model, then fail. */
export const RUBRIC_RETRY: RetryPolicy = { retries: 1, baseDelayMs: 2000, factor: 2, maxDelayMs: 10_000 };

export async function runRubric(
  deps: RubricDeps,
  transcript: Transcript,
  features: Features,
  ctx: QuestionContext,
): Promise<RubricResult> {
  const user = buildUserMessage(transcript, features, ctx);
  const req = {
    system: deps.prompt.system,
    user,
    schemaName: "ielts_speaking_rubric",
    jsonSchema: RUBRIC_JSON_SCHEMA,
    promptVersion: deps.prompt.version,
  };
  const attempt = async (llm: JsonLlm): Promise<RubricResult> => {
    const raw = await withRetry(
      async () => {
        const json = await llm.generateJson(req);
        const parsed = RubricOutSchema.safeParse(json);
        if (!parsed.success) {
          // A schema miss is worth one more try at temperature 0: models occasionally drop a field.
          throw new Error(`Rubric JSON failed validation: ${parsed.error.issues[0]?.message ?? "invalid"}`);
        }
        return parsed.data;
      },
      deps.retry ?? RUBRIC_RETRY,
      deps.sleep ?? realSleep,
    );
    const { out, dropped } = keepVerifiedQuotes(raw, transcript);
    return {
      out,
      provider: llm.provider,
      model: llm.model,
      promptVersion: deps.prompt.version,
      droppedQuotes: dropped,
    };
  };
  try {
    return await attempt(deps.primary);
  } catch (err) {
    if (!deps.fallback || err instanceof ConfigError) throw err;
    return attempt(deps.fallback);
  }
}
