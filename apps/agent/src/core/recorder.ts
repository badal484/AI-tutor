import { spawn } from "node:child_process";

interface Chunk {
  endMs: number;
  samples: Int16Array;
}

/**
 * Keeps the last few minutes of the learner's microphone (16 kHz mono) so each committed turn can be cut
 * out and uploaded for scoring (LLD turn recorder). The cut runs from the turn's start minus 300 ms to its
 * end plus 300 ms. Timestamps are wall-clock milliseconds at the end of each frame, so a gap in the
 * stream (a muted mic, a reconnect) leaves a gap instead of shifting later audio.
 */
export class TurnRecorder {
  private chunks: Chunk[] = [];
  private total = 0;

  constructor(
    readonly sampleRate = 16_000,
    private readonly keepMs = 180_000,
  ) {}

  push(samples: Int16Array, endMs: number): void {
    this.chunks.push({ endMs, samples });
    this.total += samples.length;
    const cutoff = endMs - this.keepMs;
    while (this.chunks.length > 1 && this.chunks[0]!.endMs < cutoff) {
      this.total -= this.chunks.shift()!.samples.length;
    }
  }

  get bufferedMs(): number {
    return (this.total / this.sampleRate) * 1000;
  }

  /** PCM for [startMs - pad, endMs + pad]; null when nothing of that span is still buffered. */
  cut(startMs: number, endMs: number, padMs = 300): Int16Array | null {
    const from = startMs - padMs;
    const to = endMs + padMs;
    const parts: Int16Array[] = [];
    let n = 0;
    for (const c of this.chunks) {
      const dur = (c.samples.length / this.sampleRate) * 1000;
      const cStart = c.endMs - dur;
      if (c.endMs <= from || cStart >= to) continue;
      const a = Math.max(0, Math.floor(((from - cStart) / 1000) * this.sampleRate));
      const b = Math.min(c.samples.length, Math.ceil(((to - cStart) / 1000) * this.sampleRate));
      if (b > a) {
        parts.push(c.samples.subarray(a, b));
        n += b - a;
      }
    }
    if (n === 0) return null;
    const out = new Int16Array(n);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** 16-bit PCM WAV, which the scoring pipeline reads directly. */
export function encodeWav(pcm: Int16Array, sampleRate = 16_000): Uint8Array {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([h, data]));
}

/** Opus in WebM (about a quarter of WAV's size, LLD's upload format) when ffmpeg is installed. */
export function encodeOpusWebm(
  pcm: Int16Array,
  sampleRate = 16_000,
  ffmpegPath = "ffmpeg",
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(
      ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "s16le",
        "-ar",
        String(sampleRate),
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-c:a",
        "libopus",
        "-b:a",
        "32k",
        "-f",
        "webm",
        "pipe:1",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0
        ? resolve(new Uint8Array(Buffer.concat(out)))
        : reject(new Error(`ffmpeg exited ${code}: ${err.trim()}`)),
    );
    p.stdin.on("error", () => undefined);
    p.stdin.end(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  });
}

export interface EncodedAudio {
  bytes: Uint8Array;
  contentType: string;
}

/** Opus when it can, WAV when ffmpeg is missing or fails: a turn is never lost to the encoder. */
export async function encodeTurn(
  pcm: Int16Array,
  sampleRate: number,
  useOpus: boolean,
): Promise<EncodedAudio> {
  if (useOpus) {
    try {
      return { bytes: await encodeOpusWebm(pcm, sampleRate), contentType: "audio/webm" };
    } catch {
      // fall through to WAV
    }
  }
  return { bytes: encodeWav(pcm, sampleRate), contentType: "audio/wav" };
}
