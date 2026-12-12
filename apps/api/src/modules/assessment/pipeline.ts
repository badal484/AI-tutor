import { roundHalf } from "../../lib/bands.js";
import { ConfigError } from "../../lib/errors.js";
import { shortHash } from "../../lib/hash.js";
import { realSleep, withRetry, type RetryPolicy, type Sleep } from "../../lib/retry.js";
import { parseWav } from "../../lib/wav.js";
import { annotate, inSpan } from "../../platform/tracing.js";
import { meterUsage } from "../../platform/usage-meter.js";
import { applyCalibration, type CalibrationModel } from "./calibration/model.js";
import { computeFeatures, FEATURES_VERSION } from "./features/index.js";
import { lexiconFingerprint, type CefrLexicon } from "./features/lexicon.js";
import { cosine } from "./providers/llm.js";
import type { Embedder, PronunciationAssessor, SpeechToText } from "./providers/types.js";
import { runRubric, type RubricPrompt } from "./rubric/rubric.js";
import type { JsonLlm } from "./providers/types.js";
import type {
  AnswerScore,
  Criterion,
  CriterionResult,
  Features,
  PronResult,
  QuestionContext,
  RubricResult,
  Transcript,
} from "./types.js";

export const STEPS = ["transcribe", "pronounce", "features", "rubric", "calibrate"] as const;
export type Step = (typeof STEPS)[number];

/** Per-step results, the file or table form of assessment_steps. Lets a retry skip finished steps. */
export interface StepStore {
  get<T>(answerId: string, stepKey: string): Promise<T | null>;
  save(answerId: string, stepKey: string, output: unknown): Promise<void>;
}

export class MemoryStepStore implements StepStore {
  readonly data = new Map<string, unknown>();
  async get<T>(answerId: string, stepKey: string): Promise<T | null> {
    return (this.data.get(`${answerId}/${stepKey}`) as T | undefined) ?? null;
  }
  async save(answerId: string, stepKey: string, output: unknown): Promise<void> {
    this.data.set(`${answerId}/${stepKey}`, output);
  }
}

export interface PipelineDeps {
  stt: SpeechToText;
  pron: PronunciationAssessor;
  rubricLlm: JsonLlm;
  rubricFallback?: JsonLlm | null;
  rubricPrompt: RubricPrompt;
  embedder?: Embedder | null;
  lexicon?: CefrLexicon | null;
  calibration: Partial<Record<Criterion, CalibrationModel>>;
  steps: StepStore;
  sleep?: Sleep;
  now?: () => Date;
  retry?: Partial<Record<"transcribe" | "pronounce" | "rubric", RetryPolicy>>;
  /** Flag an answer whose question-answer cosine is below this (a flag only, never a band input). */
  relevanceFlagBelow?: number;
}

/** Retry policies from the LLD step table. */
export const STEP_RETRY = {
  transcribe: { retries: 3, baseDelayMs: 2000, factor: 2, maxDelayMs: 60_000 },
  pronounce: { retries: 3, baseDelayMs: 5000, factor: 2, maxDelayMs: 60_000 },
} satisfies Record<string, RetryPolicy>;

export interface EngineVersions {
  /** Full engine version stored with every score, readable: which engine produced each part. */
  engineVersion: string;
  /** Cache key per step: a step's own version plus every upstream step it depends on. */
  stepKeys: Record<Step, string>;
}

/**
 * Step keys include only what each step depends on, so refitting calibration reuses the stored
 * transcript, Azure result and rubric output instead of paying for them again. The LLD keys steps by
 * the whole engine version; this keeps that guarantee (a key changes whenever an input to it changes).
 */
