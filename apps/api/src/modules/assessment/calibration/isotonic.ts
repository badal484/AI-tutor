/**
 * Isotonic (monotone non-decreasing) regression by pool-adjacent-violators, with weights.
 * Stage A calibration in the LLD: one input per criterion mapped to the human-average band.
 */
export interface IsotonicModel {
  /** Breakpoints (strictly increasing): each pooled block's lowest and highest input, at the block's value. */
  xs: number[];
  ys: number[];
}

export function fitIsotonic(x: number[], y: number[], w?: number[]): IsotonicModel {
  if (x.length !== y.length || x.length === 0) throw new Error("fitIsotonic needs equal, non-empty x and y");
  const weights = w ?? x.map(() => 1);
  const order = x.map((_, i) => i).sort((a, b) => x[a]! - x[b]!);

  // Merge equal x first so each block has a single input value.
  type Block = { x: number; xMax: number; y: number; w: number };
  const points: Block[] = [];
  for (const i of order) {
    const last = points[points.length - 1];
    if (last && last.x === x[i]) {
      const nw = last.w + weights[i]!;
      last.y = (last.y * last.w + y[i]! * weights[i]!) / nw;
      last.w = nw;
    } else {
      points.push({ x: x[i]!, xMax: x[i]!, y: y[i]!, w: weights[i]! });
    }
  }

  // Pool adjacent violators. A pooled block keeps its input range, so every training input in it
  // predicts the block's value (as scikit-learn's IsotonicRegression does); between blocks, interpolate.
  const stack: Block[] = [];
  for (const p of points) {
    stack.push({ ...p });
    while (stack.length >= 2 && stack[stack.length - 2]!.y > stack[stack.length - 1]!.y) {
      const b = stack.pop()!;
      const a = stack.pop()!;
      const nw = a.w + b.w;
      stack.push({ x: a.x, xMax: b.xMax, y: (a.y * a.w + b.y * b.w) / nw, w: nw });
    }
  }
  const xs: number[] = [];
  const ys: number[] = [];
  for (const b of stack) {
    xs.push(b.x);
    ys.push(b.y);
    if (b.xMax > b.x) {
      xs.push(b.xMax);
      ys.push(b.y);
    }
  }
  return { xs, ys };
}

/** Linear interpolation between breakpoints, flat beyond the ends. */
export function predictIsotonic(m: IsotonicModel, v: number): number {
  const { xs, ys } = m;
  if (xs.length === 0) throw new Error("empty isotonic model");
  if (v <= xs[0]!) return ys[0]!;
  if (v >= xs[xs.length - 1]!) return ys[ys.length - 1]!;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= v) lo = mid;
    else hi = mid;
  }
  const t = (v - xs[lo]!) / (xs[hi]! - xs[lo]!);
  return ys[lo]! + t * (ys[hi]! - ys[lo]!);
}
