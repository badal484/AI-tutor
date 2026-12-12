import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/lib/errors.js";
import { parseCefrLexicon } from "../src/modules/assessment/features/lexicon.js";
import { engineVersions, MemoryStepStore, scoreAnswer } from "../src/modules/assessment/pipeline.js";
import {
  FakeEmbedder,
  FakeLlm,
  fakeDeps,
  makeTranscript,
  rubricOut,
  shiftModel,
  toneWav,
} from "./helpers.js";

const input = {
  answerId: "a1",
  wav: toneWav(1),
  context: { part: 2 as const, question: "Describe a teacher." },
};

describe("scoreAnswer", () => {
  it("runs the five steps and returns provisional bands with evidence", async () => {
    const deps = fakeDeps();
    // Pronunciation evidence needs both signals: Azure scored the word low and the recogniser was unsure.
    deps.stt.transcript.words.find((w) => w.w === "influenced")!.conf = 0.5;
    const s = await scoreAnswer(deps, input);
    expect(s.status).toBe("done");
    expect(s.criteria.fc).toMatchObject({ raw: 6.5, band: 6.5, ciLow: 5.5, ciHigh: 7.5, calibrated: false });
    expect(s.criteria.pron).toMatchObject({ raw: 80, band: 7 }); // 4 + (80 - 50) / 10
    expect(s.criteria.pron!.evidence).toContain("influenced");
    expect(s.criteria.lr!.evidence).toContain("she always encouraged us to read");
    expect(s.flags).toContain("uncalibrated");
    expect(s.engineVersion).toContain("stt=fake-stt:1");
    // Azure gets the STT transcript as its reference text (scripted mode).
    expect(deps.pron.lastReference).toBe(deps.stt.transcript.text);
  });

  it("is idempotent: a second run reuses every stored step", async () => {
    const deps = fakeDeps();
    await scoreAnswer(deps, input);
    await scoreAnswer(deps, input);
    expect(deps.stt.calls).toBe(1);
    expect(deps.pron.calls).toBe(1);
    expect(deps.rubricLlm.calls).toBe(1);
  });

  it("recalibrating reuses provider results and changes only the bands", async () => {
    const steps = new MemoryStepStore();
    const first = fakeDeps({ steps });
    const before = await scoreAnswer(first, input);
    const second = fakeDeps({ steps, calibration: { fc: shiftModel("fc", -1) } });
    const after = await scoreAnswer(second, input);
    expect(second.stt.calls + second.pron.calls + second.rubricLlm.calls).toBe(0);
    expect(after.engineVersion).not.toBe(before.engineVersion);
    expect(after.criteria.fc).toMatchObject({ band: 5.5, calibrated: true, ciLow: 5, ciHigh: 6 });
  });

  it("retries a provider outage and then succeeds", async () => {
    const deps = fakeDeps();
    deps.stt.failTimes = 2;
    const s = await scoreAnswer(deps, input);
    expect(s.status).toBe("done");
    expect(deps.stt.calls).toBe(3);
  });

  it("marks the answer failed with the step when a provider stays down", async () => {
    const deps = fakeDeps();
    deps.stt.failTimes = 10;
    const s = await scoreAnswer(deps, input);
    expect(s).toMatchObject({
      status: "failed",
      failure: { step: "transcribe", message: "temporary outage" },
      criteria: {},
    });
    expect(deps.stt.calls).toBe(4); // first try + 3 retries
  });

  it("fails at once with the setting's name when a key is missing", async () => {
    const deps = fakeDeps({
      rubricLlm: new FakeLlm("gemini", "x", [new ConfigError("GEMINI_API_KEY is not set")]),
    });
    const s = await scoreAnswer(deps, input);
    expect(s.status).toBe("failed");
    expect(s.failure).toEqual({ step: "rubric", message: "GEMINI_API_KEY is not set" });
    expect(s.flags).toEqual(["config_error"]);
  });

  it("rejects corrupt audio before paying any provider", async () => {
    const deps = fakeDeps();
    const s = await scoreAnswer(deps, { ...input, wav: Buffer.from("garbage") });
    expect(s.status).toBe("failed");
    expect(deps.stt.calls).toBe(0);
  });

  it("flags short, off-topic answers and the fallback model", async () => {
    const deps = fakeDeps({
      embedder: new FakeEmbedder([
        [1, 0],
        [0, 1],
      ]),
      rubricLlm: new FakeLlm("gemini", "x", [new Error("down")]),
      rubricFallback: new FakeLlm("openai", "mini", [rubricOut({ fc: 5, lr: 5, gra: 5 })]),
      retry: { rubric: { retries: 0, baseDelayMs: 0, factor: 1, maxDelayMs: 0 } },
    });
    deps.stt.transcript = makeTranscript("I like football very much and I play it every weekend.");
    const s = await scoreAnswer(deps, input);
    expect(s.flags).toEqual(
      expect.arrayContaining(["short_answer", "low_relevance", "rubric_fallback_used"]),
    );
  });

  it("never fails an answer because the relevance check is down", async () => {
    const deps = fakeDeps({ embedder: new FakeEmbedder(new Error("quota")) });
    const s = await scoreAnswer(deps, input);
    expect(s.status).toBe("done");
    expect(s.flags).toContain("relevance_unavailable");
  });

  it("changes only the downstream step keys when one input changes", () => {
    const a = engineVersions(fakeDeps());
    const b = engineVersions(fakeDeps({ rubricPrompt: { system: "v2", version: "rubric/v2#abc" } }));
    expect(b.stepKeys.transcribe).toBe(a.stepKeys.transcribe);
    expect(b.stepKeys.pronounce).toBe(a.stepKeys.pronounce);
    expect(b.stepKeys.features).toBe(a.stepKeys.features);
    expect(b.stepKeys.rubric).not.toBe(a.stepKeys.rubric);
    expect(b.stepKeys.calibrate).not.toBe(a.stepKeys.calibrate);
  });

  it("keys features by the word list's contents, not its size", () => {
    const one = parseCefrLexicon("cat,A1\ndog,B2");
    const two = parseCefrLexicon("cat,A1\ndog,C1");
    const same = parseCefrLexicon("dog,B2\ncat,A1");
    const a = engineVersions(fakeDeps({ lexicon: one }));
    const b = engineVersions(fakeDeps({ lexicon: two }));
    const c = engineVersions(fakeDeps({ lexicon: same }));
    expect(one.size).toBe(two.size);
    expect(b.stepKeys.features).not.toBe(a.stepKeys.features);
    expect(c.stepKeys.features).toBe(a.stepKeys.features);
  });

  it("changes the engine version when only the features inputs change", () => {
    const base = engineVersions(fakeDeps());
    const withList = engineVersions(fakeDeps({ lexicon: parseCefrLexicon("cat,A1") }));
    const otherList = engineVersions(fakeDeps({ lexicon: parseCefrLexicon("cat,B2") }));
    const withRelevance = engineVersions(fakeDeps({ embedder: new FakeEmbedder([]) }));
    expect(withList.stepKeys.transcribe).toBe(base.stepKeys.transcribe);
    expect(withList.engineVersion).not.toBe(base.engineVersion);
    expect(otherList.engineVersion).not.toBe(withList.engineVersion);
    expect(withRelevance.engineVersion).not.toBe(base.engineVersion);
  });
});
