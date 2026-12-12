import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { encodeM4a, normalizeAudio } from "../src/lib/audio.js";
import { encodeWav, parseWav } from "../src/lib/wav.js";
import { toneWav } from "./helpers.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

describe("audio normalisation", () => {
  it("passes a 16 kHz mono WAV through untouched, without ffmpeg", async () => {
    const wav = toneWav(2);
    const out = await normalizeAudio(wav, "/nonexistent/ffmpeg");
    expect(out.converted).toBe(false);
    expect(out.wav).toBe(wav);
  });

  it.skipIf(!hasFfmpeg)("converts other formats to 16 kHz mono 16-bit WAV", async () => {
    const n = 44100 * 2;
    const stereoish = encodeWav(
      Array.from({ length: n }, (_, i) => 0.2 * Math.sin(i / 10)),
      44100,
    );
    const out = await normalizeAudio(stereoish, "ffmpeg");
    expect(out.converted).toBe(true);
    expect(parseWav(out.wav)).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16 });
    expect(out.info.durationMs).toBeGreaterThan(1900);
  });

  it.skipIf(!hasFfmpeg)("round-trips through m4a for ImageKit", async () => {
    const m4a = await encodeM4a(toneWav(3), "ffmpeg");
    expect(m4a.subarray(4, 8).toString()).toBe("ftyp");
    const back = await normalizeAudio(m4a, "ffmpeg");
    expect(Math.abs(back.info.durationMs - 3000)).toBeLessThan(150);
  });

  it.skipIf(!hasFfmpeg)("rejects files that aren't audio", async () => {
    await expect(normalizeAudio(Buffer.from("definitely not audio"), "ffmpeg")).rejects.toThrow();
  });
});
