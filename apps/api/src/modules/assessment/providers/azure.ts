import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { ConfigError, NonRetryableError, ProviderError } from "../../../lib/errors.js";
import type { PhonemeScore, PronResult, PronWord } from "../types.js";
import type { PronunciationAssessor } from "./types.js";

/**
 * Azure Pronunciation Assessment in scripted mode with the STT transcript as ReferenceText (Microsoft's
 * advice for unscripted speech), HundredMark, phoneme granularity, IPA with 5 n-best phonemes, prosody on.
 *
 * It always uses continuous recognition. The LLD keeps single-shot for answers under 30 s, but
 * single-shot stops at the first long silence, which would cut a hesitant short answer; continuous
 * handles both lengths. Miscue is off in both cases, because the reference is the learner's own words.
 */
export class AzurePronunciation implements PronunciationAssessor {
  readonly id: string;

  constructor(
    private readonly key: string | undefined,
    private readonly region: string | undefined,
    private readonly locale = "en-US",
    private readonly timeoutMs = 180_000,
  ) {
    this.id = `azure-pa:${locale}`;
  }

  async assess(wav: Buffer, referenceText: string): Promise<PronResult> {
    if (!this.key || !this.region)
      throw new ConfigError("AZURE_SPEECH_KEY and AZURE_SPEECH_REGION must be set");
    if (!referenceText.trim())
      throw new NonRetryableError("Pronunciation needs a non-empty reference transcript");

    const speechConfig = sdk.SpeechConfig.fromSubscription(this.key, this.region);
    speechConfig.speechRecognitionLanguage = this.locale;
    speechConfig.outputFormat = sdk.OutputFormat.Detailed;
    const audioConfig = sdk.AudioConfig.fromWavFileInput(wav);
    const pa = new sdk.PronunciationAssessmentConfig(
      referenceText,
      sdk.PronunciationAssessmentGradingSystem.HundredMark,
      sdk.PronunciationAssessmentGranularity.Phoneme,
      false,
    );
    pa.phonemeAlphabet = "IPA";
    pa.nbestPhonemeCount = 5;
    // Prosody is supported for en-US only (verified in the LLD); asking for it elsewhere is an error.
    if (this.locale === "en-US") pa.enableProsodyAssessment = true;

    const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
    pa.applyTo(recognizer);

    const segments: string[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new ProviderError("Azure assessment timed out", "azure", true)),
          this.timeoutMs,
        );
        const done = (err?: Error) => {
          clearTimeout(timer);
          recognizer.stopContinuousRecognitionAsync(
            () => (err ? reject(err) : resolve()),
            () => (err ? reject(err) : resolve()),
          );
        };
        recognizer.recognized = (_s, e) => {
          if (e.result.reason === sdk.ResultReason.RecognizedSpeech) {
            const json = e.result.properties.getProperty(sdk.PropertyId.SpeechServiceResponse_JsonResult);
            if (json) segments.push(json);
          }
        };
        recognizer.canceled = (_s, e) => {
          if (e.reason === sdk.CancellationReason.EndOfStream) return done();
          done(mapCancellation(e.errorCode, e.errorDetails));
        };
        recognizer.sessionStopped = () => done();
        recognizer.startContinuousRecognitionAsync(
          () => undefined,
          (msg) => done(new ProviderError(`Azure failed to start: ${msg}`, "azure", true)),
        );
      });
    } finally {
      recognizer.close();
    }
    if (segments.length === 0) throw new NonRetryableError("Azure recognised no speech in the recording");
    return aggregateAzureSegments(
      segments.map((s) => JSON.parse(s) as AzureSegment),
      this.locale,
    );
  }
}

function mapCancellation(code: sdk.CancellationErrorCode, details: string): Error {
  switch (code) {
    case sdk.CancellationErrorCode.AuthenticationFailure:
    case sdk.CancellationErrorCode.Forbidden:
      return new ConfigError(`Azure rejected the key or region: ${details}`);
    case sdk.CancellationErrorCode.BadRequestParameters:
      return new NonRetryableError(`Azure could not process the request: ${details}`);
    default:
      return new ProviderError(
        `Azure cancelled (${sdk.CancellationErrorCode[code]}): ${details}`,
        "azure",
        true,
      );
  }
}

