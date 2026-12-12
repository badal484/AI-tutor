import { describe, expect, it } from "vitest";
import { DEFAULT_GATE, overall, sessionBand } from "../src/modules/assessment/aggregate.js";
import { CRITERIA, type AnswerScore, type Criterion } from "../src/modules/assessment/types.js";

function answer(
  durationS: number,
  bands: Record<Criterion, number>,
  opts: { hw?: number; calibrated?: boolean } = {},
): AnswerScore {
  const hw = opts.hw ?? 0.5;
  return {
    answerId: `a${Math.random()}`,
    engineVersion: "e",
    durationS,
    status: "done",
    criteria: Object.fromEntries(
      CRITERIA.map((c) => [
        c,
        {
          criterion: c,
          raw: bands[c],
          band: bands[c],
          ciLow: bands[c] - hw,
          ciHigh: bands[c] + hw,
          calibrated: opts.calibrated ?? true,
          evidence: [`${c}-q`],
        },
      ]),
    ),
    flags: [],
    createdAt: "2026-12-12T00:00:00Z",
  };
}

const all = (b: number) => ({ fc: b, lr: b, gra: b, pron: b });
const published = { fc: 0.8, lr: 0.8, gra: 0.8, pron: 0.8 };

describe("session aggregation", () => {
  it("weights answers by duration", () => {
    const s = sessionBand([answer(120, all(7)), answer(40, all(5))], "fc")!;
    expect(s.band).toBe(6.5); // (7*120 + 5*40) / 160 = 6.5
    expect(s.answers).toBe(2);
    expect(s.evidence[0]).toBe("fc-q");
  });
  it("skips failed answers and returns null when none scored", () => {
    const failed: AnswerScore = { ...answer(60, all(6)), status: "failed", criteria: {} };
    expect(sessionBand([failed], "fc")).toBeNull();
  });
  it("narrows the interval as answers are added, never below half a band", () => {
    const one = sessionBand([answer(60, all(6), { hw: 1.5 })], "lr")!;
    const four = sessionBand(
      Array.from({ length: 4 }, () => answer(60, all(6), { hw: 1.5 })),
      "lr",
    )!;
    expect(one.ciHigh - one.ciLow).toBe(3);
    expect(four.ciHigh - four.ciLow).toBeLessThan(3);
    expect(four.ciHigh - four.ciLow).toBeGreaterThanOrEqual(1);
  });
});

describe("overall band and the public gate", () => {
  it("shows the band when every criterion is calibrated, agreement is published and there is enough speech", () => {
    const { result } = overall(
      [answer(60, { fc: 6, lr: 6.5, gra: 6, pron: 7 }), answer(60, { fc: 6, lr: 6.5, gra: 6, pron: 7 })],
      {
        ...DEFAULT_GATE,
        published,
      },
    );
    expect(result.gatePassed).toBe(true);
    expect(result.overallBand).toBe(6.5); // mean 6.375 rounds to 6.5
    expect(result.range[0]).toBeLessThanOrEqual(6.5);
    expect(result.range[1]).toBeGreaterThanOrEqual(6.5);
  });
  it("shows only the range below 90 seconds of scored speech", () => {
    const { result } = overall([answer(60, all(6))], { ...DEFAULT_GATE, published });
    expect(result.overallBand).toBeNull();
    expect(result.gateReasons.join(" ")).toMatch(/60 s of scored speech/);
  });
  it("holds the band back while scores are uncalibrated or agreement is below the bar", () => {
    const r1 = overall([answer(100, all(6), { calibrated: false })], { ...DEFAULT_GATE, published }).result;
    expect(r1.overallBand).toBeNull();
    expect(r1.gateReasons.some((r) => r.includes("not calibrated"))).toBe(true);
    const r2 = overall([answer(100, all(6))], {
      ...DEFAULT_GATE,
      published: { ...published, pron: 0.6 },
    }).result;
    expect(r2.gateReasons).toContain("pron: agreement 0.60 below 0.75");
  });
});
