import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../lib/errors.js";

/**
 * Per-user and per-IP request limits (HLD abuse and cost). In-process token buckets: right for one API
 * instance; with several, swap in the Redis version behind the same interface (the spec keeps only
 * caches and rate limits in Redis, and both fail open for signed-in users).
 */
export interface RateLimiter {
  take(key: string, cost?: number): boolean;
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(key: string, cost = 1): boolean {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.refillPerSecond);
    b.at = t;
    if (b.tokens < cost) {
      this.buckets.set(key, b);
      return false;
    }
    b.tokens -= cost;
    this.buckets.set(key, b);
    if (this.buckets.size > 50_000) this.buckets.clear(); // bounded memory under abuse
    return true;
  }
}

export function rateLimit(limiter: RateLimiter, keyOf: (req: Request) => string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!limiter.take(keyOf(req))) {
      next(new ApiError(429, "rate_limited", "Too many requests; try again in a moment", true));
      return;
    }
    next();
  };
}