// ---- Parsing (pure, unit tested against fixtures in the shape Azure documents) ----

interface AzurePa {
  AccuracyScore?: number;
  FluencyScore?: number;
  ProsodyScore?: number;
  CompletenessScore?: number;
  PronScore?: number;
  ErrorType?: string;
  NBestPhonemes?: { Phoneme: string; Score: number }[];
}
export interface AzureSegment {
  Duration?: number; // 100 ns ticks
  NBest?: {
    PronunciationAssessment?: AzurePa;
    Words?: {
      Word: string;
      Offset?: number;
      Duration?: number;
      PronunciationAssessment?: AzurePa;
      Phonemes?: { Phoneme: string; PronunciationAssessment?: AzurePa }[];
    }[];
  }[];
}

const TICKS_PER_MS = 10_000;

/**
 * Combine the segments of one continuous assessment. Accuracy is the mean over words (insertions left
 * out), fluency and prosody are weighted by segment duration, completeness is the share of reference
 * words not omitted, and PronScore uses the weighting in Microsoft's continuous-mode sample
 * (lowest score 0.4, the others 0.2 each; without prosody 0.6, 0.2, 0.2).
 */
export function aggregateAzureSegments(segments: AzureSegment[], locale: string): PronResult {
  const words: PronWord[] = [];
  let fluencyW = 0;
  let prosodyW = 0;
  let durTotal = 0;
  let prosodyDur = 0;
  for (const seg of segments) {
    const best = seg.NBest?.[0];
    if (!best) continue;
    const segWords = best.Words ?? [];
    const dur = seg.Duration ?? segWords.reduce((s, w) => s + (w.Duration ?? 0), 0);
    const pa = best.PronunciationAssessment ?? {};
    if (pa.FluencyScore !== undefined) {
      fluencyW += pa.FluencyScore * dur;
      durTotal += dur;
    }
    if (pa.ProsodyScore !== undefined) {
      prosodyW += pa.ProsodyScore * dur;
      prosodyDur += dur;
    }
    for (const w of segWords) {
      const wpa = w.PronunciationAssessment ?? {};
      words.push({
        word: w.Word,
        accuracy: wpa.AccuracyScore ?? 0,
        errorType: wpa.ErrorType ?? "None",
        offsetMs: Math.round((w.Offset ?? 0) / TICKS_PER_MS),
        durationMs: Math.round((w.Duration ?? 0) / TICKS_PER_MS),
        phonemes: (w.Phonemes ?? []).map((p): PhonemeScore => ({
          phoneme: p.Phoneme,
          accuracy: p.PronunciationAssessment?.AccuracyScore ?? 0,
          nbest: (p.PronunciationAssessment?.NBestPhonemes ?? []).map((n) => ({
            phoneme: n.Phoneme,
            score: n.Score,
          })),
        })),
      });
    }
  }
  const scored = words.filter((w) => w.errorType !== "Insertion" && w.errorType !== "Omission");
  const accuracy = scored.length ? scored.reduce((s, w) => s + w.accuracy, 0) / scored.length : 0;
  const reference = words.filter((w) => w.errorType !== "Insertion");
  const completeness = reference.length
    ? (100 * reference.filter((w) => w.errorType !== "Omission").length) / reference.length
    : 0;
  const fluency = durTotal ? fluencyW / durTotal : 0;
  const prosody = prosodyDur ? prosodyW / prosodyDur : null;

  const parts = [accuracy, fluency, completeness, ...(prosody === null ? [] : [prosody])].sort(
    (a, b) => a - b,
  );
  const pronScore =
    prosody === null
      ? parts[0]! * 0.6 + parts[1]! * 0.2 + parts[2]! * 0.2
      : parts[0]! * 0.4 + parts[1]! * 0.2 + parts[2]! * 0.2 + parts[3]! * 0.2;

  const r = (x: number) => Math.round(x * 10) / 10;
  return {
    locale,
    accuracy: r(accuracy),
    fluency: r(fluency),
    prosody: prosody === null ? null : r(prosody),
    completeness: r(completeness),
    pronScore: r(pronScore),
    words,
    segments: segments.length,
  };
}
