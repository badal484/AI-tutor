import { roundHalf } from "../../lib/bands.js";

export interface PairMetrics {
  n: number;
  exact: number | null; // share where predicted band equals the reference rounded to a half band
  withinHalf: number | null; // share with |predicted − reference| ≤ 0.5
  mae: number | null;
  bias: number | null; // mean of predicted − reference: positive means the AI scores high
  qwk: number | null; // quadratic weighted kappa on half-band categories
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Compare predicted bands with reference bands (a human average or another grader). */
export function pairMetrics(pred: number[], ref: number[]): PairMetrics {
  const n = Math.min(pred.length, ref.length);
  if (n === 0) return { n: 0, exact: null, withinHalf: null, mae: null, bias: null, qwk: null };
  let exact = 0;
  let within = 0;
  let abs = 0;
  let signed = 0;
  for (let i = 0; i < n; i++) {
    const d = pred[i]! - ref[i]!;
    if (pred[i] === roundHalf(ref[i]!)) exact += 1;
    if (Math.abs(d) <= 0.5 + 1e-9) within += 1;
    abs += Math.abs(d);
    signed += d;
  }
  return {
    n,
    exact: r3(exact / n),
    withinHalf: r3(within / n),
    mae: r3(abs / n),
    bias: r3(signed / n),
    qwk: quadraticWeightedKappa(pred.slice(0, n).map(roundHalf), ref.slice(0, n).map(roundHalf)),
  };
}

/**
 * Quadratic weighted kappa over the 19 half-band categories 0, 0.5, …, 9. Returns null when it is
 * undefined (fewer than 2 items, or both raters always give one and the same band).
 */
export function quadraticWeightedKappa(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 2) return null;
  const K = 19;
  const idx = (x: number) => Math.max(0, Math.min(K - 1, Math.round(x * 2)));
  const observed = Array.from({ length: K }, () => new Array<number>(K).fill(0));
  const ha = new Array<number>(K).fill(0);
  const hb = new Array<number>(K).fill(0);
  for (let i = 0; i < n; i++) {
    const x = idx(a[i]!);
    const y = idx(b[i]!);
    observed[x]![y]! += 1;
    ha[x]! += 1;
    hb[y]! += 1;
  }
  let num = 0;
  let den = 0;
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < K; j++) {
      const w = ((i - j) * (i - j)) / ((K - 1) * (K - 1));
      num += w * observed[i]![j]!;
      den += w * ((ha[i]! * hb[j]!) / n);
    }
  }
  if (den === 0) return null;
  return r3(1 - num / den);
}

/** Population standard deviation; used to spot score compression (AI bands bunched in the middle). */
export function stdev(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return r3(Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length));
}

/** Word error rate: word-level edit distance over the reference length (case and punctuation ignored). */
export function wordErrorRate(reference: string, hypothesis: string): number | null {
  const tok = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9' ]+/g, " ")
      .split(/\s+/)
      .filter(Boolean);
  const r = tok(reference);
  const h = tok(hypothesis);
  if (r.length === 0) return null;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return r3(prev[h.length]! / r.length);
}
