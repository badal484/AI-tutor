import type { PronResult, Transcript } from "../types.js";

/** Each provider sits behind one of these, so the pipeline and its tests never touch a vendor SDK. */
export interface SpeechToText {
  /** Stable id that goes into the engine version, e.g. "deepgram:nova-3:en". */
  readonly id: string;
  transcribe(wav: Buffer): Promise<Transcript>;
}

export interface PronunciationAssessor {
  readonly id: string; // e.g. "azure-pa:en-US"
  assess(wav: Buffer, referenceText: string): Promise<PronResult>;
}

export interface JsonLlmRequest {
  system: string;
  user: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  /** For the llm.call span: the prompt's version (the prompt's name is schemaName). */
  promptVersion?: string;
}

export interface JsonLlm {
  readonly provider: string; // "gemini" | "openai"
  readonly model: string;
  /** Temperature 0, schema-constrained JSON. Returns the parsed JSON; the caller validates it. */
  generateJson(req: JsonLlmRequest): Promise<unknown>;
}

export interface Embedder {
  readonly id: string;
  embed(texts: string[]): Promise<number[][]>;
}

/** HTTP status to retry policy, shared by the provider adapters. */
export function statusIsRetryable(status: number | undefined): boolean {
  if (status === undefined) return true; // network error, timeout
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
