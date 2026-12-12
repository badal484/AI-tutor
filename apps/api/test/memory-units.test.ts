import { describe, expect, it } from "vitest";
import { MISTAKE_TAXONOMY, TAXONOMY_BY_KEY, TAXONOMY_FAMILIES } from "../src/modules/content/taxonomy.js";
import { familyOf, mistakeKeyFor } from "../src/modules/memory/classify.js";
import { learnerDay, learnerDayEnd, learnerDayStart, safeZone } from "../src/modules/memory/day.js";
import {
  evictions,
  filterFacts,
  isSensitive,
  nearDuplicate,
  type ProposedFact,
} from "../src/modules/memory/facts.js";
import {
  newCard,
  noEvidence,
  Rating,
  ratingFor,
  retrievability,
  review,
  type MistakeStatus,
  type StoredCard,
} from "../src/modules/memory/fsrs.js";
import { answerOutcome, cohortKey, eloStep, stepToward } from "../src/modules/memory/mastery.js";
import { cleanIntro, templateIntro } from "../src/modules/memory/planner.js";

const DAY = 86_400_000;

describe("mistake taxonomy", () => {
  it("has unique keys and a catch-all for every family", () => {
    expect(TAXONOMY_BY_KEY.size).toBe(MISTAKE_TAXONOMY.length);
    for (const fam of TAXONOMY_FAMILIES) expect(TAXONOMY_BY_KEY.has(`${fam}:other`)).toBe(true);
  });
});

describe("mistake classifier", () => {
  it("keeps a valid specific key", () => {
    expect(mistakeKeyFor({ key: "tense:irregular_past", said: "x", better: "y" })).toBe(
      "tense:irregular_past",
    );
  });

  it("finds a missing article and an irregular past from the words", () => {
    expect(mistakeKeyFor({ said: "I went to market", better: "I went to the market" })).toMatch(/^article:/);
    expect(mistakeKeyFor({ key: "tense:other", said: "I goed home", better: "I went home" })).toMatch(
      /^tense:/,
    );
  });

  it("falls back to the family's catch-all, and to nothing when it can't tell", () => {
    expect(mistakeKeyFor({ key: "Verb tense problem", said: "abc", better: "xyz" })).toBe("tense:other");
    expect(mistakeKeyFor({ said: "abc", better: "xyz" })).toBeNull();
    expect(familyOf("preposition_wrong")).toBe("preposition");
  });
});

describe("FSRS reviews", () => {
  const t0 = new Date("2030-01-01T10:00:00Z");

  it("rates evidence in the blueprint's order", () => {
    expect(ratingFor(noEvidence())).toBeNull();
    expect(ratingFor({ ...noEvidence(), correct_spontaneous_use: true })).toBe(Rating.Easy);
    expect(ratingFor({ ...noEvidence(), correct_in_drill: true, correct_spontaneous_use: true })).toBe(
      Rating.Good,
    );
    expect(ratingFor({ ...noEvidence(), correct_after_hint: true, correct_in_drill: true })).toBe(
      Rating.Hard,
    );
    expect(ratingFor({ ...noEvidence(), recurred_spontaneously: true, correct_in_drill: true })).toBe(
      Rating.Again,
    );
  });

  it("schedules at least a day ahead and treats a new card as least retrievable", () => {
    const c = newCard(t0);
    expect(retrievability(c, t0)).toBe(0);
    const r = review(c, Rating.Good, t0, 0, "open");
    expect(new Date(r.card.due).getTime() - t0.getTime()).toBeGreaterThanOrEqual(DAY);
    expect(r.status).toBe("practising");
    expect(retrievability(r.card, t0)).toBeGreaterThan(0.9);
  });

  it("fixes a mistake after three good reviews with long stability, and Again sends it back", () => {
    let card: StoredCard = newCard(t0);
    let streak = 0;
    let status: MistakeStatus = "open";
    let now = t0;
    for (let i = 0; i < 6 && status !== "fixed"; i++) {
      const r = review(card, Rating.Easy, now, streak, status);
      card = r.card;
      streak = r.goodStreak;
      status = r.status;
      now = new Date(card.due);
    }
    expect(status).toBe("fixed");
    expect(card.stability).toBeGreaterThanOrEqual(21);
    const back = review(card, Rating.Again, now, streak, status);
    expect(back.status).toBe("practising");
    expect(back.goodStreak).toBe(0);
  });
});

describe("skill mastery", () => {
  it("moves toward the outcome, less as observations grow", () => {
    const up = eloStep(0.4, 0.4, 1, 0);
    const upLater = eloStep(0.4, 0.4, 1, 50);
    expect(up).toBeGreaterThan(0.4);
    expect(upLater - 0.4).toBeLessThan(up - 0.4);
    expect(eloStep(0.4, 0.4, 0, 0)).toBeLessThan(0.4);
  });

  it("scores answers and steps CEFR levels one at a time", () => {
    expect(answerOutcome([])).toBe(1);
    expect(answerOutcome([{ severity: "minor" }])).toBe(0.5);
    expect(answerOutcome([{ severity: "major" }])).toBe(0);
    expect(stepToward("A2", "C1")).toBe("B1");
    expect(stepToward("B2", "A1")).toBe("B1");
    expect(stepToward("B1", "B1")).toBe("B1");
    expect(cohortKey("hi", "B1", "ielts")).toBe("hi|B1|ielts");
  });
});