export function engineVersions(
  deps: Pick<
    PipelineDeps,
    "stt" | "pron" | "rubricLlm" | "rubricPrompt" | "calibration" | "lexicon" | "embedder"
  >,
): EngineVersions {
  const stt = deps.stt.id;
  const pron = `${stt}+${deps.pron.id}`;
  const lex = lexiconFingerprint(deps.lexicon);
  const feat = `${stt}+${FEATURES_VERSION}+${lex}+${deps.embedder?.id ?? "norel"}`;
  const rubric = `${feat}+rubric:${deps.rubricLlm.provider}:${deps.rubricLlm.model}:${deps.rubricPrompt.version}`;
  const cal = (["fc", "lr", "gra", "pron"] as Criterion[])
    .map((c) => `${c}=${deps.calibration[c]?.id ?? "provisional"}`)
    .join(",");
  // Every input that can change a band appears here, so `score --all` never skips an answer whose
  // features (word list, relevance embedder) changed while the other engines stayed the same.
  const engineVersion = `stt=${deps.stt.id}|pron=${deps.pron.id}|features=${FEATURES_VERSION}+${lex}+${deps.embedder?.id ?? "norel"}|rubric=${deps.rubricLlm.provider}:${deps.rubricLlm.model}:${deps.rubricPrompt.version}|cal=${cal}`;
  return {
    engineVersion,
    stepKeys: {
      transcribe: `transcribe-${shortHash(stt)}`,
      pronounce: `pronounce-${shortHash(pron)}`,
      features: `features-${shortHash(feat)}`,
      rubric: `rubric-${shortHash(rubric)}`,
      calibrate: `calibrate-${shortHash(`${rubric}+${pron}+${cal}`)}`,
    },
  };
}

export interface ScoreInput {
  answerId: string;
  wav: Buffer;
  context: QuestionContext;
}

class StepFailure extends Error {
  constructor(
    readonly step: Step,
    override readonly cause: unknown,
  ) {
    super(`${step}: ${(cause as Error).message ?? String(cause)}`);
  }
}

/**
 * The score_answer workflow (LLD assessment pipeline): transcribe → pronounce → features → rubric →
 * calibrate. Idempotent per answer and step key. A step that fails after its retries marks the answer
 * failed ("couldn't score this answer"); a missing key fails at once with the setting's name.
 */
/** A provider id such as "deepgram:nova-3:en" names the provider and model for the usage ledger. */
function meterAudio(id: string, kind: "stt_s" | "assess_s", seconds: number) {
  const [provider = id, model = ""] = id.split(":");
  meterUsage({ kind, provider, model, quantity: seconds });
}

