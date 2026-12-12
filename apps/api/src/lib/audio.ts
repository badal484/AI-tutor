import { spawn } from "node:child_process";
import { NonRetryableError } from "./errors.js";
import { isScoringWav, parseWav, SCORING_SAMPLE_RATE, type WavInfo } from "./wav.js";

export interface NormalizedAudio {
  wav: Buffer;
  info: WavInfo;
  converted: boolean;
}

/**
 * Bring any upload (browser webm/opus, Safari mp4/aac, mp3, any WAV) to 16 kHz mono 16-bit PCM WAV,
 * the one format the pipeline stores and scores. Needs ffmpeg unless the file is already in that format.
 */
export async function normalizeAudio(
  input: Buffer,
  ffmpegPath: string,
  timeoutMs = 60_000,
): Promise<NormalizedAudio> {
  try {
    const info = parseWav(input);
    if (isScoringWav(info)) return { wav: input, info, converted: false };
  } catch {
    // not a WAV we can use as is: convert below
  }
  const wav = await runFfmpeg(input, ffmpegPath, timeoutMs);
  const info = parseWav(wav);
  if (info.durationMs < 1000) throw new NonRetryableError("Recording is shorter than 1 second");
  return { wav, info, converted: true };
}

const TO_WAV = ["-vn", "-ac", "1", "-ar", String(SCORING_SAMPLE_RATE), "-sample_fmt", "s16", "-f", "wav"];
// AAC in an MP4 container, for storage providers that don't accept WAV (ImageKit lists m4a, not wav).
const TO_M4A = [
  "-vn",
  "-ac",
  "1",
  "-ar",
  String(SCORING_SAMPLE_RATE),
  "-c:a",
  "aac",
  "-b:a",
  "96k",
  "-movflags",
  "frag_keyframe+empty_moov",
  "-f",
  "mp4",
];

/** Encode a scoring WAV as m4a for archive storage. Decoding it back goes through normalizeAudio. */
export function encodeM4a(wav: Buffer, ffmpegPath: string, timeoutMs = 60_000): Promise<Buffer> {
  return runFfmpeg(wav, ffmpegPath, timeoutMs, TO_M4A);
}

function runFfmpeg(
  input: Buffer,
  ffmpegPath: string,
  timeoutMs: number,
  output: string[] = TO_WAV,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", ...output, "pipe:1"];
    let child;
    try {
      child = spawn(ffmpegPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      reject(
        new NonRetryableError(
          `Couldn't start ffmpeg (${(err as Error).message}); install it or set FFMPEG_PATH`,
        ),
      );
      return;
    }
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => errOut.push(d));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new NonRetryableError(`Couldn't run ffmpeg (${err.message}); install it or set FFMPEG_PATH`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else
        reject(
          new NonRetryableError(
            `Audio could not be decoded: ${Buffer.concat(errOut).toString().trim().slice(0, 300)}`,
          ),
        );
    });
    child.stdin.on("error", () => undefined); // ffmpeg may close stdin early on bad input
    child.stdin.end(input);
  });
}
