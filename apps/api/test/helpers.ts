import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeWav } from "../src/lib/wav.js";
import type { CalibrationModel } from "../src/modules/assessment/calibration/model.js";
import { MemoryStepStore, type PipelineDeps } from "../src/modules/assessment/pipeline.js";
import type {
  Embedder,
  JsonLlm,
  PronunciationAssessor,
  SpeechToText,
} from "../src/modules/assessment/providers/types.js";
import type { PronResult, RubricOut, Transcript, Word } from "../src/modules/assessment/types.js";

/** A sine tone as a 16 kHz mono WAV: real audio bytes without shipping a recording. */
export function toneWav(seconds: number, hz = 220, rate = 16000): Buffer {
  const n = Math.round(seconds * rate);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / rate);
  return encodeWav(s, rate);
}

/**
 * Build a transcript from text. Each word takes wordMs; "|" marks a pause of pauseMs (e.g. "I went | to").
 * Punctuation stays on the punctuated form.
 */
export function makeTranscript(
  text: string,
  opts: { wordMs?: number; gapMs?: number; pauseMs?: number } = {},
): Transcript {
  const wordMs = opts.wordMs ?? 300;
  const gapMs = opts.gapMs ?? 50;
  const pauseMs = opts.pauseMs ?? 800;
  const words: Word[] = [];
  let t = 0;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    if (tok === "|") {
      t += pauseMs;
      continue;
    }
    const w = tok.toLowerCase().replace(/[^a-z0-9']/g, "");
    words.push({ w, punctuated: tok, startMs: t, endMs: t + wordMs, conf: 0.95 });
    t += wordMs + gapMs;
  }
  return { text: words.map((w) => w.punctuated).join(" "), words, provider: "fake", model: "fake-1" };
}

export const SAMPLE_ANSWER =
  "Well, I'd like to describe a teacher who really influenced me. | Her name was Mrs Rao and she taught us English when I was in secondary school. " +
  "What I remember most is that she always encouraged us to read, um, books that we chose ourselves, because she believed that reading for pleasure builds vocabulary. " +
  "Actually, I was quite shy at the time, | but she gave me confidence by asking me to read aloud in class. " +
  "As a result, I started to enjoy speaking in front of people, and I think that's why I chose a career where I present ideas every day.";

export function pronResult(score = 80): PronResult {
  return {
    locale: "en-US",
    accuracy: score,
    fluency: score,
    prosody: score,
    completeness: 100,
    pronScore: score,
    words: [
      {
        word: "influenced",
        accuracy: 40,
        errorType: "Mispronunciation",
        offsetMs: 2000,
        durationMs: 400,
        phonemes: [],
      },
      { word: "teacher", accuracy: 95, errorType: "None", offsetMs: 1000, durationMs: 300, phonemes: [] },
    ],
    segments: 1,
  };
}

export function rubricOut(
  bands: { fc: number; lr: number; gra: number },
  quote = "she always encouraged us to read",
): RubricOut {
  const c = (band: number) => ({ evidence_for: [quote], evidence_against: [], band });
  return {
    errors: [
      {
        quote: "she taught us English",
        fix: "she taught us English",
        category: "none",
        kind: "variety",
        severity: "minor",
      },
    ],
    fc: c(bands.fc),
    lr: c(bands.lr),
    gra: c(bands.gra),
    intelligibility_notes: [],
  };
}

export class FakeStt implements SpeechToText {
  readonly id = "fake-stt:1";
  calls = 0;
  failTimes = 0;
  constructor(public transcript: Transcript) {}
  async transcribe(): Promise<Transcript> {
    this.calls++;
    if (this.calls <= this.failTimes) throw new Error("temporary outage");
    return this.transcript;
  }
}

export class FakePron implements PronunciationAssessor {
  readonly id = "fake-pa:en-US";
  calls = 0;
  lastReference = "";
  constructor(public result: PronResult = pronResult()) {}
  async assess(_wav: Buffer, ref: string): Promise<PronResult> {
    this.calls++;
    this.lastReference = ref;
    return this.result;
  }
}

export class FakeLlm implements JsonLlm {
  calls = 0;
  requests: { system: string; user: string }[] = [];
  constructor(
    readonly provider: string,
    readonly model: string,
    private readonly responses: (unknown | Error)[],
  ) {}
  async generateJson(req: { system: string; user: string }): Promise<unknown> {
    this.requests.push(req);
    const r = this.responses[Math.min(this.calls, this.responses.length - 1)];
    this.calls++;
    if (r instanceof Error) throw r;
    return structuredClone(r);
  }
}

export class FakeEmbedder implements Embedder {
  readonly id = "fake-embed:1";
  constructor(private readonly vectors: number[][] | Error) {}
  async embed(): Promise<number[][]> {
    if (this.vectors instanceof Error) throw this.vectors;
    return this.vectors;
  }
}

export const noSleep = async () => undefined;

export function fakeDeps(
  over: Partial<PipelineDeps> = {},
): PipelineDeps & { stt: FakeStt; pron: FakePron; rubricLlm: FakeLlm } {
  return {
    stt: new FakeStt(makeTranscript(SAMPLE_ANSWER, { wordMs: 380 })),
    pron: new FakePron(),
    rubricLlm: new FakeLlm("gemini", "fake-flash", [rubricOut({ fc: 6.5, lr: 7, gra: 6 })]),
    rubricFallback: null,
    rubricPrompt: { system: "You are an examiner.", version: "rubric/test#000" },
    embedder: null,
    lexicon: null,
    calibration: {},
    steps: new MemoryStepStore(),
    sleep: noSleep,
    now: () => new Date("2026-12-12T00:00:00Z"),
    ...over,
  } as PipelineDeps & { stt: FakeStt; pron: FakePron; rubricLlm: FakeLlm };
}

/** A calibration model that shifts every raw band up by `shift`, for tests. */
export function shiftModel(
  criterion: "fc" | "lr" | "gra" | "pron",
  shift: number,
  id = `cal_${criterion}_test`,
): CalibrationModel {
  return {
    id,
    criterion,
    stage: "isotonic",
    model: { xs: [0, 100], ys: [0 + shift, 100 + shift] },
    intervals: [{ bucketLow: 0, bucketHigh: 9.01, halfWidth: 0.5 }],
    defaultHalfWidth: 0.5,
    trainSetVersion: "train-test",
    status: "live",
    metrics: { nTrain: 40, nCalibration: 10, maeCalibration: 0.3 },
    createdAt: "2026-12-12T00:00:00Z",
  };
}

export async function tempDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "ai-tutor-test-"));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
