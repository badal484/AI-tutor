import { describe, expect, it } from "vitest";
import { ConfigError, NonRetryableError, ProviderError } from "../src/lib/errors.js";
import { aggregateAzureSegments, type AzureSegment } from "../src/modules/assessment/providers/azure.js";
import { DeepgramStt, parseDeepgramResponse } from "../src/modules/assessment/providers/deepgram.js";
import { cosine } from "../src/modules/assessment/providers/llm.js";
import { toneWav } from "./helpers.js";

const deepgramJson = {
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: "Um, I like reading.",
            words: [
              { word: "um", punctuated_word: "Um,", start: 0.1, end: 0.3, confidence: 0.9 },
              { word: "i", punctuated_word: "I", start: 0.5, end: 0.6, confidence: 0.99 },
              { word: "like", punctuated_word: "like", start: 0.6, end: 0.8, confidence: 0.98 },
              { word: "reading", punctuated_word: "reading.", start: 0.8, end: 1.3, confidence: 0.97 },
            ],
          },
        ],
      },
    ],
  },
};

describe("Deepgram", () => {
  it("puts the language in its id, so a new language starts a new transcript cache", () => {
    const en = new DeepgramStt("k", "nova-3", "en");
    const enIn = new DeepgramStt("k", "nova-3", "en-IN");
    expect(en.id).toBe("deepgram:nova-3:en");
    expect(enIn.id).not.toBe(en.id);
  });

  it("parses words, timings and the filler", () => {
    const t = parseDeepgramResponse(deepgramJson, "nova-3");
    expect(t.text).toBe("Um, I like reading.");
    expect(t.words[0]).toEqual({ w: "um", punctuated: "Um,", startMs: 100, endMs: 300, conf: 0.9 });
    expect(t.model).toBe("nova-3");
  });
  it("fails without speech", () => {
    expect(() =>
      parseDeepgramResponse({ results: { channels: [{ alternatives: [{ words: [] }] }] } }, "nova-3"),
    ).toThrow(NonRetryableError);
  });
  it("sends the scoring options and maps HTTP errors", async () => {
    const seen: string[] = [];
    const ok = new DeepgramStt("key", "nova-3", "en", (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify(deepgramJson), { status: 200 });
    }) as typeof fetch);
    await ok.transcribe(toneWav(1));
    expect(seen[0]).toContain("model=nova-3");
    expect(seen[0]).toContain("filler_words=true");

    const status = (s: number) =>
      new DeepgramStt(
        "key",
        "nova-3",
        "en",
        (async () => new Response("{}", { status: s })) as typeof fetch,
      ).transcribe(toneWav(1));
    await expect(status(401)).rejects.toBeInstanceOf(ConfigError);
    await expect(status(400)).rejects.toBeInstanceOf(NonRetryableError);
    await expect(status(503)).rejects.toMatchObject({ retryable: true });
    await expect(status(503)).rejects.toBeInstanceOf(ProviderError);
  });
  it("names the missing key", async () => {
    await expect(new DeepgramStt(undefined, "nova-3", "en").transcribe(toneWav(1))).rejects.toThrow(
      /DEEPGRAM_API_KEY/,
    );
  });
});

describe("Azure pronunciation aggregation", () => {
  const seg = (
    offset: number,
    fluency: number,
    prosody: number | undefined,
    words: [string, number, string][],
  ): AzureSegment => ({
    Duration: 10_000_000 * words.length,
    NBest: [
      {
        PronunciationAssessment: {
          FluencyScore: fluency,
          ...(prosody === undefined ? {} : { ProsodyScore: prosody }),
        },
        Words: words.map(([w, acc, err], i) => ({
          Word: w,
          Offset: offset + i * 10_000_000,
          Duration: 5_000_000,
          PronunciationAssessment: { AccuracyScore: acc, ErrorType: err },
          Phonemes: [
            {
              Phoneme: "t",
              PronunciationAssessment: { AccuracyScore: acc, NBestPhonemes: [{ Phoneme: "d", Score: 80 }] },
            },
          ],
        })),
      },
    ],
  });

  it("combines continuous-mode segments", () => {
    const r = aggregateAzureSegments(
      [
        seg(0, 80, 70, [
          ["the", 100, "None"],
          ["teacher", 60, "Mispronunciation"],
        ]),
        seg(20_000_000, 90, 90, [
          ["was", 90, "None"],
          ["kind", 0, "Omission"],
        ]),
      ],
      "en-US",
    );
    expect(r.accuracy).toBeCloseTo((100 + 60 + 90) / 3, 1); // omission left out
    expect(r.completeness).toBe(75);
    expect(r.fluency).toBe(85);
    expect(r.prosody).toBe(80);
    // sorted [75, 80, 83.3, 85]: 0.4 * 75 + 0.2 * (80 + 83.33 + 85)
    expect(r.pronScore).toBeCloseTo(0.4 * 75 + 0.2 * (80 + 83.333 + 85), 0);
    expect(r.words[1]).toMatchObject({
      word: "teacher",
      errorType: "Mispronunciation",
      offsetMs: 1000,
      durationMs: 500,
    });
    expect(r.words[1]!.phonemes[0]!.nbest[0]).toEqual({ phoneme: "d", score: 80 });
  });

  it("uses the no-prosody weighting outside en-US", () => {
    const r = aggregateAzureSegments([seg(0, 80, undefined, [["hello", 90, "None"]])], "en-GB");
    expect(r.prosody).toBeNull();
    // sorted [80, 90, 100]
    expect(r.pronScore).toBe(0.6 * 80 + 0.2 * 90 + 0.2 * 100);
  });
});

describe("cosine", () => {
  it("is 1 for the same direction and 0 for orthogonal vectors", () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
  });
});
