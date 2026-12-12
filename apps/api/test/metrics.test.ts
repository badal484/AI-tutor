import { describe, expect, it } from "vitest";
import { pairMetrics, quadraticWeightedKappa, stdev, wordErrorRate } from "../src/modules/evals/metrics.js";

describe("agreement metrics", () => {
  it("computes exact, within-half, MAE and bias", () => {
    const m = pairMetrics([6, 6.5, 7, 5], [6, 7, 6, 5.25]);
    expect(m.n).toBe(4);
    expect(m.exact).toBe(0.25); // only 6 = 6: the human average 5.25 rounds to 5.5
    expect(m.withinHalf).toBe(0.75);
    expect(m.mae).toBeCloseTo((0 + 0.5 + 1 + 0.25) / 4, 2);
    expect(m.bias).toBeCloseTo((0 - 0.5 + 1 - 0.25) / 4, 2);
  });
  it("is empty-safe", () => {
    expect(pairMetrics([], [])).toMatchObject({ n: 0, withinHalf: null, qwk: null });
  });
  it("QWK is 1 for perfect agreement and below 0 for reversed ratings", () => {
    const a = [4, 5, 6, 7, 8];
    expect(quadraticWeightedKappa(a, a)).toBe(1);
    expect(quadraticWeightedKappa(a, [...a].reverse())!).toBeLessThan(0);
    expect(quadraticWeightedKappa([6, 6], [6, 6])).toBeNull();
  });
  it("QWK matches a hand-worked example", () => {
    // two raters, three items on bands 5, 6, 7 vs 5, 7, 7
    // categories i=10,12,14; expected matrix from marginals; computed independently = 0.8
    expect(quadraticWeightedKappa([5, 6, 7], [5, 7, 7])).toBe(0.8);
  });
  it("stdev and WER", () => {
    expect(stdev([5, 7])).toBe(1);
    expect(stdev([5])).toBeNull();
    expect(wordErrorRate("I went to the market", "I want to the market")).toBe(0.2);
    expect(wordErrorRate("I went to the market.", "i went to the market")).toBe(0);
    expect(wordErrorRate("", "x")).toBeNull();
  });
});
