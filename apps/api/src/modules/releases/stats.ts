/**
 * Always-valid sequential test for the canary guard (LLD canary guard; Edge-case review 7). The guard
 * looks at cumulative data every hour, so a fixed-sample test would roll back good releases by chance;
 * the mixture SPRT (mSPRT) keeps its false-alarm rate at most α however often it is checked.
 *
 * Users are the unit: each learner contributes one rate (their events over their exposures), and the
 * test compares the two arms' mean rates, so one very active learner can't decide a release alone.
 */
export interface ArmRates {
  /** One rate per learner with any exposure. */
  rates: number[];
  /** Total exposures (sessions, corrections, turns) behind the rates. */
  exposures: number;
  events: number;
}

export interface MsprtResult {
  /** The mixture likelihood ratio; the test rejects when it reaches 1 / α. */
  lambda: number;
  /** Canary mean minus stable mean. */
  diff: number;
  canaryMean: number;
  stableMean: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function variance(xs: number[], m: number): number {
  if (xs.length < 2) return 0;
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
}

/**
 * Normal-mixture mSPRT for a difference of means (Johari, Pekelis and Walsh): with θ̂ the observed
 * difference, V its variance and τ² the mixing variance chosen before the test,
 * Λ = sqrt(V / (V + τ²)) · exp(θ̂² τ² / (2 V (V + τ²))).
 */
export function msprt(canary: ArmRates, stable: ArmRates, tau = 0.05): MsprtResult {
  const mc = mean(canary.rates);
  const ms = mean(stable.rates);
  const diff = mc - ms;
  // A floor on the variance keeps an arm where every learner had the same rate (often all zero) from
  // reading as perfectly certain.
  const floor = 1e-4;
  const v =
    Math.max(variance(canary.rates, mc), floor) / Math.max(canary.rates.length, 1) +
    Math.max(variance(stable.rates, ms), floor) / Math.max(stable.rates.length, 1);
  const t2 = tau * tau;
  const lambda = Math.sqrt(v / (v + t2)) * Math.exp((diff * diff * t2) / (2 * v * (v + t2)));
  return { lambda, diff, canaryMean: mc, stableMean: ms };
}

/** The p-th percentile (0 to 100) by nearest rank; null for no values. */
export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}