describe("learner day", () => {
  it("rolls over at 4 a.m. local time", () => {
    // 01:00 in Kolkata on Jan 8 is still the learner day of Jan 7.
    expect(learnerDay(new Date("2030-01-07T19:30:00Z"), "Asia/Kolkata")).toBe("2030-01-07");
    expect(learnerDay(new Date("2030-01-07T23:00:00Z"), "Asia/Kolkata")).toBe("2030-01-08");
    expect(learnerDayEnd(new Date("2030-01-07T19:30:00Z"), "Asia/Kolkata").toISOString()).toBe(
      "2030-01-07T22:30:00.000Z",
    );
  });

  it("starts the day at the zone's own 4 a.m., also on the 23-hour day the clocks go forward", () => {
    expect(learnerDayStart(new Date("2030-01-07T19:30:00Z"), "Asia/Kolkata").toISOString()).toBe(
      "2030-01-06T22:30:00.000Z",
    );
    // 03:30 on 10 March 2030 in New York is still the learner day of 9 March, which began at 04:00 EST.
    const at = new Date("2030-03-10T07:30:00Z");
    expect(learnerDayStart(at, "America/New_York").toISOString()).toBe("2030-03-09T09:00:00.000Z");
    expect(learnerDayEnd(at, "America/New_York").toISOString()).toBe("2030-03-10T08:00:00.000Z");
  });

  it("falls back to UTC for an unknown zone", () => {
    expect(safeZone("Not/AZone")).toBe("UTC");
    expect(learnerDay(new Date("2030-01-07T03:00:00Z"), "Not/AZone")).toBe("2030-01-06");
  });
});

describe("learner facts", () => {
  const fact = (text: string, quote: string, extra: Partial<ProposedFact> = {}): ProposedFact => ({
    kind: "interest",
    text,
    quote,
    confidence: 0.8,
    sensitive: false,
    ...extra,
  });
  const learnerText = "I love playing cricket on Sundays. I work as a nurse in Pune. My father is sick.";

  it("keeps only quoted, safe, new facts within the per-session limit", () => {
    const r = filterFacts({
      proposed: [
        fact("Plays cricket on Sundays", "playing cricket on Sundays"),
        fact("Likes football", "I love football"),
        fact("Father is ill", "My father is sick", { kind: "context" }),
        fact("Works as a nurse", "I work as a nurse", { kind: "context" }),
        fact("Lives in Pune", "nurse in Pune", { kind: "context" }),
      ],
      learnerText,
      existing: [{ normalized: "works as a nurse", text: "Works as a nurse" }],
      suppressed: new Set(["lives in pune"]),
    });
    expect(r.kept.map((f) => f.text)).toEqual(["Plays cricket on Sundays"]);
    expect(Object.fromEntries(r.dropped.map((d) => [d.text, d.reason]))).toEqual({
      "Likes football": "unquoted",
      "Father is ill": "sensitive",
      "Works as a nurse": "duplicate",
      "Lives in Pune": "suppressed",
    });
  });

  it("flags sensitive facts and near duplicates", () => {
    expect(isSensitive({ text: "Has diabetes", quote: "I have diabetes", sensitive: false })).toBe(true);
    expect(isSensitive({ text: "Likes tea", quote: "I like tea", sensitive: true })).toBe(true);
    expect(isSensitive({ text: "Likes tea", quote: "I like tea", sensitive: false })).toBe(false);
    expect(nearDuplicate("Plays cricket on Sundays", "plays cricket on sundays!")).toBe(true);
    expect(nearDuplicate("Plays cricket", "Watches films")).toBe(false);
  });

  it("evicts the weakest and oldest facts above the cap", () => {
    const now = new Date("2030-01-01T00:00:00Z");
    const facts = [
      { id: "old", confidence: 0.9, updated_at: new Date(now.getTime() - 365 * DAY) },
      { id: "weak", confidence: 0.2, updated_at: now },
      { id: "good", confidence: 0.9, updated_at: now },
    ];
    expect(evictions(facts, now, 3)).toEqual([]);
    expect(evictions(facts, now, 1).sort()).toEqual(["old", "weak"]);
  });
});

describe("plan phrasing", () => {
  it("has a template intro and rejects an unusable model line", () => {
    const t = templateIntro({ mode: "everyday", review_items: [] }, ["past_narrative"]);
    expect(t.length).toBeGreaterThan(10);
    expect(cleanIntro("", t)).toBe(t);
    expect(cleanIntro("x".repeat(400), t)).toBe(t);
    expect(cleanIntro("  Today we'll practise past tenses.  ", t)).toBe("Today we'll practise past tenses.");
  });
});
