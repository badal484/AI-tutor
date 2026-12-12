import { isRetryable } from "./errors.js";

export interface RetryPolicy {
  retries: number; // extra attempts after the first
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
}

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter; stops at once on errors that can't succeed later. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  policy: RetryPolicy,
  sleep: Sleep = realSleep,
  random: () => number = Math.random,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= policy.retries || !isRetryable(err)) throw err;
      const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** attempt);
      await sleep(Math.round(cap * (0.5 + random() / 2)));
      attempt += 1;
    }
  }
}
