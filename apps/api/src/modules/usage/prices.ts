import type { Queryable } from "../../db/db.js";
import type { UsageKind } from "./service.js";

/**
 * What one unit of each kind of usage costs, in US dollars (LLD usage_costs). The defaults are list-price
 * estimates for the providers this app calls; set app_config `usage:unit_costs_usd` to replace any of
 * them without a deploy, keyed the same way ("provider:model-prefix:kind", with "*" for any model).
 * The most specific key wins, so "google:gemini-2.5-flash:llm_in_tok" beats "google:*:llm_in_tok".
 */
export const DEFAULT_UNIT_COSTS_USD: Record<string, number> = {
  // Gemini 2.5 Flash: $0.30 input and $2.50 output per million tokens.
  "google:gemini-2.5-flash:llm_in_tok": 0.3e-6,
  "google:gemini-2.5-flash:llm_out_tok": 2.5e-6,
  // Gemini embeddings (answer relevance): $0.15 per million input tokens.
  "google:gemini-embedding:llm_in_tok": 0.15e-6,
  "google:*:llm_in_tok": 0.3e-6,
  "google:*:llm_out_tok": 2.5e-6,
  // GPT-4o mini (the fallback): $0.15 and $0.60 per million tokens.
  "openai:*:llm_in_tok": 0.15e-6,
  "openai:*:llm_out_tok": 0.6e-6,
  // Deepgram Flux and Nova-3 streaming: $0.0077 a minute; Aura-2 voices: $0.030 per 1,000 characters.
  "deepgram:*:stt_s": 0.0077 / 60,
  "deepgram:*:tts_chars": 0.03e-3,
  // Gemini and OpenAI voices, per character.
  "google:*:tts_chars": 0.03e-3,
  "openai:*:tts_chars": 0.015e-3,
  // Azure pronunciation assessment is billed as speech to text: $1 an hour.
  "azure:*:assess_s": 1 / 3600,
  // LiveKit Cloud agent session minutes: $0.01 a minute.
  "livekit:*:voice_s": 0.01 / 60,
};

const ALIASES: Record<string, string> = { gemini: "google", "google-genai": "google", "azure-pa": "azure" };

/** "Deepgram", "google.LLM" or "gemini" all become the price book's provider name. */
export function normalizeProvider(p: string): string {
  const base = p.toLowerCase().split(/[.:/\s]/)[0] ?? "";
  return ALIASES[base] ?? base;
}

export function lookupUnitCost(
  table: Record<string, number>,
  provider: string,
  model: string | null | undefined,
  kind: UsageKind,
): number | null {
  const p = normalizeProvider(provider);
  const m = (model ?? "").toLowerCase();
  let best: { len: number; usd: number } | null = null;
  for (const [key, usd] of Object.entries(table)) {
    const [kp, km, kk] = key.split(":");
    if (kp !== p || kk !== kind || km === undefined || !Number.isFinite(usd) || usd < 0) continue;
    const prefix = km === "*" ? "" : km.replace(/\*$/, "");
    if (!m.startsWith(prefix)) continue;
    const len = km === "*" ? -1 : prefix.length;
    if (!best || len > best.len) best = { len, usd };
  }
  return best?.usd ?? null;
}

const CACHE_MS = 60_000;

/** The price table: the defaults with app_config's overrides on top, cached for 60 seconds. */
export class PriceBook {
  private table: Record<string, number> = DEFAULT_UNIT_COSTS_USD;
  private loadedAt = -Infinity;

  constructor(private readonly now: () => Date = () => new Date()) {}

  async unitCost(q: Queryable, provider: string, model: string | null | undefined, kind: UsageKind) {
    const t = this.now().getTime();
    if (t - this.loadedAt > CACHE_MS) {
      this.loadedAt = t;
      const r = await q.query<{ value: unknown }>(
        "select value from app_config where key = 'usage:unit_costs_usd'",
      );
      const over = r.rows[0]?.value;
      const clean: Record<string, number> = {};
      if (over && typeof over === "object") {
        for (const [k, v] of Object.entries(over)) if (typeof v === "number" && v >= 0) clean[k] = v;
      }
      this.table = { ...DEFAULT_UNIT_COSTS_USD, ...clean };
    }
    return lookupUnitCost(this.table, provider, model, kind);
  }
}
