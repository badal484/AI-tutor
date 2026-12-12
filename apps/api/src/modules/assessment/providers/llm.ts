import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { ConfigError, NonRetryableError, ProviderError } from "../../../lib/errors.js";
import { SpanKind } from "@opentelemetry/api";
import { annotate, inSpan, llmAttributes, tokenAttributes } from "../../../platform/tracing.js";
import { meterUsage } from "../../../platform/usage-meter.js";
import { statusIsRetryable, type Embedder, type JsonLlm, type JsonLlmRequest } from "./types.js";

function mapHttpError(provider: string, err: unknown): Error {
  const status = (err as { status?: number }).status;
  const message = (err as Error).message ?? String(err);
  if (status === 401 || status === 403)
    return new ConfigError(`${provider} rejected the API key: ${message}`);
  if (status === 400 || status === 404)
    return new NonRetryableError(`${provider} rejected the request: ${message}`);
  return new ProviderError(`${provider} failed: ${message}`, provider, statusIsRetryable(status), status);
}

/** The llm.call span (LLD observability): names and counts only, never the prompt or the reply. */
/** Tokens go to the usage ledger through whichever job or request made the call. */
function meterTokens(provider: string, model: string, input?: number | null, output?: number | null) {
  meterUsage({ kind: "llm_in_tok", provider, model, quantity: input ?? 0 });
  meterUsage({ kind: "llm_out_tok", provider, model, quantity: output ?? 0 });
}

function llmSpan(llm: { provider: string; model: string }, req: JsonLlmRequest) {
  return {
    kind: SpanKind.CLIENT,
    attributes: llmAttributes({
      provider: llm.provider,
      model: llm.model,
      prompt: req.schemaName,
      promptVersion: req.promptVersion,
    }),
  };
}

function parseJson(provider: string, text: string | undefined | null): unknown {
  if (!text) throw new ProviderError(`${provider} returned an empty response`, provider, true);
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${provider} returned invalid JSON`, provider, true);
  }
}

/** Gemini with a JSON schema on the response and temperature 0 (rubric step, primary). */
export class GeminiJsonLlm implements JsonLlm {
  readonly provider = "gemini";
  private client: GoogleGenAI | null = null;

  constructor(
    private readonly apiKey: string | undefined,
    readonly model: string,
  ) {}

  generateJson(req: JsonLlmRequest): Promise<unknown> {
    return inSpan("llm.call", llmSpan(this, req), () => this.call(req));
  }

  private async call(req: JsonLlmRequest): Promise<unknown> {
    if (!this.apiKey) throw new ConfigError("GEMINI_API_KEY is not set");
    this.client ??= new GoogleGenAI({ apiKey: this.apiKey });
    let text: string | undefined;
    try {
      const res = await this.client.models.generateContent({
        model: this.model,
        contents: req.user,
        config: {
          systemInstruction: req.system,
          temperature: 0,
          responseMimeType: "application/json",
          responseJsonSchema: req.jsonSchema,
        },
      });
      text = res.text;
      const u = res.usageMetadata;
      meterTokens("google", this.model, u?.promptTokenCount, u?.candidatesTokenCount);
      annotate(
        tokenAttributes({
          input: u?.promptTokenCount,
          output: u?.candidatesTokenCount,
          cached: u?.cachedContentTokenCount,
        }),
      );
    } catch (err) {
      throw mapHttpError("gemini", err);
    }
    return parseJson("gemini", text);
  }
}

/** OpenAI structured outputs (rubric step, fallback). */
export class OpenAiJsonLlm implements JsonLlm {
  readonly provider = "openai";
  private client: OpenAI | null = null;

  constructor(
    private readonly apiKey: string | undefined,
    readonly model: string,
  ) {}

  generateJson(req: JsonLlmRequest): Promise<unknown> {
    return inSpan("llm.call", llmSpan(this, req), () => this.call(req));
  }

  private async call(req: JsonLlmRequest): Promise<unknown> {
    if (!this.apiKey) throw new ConfigError("OPENAI_API_KEY is not set");
    this.client ??= new OpenAI({ apiKey: this.apiKey });
    let text: string | null | undefined;
    try {
      const res = await this.client.chat.completions.create({
        model: this.model,
        temperature: 0,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: req.schemaName, schema: req.jsonSchema, strict: true },
        },
      });
      text = res.choices[0]?.message?.content;
      meterTokens("openai", this.model, res.usage?.prompt_tokens, res.usage?.completion_tokens);
      annotate(
        tokenAttributes({
          input: res.usage?.prompt_tokens,
          output: res.usage?.completion_tokens,
          cached: res.usage?.prompt_tokens_details?.cached_tokens,
        }),
      );
    } catch (err) {
      throw mapHttpError("openai", err);
    }
    return parseJson("openai", text);
  }
}

/** Gemini embeddings for the answer_relevance flag (the LLD's "small local model" has no good Node equivalent). */
export class GeminiEmbedder implements Embedder {
  readonly id: string;
  private client: GoogleGenAI | null = null;

  constructor(
    private readonly apiKey: string | undefined,
    private readonly model: string,
  ) {
    this.id = `gemini-embed:${model}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!this.apiKey) throw new ConfigError("GEMINI_API_KEY is not set");
    this.client ??= new GoogleGenAI({ apiKey: this.apiKey });
    try {
      const res = await this.client.models.embedContent({ model: this.model, contents: texts });
      const out = (res.embeddings ?? []).map((e) => e.values ?? []);
      if (out.length !== texts.length)
        throw new ProviderError("gemini returned the wrong number of embeddings", "gemini", true);
      // The response carries no token count, so the input is metered at about four characters a token.
      const chars = texts.reduce((n, t) => n + t.length, 0);
      meterUsage({
        kind: "llm_in_tok",
        provider: "gemini",
        model: this.model,
        quantity: Math.ceil(chars / 4),
      });
      return out;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw mapHttpError("gemini", err);
    }
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! ** 2;
    nb += b[i]! ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
