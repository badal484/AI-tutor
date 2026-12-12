import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/lib/errors.js";
import { computeFeatures } from "../src/modules/assessment/features/index.js";
import {
  RUBRIC_JSON_SCHEMA,
  buildUserMessage,
  keepVerifiedQuotes,
  loadRubricPrompt,
  runRubric,
} from "../src/modules/assessment/rubric/rubric.js";
import { FakeLlm, makeTranscript, noSleep, rubricOut, SAMPLE_ANSWER } from "./helpers.js";

const transcript = makeTranscript(SAMPLE_ANSWER);
const features = computeFeatures(transcript);
const ctx = { part: 2 as const, question: "Describe a teacher who influenced you." };
const prompt = { system: "examiner", version: "rubric/test#1" };
const fast = { retries: 1, baseDelayMs: 1, factor: 1, maxDelayMs: 1 };

describe("rubric prompt", () => {
  it("loads the shipped prompt with the descriptors in place and a content-hashed version", async () => {
    const p = await loadRubricPrompt();
    expect(p.system).not.toContain("{{DESCRIPTORS}}");
    expect(p.system).toMatch(/Band 9/i);
    expect(p.system).not.toContain("<!--"); // the maintainer note is stripped
    expect(p.version).toMatch(/^rubric\/v2#[0-9a-f]{12}$/);
    expect(p.system).not.toContain("{{TAXONOMY}}");
    expect(p.system).toContain("article:missing_before_singular_count_noun");
    expect((await loadRubricPrompt()).version).toBe(p.version);
  });
  it("asks for every field in strict mode", () => {
    expect(RUBRIC_JSON_SCHEMA).toMatchObject({
      additionalProperties: false,
      required: ["fc", "lr", "gra", "errors", "intelligibility_notes", "pattern_checks"],
    });
  });
  it("puts the question, the transcript with fillers and the measured features in the user message", () => {
    const msg = buildUserMessage(transcript, features, ctx);
    expect(msg).toContain("Part 2");
    expect(msg).toContain("Describe a teacher");
    expect(msg).toContain("um,");
    expect(msg).toContain("speech_rate_wpm");
    expect(msg).not.toContain("answer_relevance"); // a flag, never a band input
  });
});

describe("runRubric", () => {
  it("returns validated output from the primary model", async () => {
    const llm = new FakeLlm("gemini", "flash", [rubricOut({ fc: 6.5, lr: 7, gra: 6 })]);
    const r = await runRubric(
      { primary: llm, prompt, retry: fast, sleep: noSleep },
      transcript,
      features,
      ctx,
    );
    expect(r).toMatchObject({
      provider: "gemini",
      model: "flash",
      promptVersion: "rubric/test#1",
      droppedQuotes: 0,
    });
    expect(r.out.lr.band).toBe(7);
  });

  it("retries once on a schema miss, then succeeds", async () => {
    const llm = new FakeLlm("gemini", "flash", [{ fc: { band: 6 } }, rubricOut({ fc: 6, lr: 6, gra: 6 })]);
    const r = await runRubric(
      { primary: llm, prompt, retry: fast, sleep: noSleep },
      transcript,
      features,
      ctx,
    );
    expect(llm.calls).toBe(2);
    expect(r.out.fc.band).toBe(6);
  });

  it("rejects bands that are not half-band steps", async () => {
    const bad = rubricOut({ fc: 6.3, lr: 6, gra: 6 });
    const llm = new FakeLlm("gemini", "flash", [bad]);
    await expect(
      runRubric({ primary: llm, prompt, retry: fast, sleep: noSleep }, transcript, features, ctx),
    ).rejects.toThrow(/half-band/);
  });

  it("falls back to the second model after the primary fails twice", async () => {
    const primary = new FakeLlm("gemini", "flash", [new Error("503")]);
    const fallback = new FakeLlm("openai", "mini", [rubricOut({ fc: 5, lr: 5, gra: 5 })]);
    const r = await runRubric(
      { primary, fallback, prompt, retry: fast, sleep: noSleep },
      transcript,
      features,
      ctx,
    );
    expect(primary.calls).toBe(2);
    expect(r.provider).toBe("openai");
  });

  it("does not fall back over a missing key: that needs fixing, not hiding", async () => {
    const primary = new FakeLlm("gemini", "flash", [new ConfigError("GEMINI_API_KEY is not set")]);
    const fallback = new FakeLlm("openai", "mini", [rubricOut({ fc: 5, lr: 5, gra: 5 })]);
    await expect(
      runRubric({ primary, fallback, prompt, retry: fast, sleep: noSleep }, transcript, features, ctx),
    ).rejects.toThrow(/GEMINI_API_KEY/);
    expect(fallback.calls).toBe(0);
  });
});

describe("quote verification", () => {
  it("keeps quotes found in the transcript and drops invented ones", () => {
    const out = rubricOut({ fc: 6, lr: 6, gra: 6 });
    out.fc.evidence_for.push("I have been teaching for twenty years");
    out.errors.push({
      quote: "she give me confidence",
      fix: "she gave me confidence",
      category: "tense",
      kind: "error",
      severity: "minor",
    });
    const { out: kept, dropped } = keepVerifiedQuotes(out, transcript);
    expect(dropped).toBe(2);
    expect(kept.fc.evidence_for).toEqual(["she always encouraged us to read"]);
    expect(kept.errors.map((e) => e.quote)).toEqual(["she taught us English"]);
  });
  it("matches across punctuation and case", () => {
    const out = rubricOut({ fc: 6, lr: 6, gra: 6 }, "WELL I'D LIKE TO DESCRIBE");
    expect(keepVerifiedQuotes(out, transcript).dropped).toBe(0);
  });
});
