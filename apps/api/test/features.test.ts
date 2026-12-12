import { describe, expect, it } from "vitest";
import { clauseStats, computeFeatures, isFiller } from "../src/modules/assessment/features/index.js";
import { parseCefrLexicon } from "../src/modules/assessment/features/lexicon.js";
import { mtld } from "../src/modules/assessment/features/mtld.js";
import { makeTranscript, SAMPLE_ANSWER } from "./helpers.js";

describe("timing features", () => {
  it("measures rate, runs and pauses from word timings", () => {
    // 10 words of 300 ms with 50 ms gaps, one 800 ms pause after word 5 (at a clause boundary).
    const t = makeTranscript("one two three four five, | six seven eight nine ten.");
    const f = computeFeatures(t);
    expect(f.word_count).toBe(10);
    // span: 10*300 + 9*50 + 800 = 4250 ms; the pause gap is 850 ms, so speaking time is 3400 ms
    expect(f.duration_s).toBe(4.25);
    expect(f.speech_rate_wpm).toBeCloseTo(10 / (4.25 / 60), 0);
    expect(f.articulation_rate).toBeCloseTo(10 / (3.4 / 60), 0);
    expect(f.mean_length_of_run).toBe(5);
    expect(f.long_pauses_per_min).toBeCloseTo(1 / (4.25 / 60), 1);
    expect(f.mean_long_pause_s).toBe(0.85);
    expect(f.mid_clause_pause_ratio).toBe(0); // the pause follows a comma
  });

  it("counts a long pause inside a clause as mid-clause", () => {
    const f = computeFeatures(makeTranscript("I went to the | market yesterday."));
    expect(f.mid_clause_pause_ratio).toBe(1);
  });

  it("counts fillers but leaves them out of the word count", () => {
    const t = makeTranscript("I um think that, like, it is uh good.");
    const f = computeFeatures(t);
    expect(f.word_count).toBe(6);
    expect(f.filler_rate).toBeCloseTo((3 / 6) * 100, 1);
  });

  it("treats 'like' as a filler only when set off", () => {
    const t = makeTranscript("I like tea and, like, coffee.");
    expect(isFiller(t.words, 1)).toBe(false);
    expect(isFiller(t.words, 4)).toBe(true);
  });

  it("detects self-repairs", () => {
    const f = computeFeatures(makeTranscript("I I think that we went we went home."));
    expect(f.self_repair_rate).toBeGreaterThan(0);
  });
});

describe("language features", () => {
  it("finds discourse markers and clause structure", () => {
    const f = computeFeatures(makeTranscript(SAMPLE_ANSWER));
    expect(f.discourse_markers).toBeGreaterThanOrEqual(3); // well, actually, as a result
    expect(f.sentences).toBe(5);
    expect(f.subordinate_share).toBeGreaterThan(0);
    expect(f.above_b1_share).toBeNull();
    expect(f.answer_relevance).toBeNull();
  });

  it("uses a CEFR list when one is installed", () => {
    const lex = parseCefrLexicon(
      "# word,level\ninfluenced,B2\nteacher,A1\nconfidence,B1\nconfidence,B2\ncareer,B1\n",
    );
    expect(lex.get("confidence")).toBe("B1"); // lowest level wins
    const f = computeFeatures(makeTranscript("The teacher influenced my career and my confidence."), {
      lexicon: lex,
    });
    expect(f.above_b1_share).toBe(0.25);
  });

  it("returns zeros, not NaN, for an empty transcript", () => {
    const f = computeFeatures({ text: "", words: [], provider: "x", model: "x" });
    for (const v of Object.values(f)) if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
  });

  it("splits clauses at subordinators and coordinated subjects", () => {
    const s = clauseStats(makeTranscript("I stayed home because it rained, and I read a book.").words);
    expect(s).toEqual({ sentences: 1, clausesPerSentence: 3, subordinateShare: 1 });
  });
});

describe("mtld", () => {
  it("is low for repetitive text and higher for varied text", () => {
    const rep = Array.from({ length: 100 }, (_, i) => ["the", "cat", "sat"][i % 3]!);
    const varied =
      "the quick brown fox jumps over a lazy dog while seven wizards quietly judge every boxer near my old house today".split(
        " ",
      );
    expect(mtld(rep)).toBeLessThan(10);
    expect(mtld([...varied, ...varied.reverse()])).toBeGreaterThan(mtld(rep));
  });
  it("handles empty input", () => {
    expect(mtld([])).toBe(0);
  });
});
