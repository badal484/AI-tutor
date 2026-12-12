import { NonRetryableError } from "./errors.js";

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number; // 1 = PCM
  dataOffset: number;
  dataLength: number;
  durationMs: number;
}

/** Parse a RIFF/WAVE header. Throws NonRetryableError for anything that isn't a readable WAV. */
export function parseWav(buf: Buffer): WavInfo {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new NonRetryableError("Not a RIFF/WAVE file");
  }
  let offset = 12;
  let fmt: Omit<WavInfo, "dataOffset" | "dataLength" | "durationMs"> | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > buf.length) throw new NonRetryableError("Truncated fmt chunk");
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt) throw new NonRetryableError("data chunk before fmt chunk");
      // Streams written by some encoders leave the size as 0 or 0xFFFFFFFF; trust the file length then.
      const dataLength =
        size === 0 || size === 0xffffffff ? buf.length - body : Math.min(size, buf.length - body);
      const bytesPerSecond = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
      if (!bytesPerSecond) throw new NonRetryableError("Invalid WAV format values");
      return {
        ...fmt,
        dataOffset: body,
        dataLength,
        durationMs: Math.round((dataLength / bytesPerSecond) * 1000),
      };
    }
    offset = body + size + (size % 2); // chunks are word aligned
  }
  throw new NonRetryableError("WAV has no data chunk");
}

export const SCORING_SAMPLE_RATE = 16000;

/** True if the buffer is already the format Azure and the pipeline expect: 16 kHz, mono, 16-bit PCM. */
export function isScoringWav(info: WavInfo): boolean {
  return (
    info.audioFormat === 1 &&
    info.sampleRate === SCORING_SAMPLE_RATE &&
    info.channels === 1 &&
    info.bitsPerSample === 16
  );
}

/** Build a 16-bit PCM mono WAV from samples in [-1, 1]. Used by tests and fixtures. */
export function encodeWav(samples: Float32Array | number[], sampleRate = SCORING_SAMPLE_RATE): Buffer {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buf.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), 44 + i * 2);
  }
  return buf;
}
