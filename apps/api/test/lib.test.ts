import { describe, expect, it } from "vitest";
import { clampBand, isHalfBand, roundHalf, roundHalfDown, roundHalfUp } from "../src/lib/bands.js";
import { ConfigError, NonRetryableError, ProviderError, isRetryable } from "../src/lib/errors.js";
import { shortHash, unitHash } from "../src/lib/hash.js";
import { isUuid, newId } from "../src/lib/ids.js";
import { withRetry } from "../src/lib/retry.js";
import { encodeWav, isScoringWav, parseWav } from "../src/lib/wav.js";
import { toneWav } from "./helpers.js";

describe("bands", () => {
  it("rounds to half bands, ties up, and clamps to 0..9", () => {
    expect(roundHalf(6.24)).toBe(6);
    expect(roundHalf(6.25)).toBe(6.5);
    expect(roundHalf(6.75)).toBe(7);
    expect(roundHalf(12)).toBe(9);
    expect(roundHalf(-1)).toBe(0);
    expect(roundHalfDown(6.9)).toBe(6.5);
    expect(roundHalfUp(6.1)).toBe(6.5);
    expect(roundHalfUp(6.5)).toBe(6.5);
    expect(clampBand(9.4)).toBe(9);
  });
  it("recognises half bands only", () => {
    expect(isHalfBand(6.5)).toBe(true);
    expect(isHalfBand(0)).toBe(true);
    expect(isHalfBand(6.25)).toBe(false);
    expect(isHalfBand(9.5)).toBe(false);
    expect(isHalfBand(Number.NaN)).toBe(false);
  });
});

describe("retry", () => {
  const policy = { retries: 2, baseDelayMs: 100, factor: 2, maxDelayMs: 1000 };
  it("retries retryable errors with growing, jittered delays", async () => {
    const delays: number[] = [];
    let calls = 0;
    const out = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new ProviderError("busy", "x", true, 503);
        return "ok";
      },
      policy,
      async (ms) => void delays.push(ms),
      () => 1,
    );
    expect(out).toBe("ok");
    expect(calls).toBe(3);
    expect(delays).toEqual([100, 200]);
  });
  it("stops at once on errors that can't succeed later", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new ConfigError("no key");
        },
        policy,
        async () => undefined,
      ),
    ).rejects.toThrow("no key");
    expect(calls).toBe(1);
  });
  it("gives up after the last retry", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error("down");
        },
        policy,
        async () => undefined,
      ),
    ).rejects.toThrow("down");
    expect(calls).toBe(3);
  });
  it("classifies errors", () => {
    expect(isRetryable(new Error("x"))).toBe(true);
    expect(isRetryable(new NonRetryableError("x"))).toBe(false);
    expect(isRetryable(new ProviderError("x", "p", false, 400))).toBe(false);
  });
});

describe("wav", () => {
  it("round-trips 16 kHz mono PCM", () => {
    const wav = toneWav(2);
    const info = parseWav(wav);
    expect(info).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16, audioFormat: 1 });
    expect(info.durationMs).toBe(2000);
    expect(isScoringWav(info)).toBe(true);
  });
  it("handles a streaming header with data size 0", () => {
    const wav = Buffer.from(toneWav(1));
    wav.writeUInt32LE(0, 40); // data chunk size
    expect(parseWav(wav).durationMs).toBe(1000);
  });
  it("rejects non-WAV input", () => {
    expect(() => parseWav(Buffer.from("not audio at all, just text"))).toThrow(NonRetryableError);
  });
  it("flags other sample rates as needing conversion", () => {
    expect(isScoringWav(parseWav(encodeWav([0, 0.1, -0.1], 44100)))).toBe(false);
  });
});

describe("hash and ids", () => {
  it("unitHash is stable and in [0, 1)", () => {
    const a = unitHash("speaker-1");
    expect(a).toBe(unitHash("speaker-1"));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(shortHash("x")).toHaveLength(12);
  });
  it("makes sortable v7 ids", () => {
    const a = newId();
    expect(isUuid(a)).toBe(true);
    expect(isUuid("../etc/passwd")).toBe(false);
  });
});
