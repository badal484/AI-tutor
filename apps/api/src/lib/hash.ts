import { createHash } from "node:crypto";

export const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
export const shortHash = (s: string): string => sha256(s).slice(0, 12);

/** Deterministic value in [0, 1) from a string, used for stable splits. */
export function unitHash(s: string): number {
  return Number.parseInt(sha256(s).slice(0, 13), 16) / 2 ** 52;
}