export async function scoreAnswer(deps: PipelineDeps, input: ScoreInput): Promise<AnswerScore> {
  const { engineVersion, stepKeys } = engineVersions(deps);
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? (() => new Date());
  const flags: string[] = [];

  annotate({ engine_version: engineVersion });
  // One child span per step; a step reused from an earlier attempt shows as cached.
  const step = <T>(name: Step, fn: () => Promise<T>): Promise<T> =>
    inSpan(`score.${name}`, { attributes: { step: name } }, async (span) => {
      const done = await deps.steps.get<T>(input.answerId, stepKeys[name]);
      span.setAttribute("cached", done !== null);
      if (done !== null) return done;
      try {
        const out = await fn();
        await deps.steps.save(input.answerId, stepKeys[name], out);
        return out;
      } catch (err) {
        throw new StepFailure(name, err);
      }
    });

  try {
    const audioS = parseWav(input.wav).durationMs / 1000; // corrupt audio fails here, before any provider is paid

    const transcript = await step<Transcript>("transcribe", () =>
      withRetry(
        async () => {
          const t = await deps.stt.transcribe(input.wav);
          meterAudio(deps.stt.id, "stt_s", audioS);
          return t;
        },
        deps.retry?.transcribe ?? STEP_RETRY.transcribe,
        sleep,
      ),
    );

    const pron = await step<PronResult>("pronounce", () =>
      withRetry(
        async () => {
          const p = await deps.pron.assess(input.wav, transcript.text);
          meterAudio(deps.pron.id, "assess_s", audioS);
          return p;
        },
        deps.retry?.pronounce ?? STEP_RETRY.pronounce,
        sleep,
      ),
    );

    const features = await step<Features>("features", async () => {
      let relevance: number | null = null;
      if (deps.embedder) {
        try {
          const [q, a] = await deps.embedder.embed([input.context.question, transcript.text]);
          relevance = q && a ? Math.round(cosine(q, a) * 1000) / 1000 : null;
        } catch (err) {
          if (err instanceof ConfigError) throw err;
          relevance = null; // a flag only: never fail an answer over it
        }
      }
      return computeFeatures(transcript, { lexicon: deps.lexicon ?? null, answerRelevance: relevance });
    });

    const rubric = await step<RubricResult>("rubric", () =>
      runRubric(
        {
          primary: deps.rubricLlm,
          fallback: deps.rubricFallback ?? null,
          prompt: deps.rubricPrompt,
          ...(deps.retry?.rubric ? { retry: deps.retry.rubric } : {}),
          sleep,
        },
        transcript,
        features,
        input.context,
      ),
    );

    const criteria = await step<Partial<Record<Criterion, CriterionResult>>>("calibrate", async () =>
      calibrateAll(rubric, pron, transcript, deps.calibration),
    );

    if (features.duration_s < 20) flags.push("short_answer");
    if (features.answer_relevance !== null && features.answer_relevance < (deps.relevanceFlagBelow ?? 0.45)) {
      flags.push("low_relevance");
    }
    if (deps.embedder && features.answer_relevance === null) flags.push("relevance_unavailable");
    if (rubric.provider !== deps.rubricLlm.provider) flags.push("rubric_fallback_used");
    if (rubric.droppedQuotes > 0) flags.push("unverified_quotes_dropped");
    if (Object.values(criteria).some((c) => !c.calibrated)) flags.push("uncalibrated");

    return {
      answerId: input.answerId,
      engineVersion,
      durationS: features.duration_s,
      status: "done",
      criteria,
      flags,
      createdAt: now().toISOString(),
    };
  } catch (err) {
    const step = err instanceof StepFailure ? err.step : "transcribe";
    const cause = err instanceof StepFailure ? err.cause : err;
    return {
      answerId: input.answerId,
      engineVersion,
      durationS: 0,
      status: "failed",
      failure: { step, message: (cause as Error).message ?? String(cause) },
      criteria: {},
      flags: cause instanceof ConfigError ? ["config_error"] : [],
      createdAt: now().toISOString(),
    };
  }
}

/** Words to surface as pronunciation evidence: Azure scored them low and the recogniser was unsure too. */
export function pronunciationCandidates(pron: PronResult, transcript: Transcript, limit = 5): string[] {
  const conf = new Map<string, number>();
  for (const w of transcript.words) conf.set(w.w, Math.min(conf.get(w.w) ?? 1, w.conf));
  return pron.words
    .filter((w) => w.errorType === "Mispronunciation" || w.accuracy < 60)
    .filter((w) => (conf.get(w.word.toLowerCase()) ?? 0) < 0.7)
    .sort((a, b) => a.accuracy - b.accuracy)
    .slice(0, limit)
    .map((w) => w.word);
}

export function calibrateAll(
  rubric: RubricResult,
  pron: PronResult,
  transcript: Transcript,
  models: Partial<Record<Criterion, CalibrationModel>>,
): Partial<Record<Criterion, CriterionResult>> {
  const out: Partial<Record<Criterion, CriterionResult>> = {};
  for (const c of ["fc", "lr", "gra"] as const) {
    const raw = rubric.out[c].band;
    const cal = applyCalibration(c, raw, models[c] ?? null);
    out[c] = {
      criterion: c,
      raw: roundHalf(raw),
      band: cal.band,
      ciLow: cal.ciLow,
      ciHigh: cal.ciHigh,
      calibrated: cal.calibrated,
      evidence: [...rubric.out[c].evidence_against.slice(0, 3), ...rubric.out[c].evidence_for.slice(0, 2)],
    };
  }
  // Pronunciation: the acoustic score decides; the LLM never sets this band (blueprint rule).
  const cal = applyCalibration("pron", pron.pronScore, models.pron ?? null);
  out.pron = {
    criterion: "pron",
    raw: pron.pronScore,
    band: cal.band,
    ciLow: cal.ciLow,
    ciHigh: cal.ciHigh,
    calibrated: cal.calibrated,
    evidence: pronunciationCandidates(pron, transcript),
  };
  return out;
}
