import { ConfigError, NonRetryableError, ProviderError } from "../../../lib/errors.js";
import type { Transcript, Word } from "../types.js";
import { statusIsRetryable, type SpeechToText } from "./types.js";

/**
 * Deepgram pre-recorded transcription (Nova-3) over its REST API, with filler words kept and smart
 * formatting on, as step 1 of the LLD specifies. The REST call is used instead of @deepgram/sdk because
 * it is one documented request and keeps the SDK's breaking releases out of the scoring path.
 */
export class DeepgramStt implements SpeechToText {
  readonly id: string;

  constructor(
    private readonly apiKey: string | undefined,
    private readonly model = "nova-3",
    private readonly language = "en",
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 120_000,
  ) {
    // The language is part of the id, so changing DEEPGRAM_LANGUAGE starts a new transcript cache.
    this.id = `deepgram:${model}:${language}`;
  }

  async transcribe(wav: Buffer): Promise<Transcript> {
    if (!this.apiKey) throw new ConfigError("DEEPGRAM_API_KEY is not set");
    const params = new URLSearchParams({
      model: this.model,
      language: this.language,
      smart_format: "true",
      punctuate: "true",
      filler_words: "true",
    });
    let res: Response;
    try {
      res = await this.fetchImpl(`https://api.deepgram.com/v1/listen?${params}`, {
        method: "POST",
        headers: { Authorization: `Token ${this.apiKey}`, "Content-Type": "audio/wav" },
        body: new Uint8Array(wav),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new ProviderError(`Deepgram request failed: ${(err as Error).message}`, "deepgram", true);
    }
    if (res.status === 401 || res.status === 403) throw new ConfigError("Deepgram rejected the API key");
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      if (res.status === 400) throw new NonRetryableError(`Deepgram could not process the audio: ${body}`);
      throw new ProviderError(
        `Deepgram returned ${res.status}: ${body}`,
        "deepgram",
        statusIsRetryable(res.status),
        res.status,
      );
    }
    return parseDeepgramResponse(await res.json(), this.model);
  }
}

interface DeepgramWord {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  confidence: number;
}

export function parseDeepgramResponse(json: unknown, model: string): Transcript {
  const alt = (
    json as {
      results?: { channels?: { alternatives?: { transcript?: string; words?: DeepgramWord[] }[] }[] };
    }
  )?.results?.channels?.[0]?.alternatives?.[0];
  if (!alt) throw new ProviderError("Deepgram response has no transcript", "deepgram", false);
  const words: Word[] = (alt.words ?? []).map((w) => ({
    w: w.word.toLowerCase(),
    punctuated: w.punctuated_word ?? w.word,
    startMs: Math.round(w.start * 1000),
    endMs: Math.round(w.end * 1000),
    conf: w.confidence,
  }));
  if (words.length === 0) throw new NonRetryableError("No speech was recognised in the recording");
  return {
    text: alt.transcript ?? words.map((w) => w.punctuated).join(" "),
    words,
    provider: "deepgram",
    model,
  };
}
