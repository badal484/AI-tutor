import type { LearnerCard, RuntimeConfig } from "../api/types.js";

/**
 * Pure choices about which models and voices to build, kept apart from the LiveKit plugins so they can be
 * tested without keys or network.
 */

export type SttChoice = { kind: "flux"; model: string; eager: boolean } | { kind: "nova"; model: string };

export function parseStt(name: string, eagerEot: boolean): SttChoice {
  const model = name.replace(/^deepgram:/, "");
  return model.startsWith("flux") ? { kind: "flux", model, eager: eagerEot } : { kind: "nova", model };
}

export type LlmChoice = { kind: "gemini"; model: string } | { kind: "openai"; model: string };

export function parseLlm(name: string): LlmChoice {
  const model = name.replace(/^(google|openai):/, "");
  return model.startsWith("gemini") ? { kind: "gemini", model } : { kind: "openai", model };
}

export type TtsChoice =
  { kind: "aura"; voice: string } | { kind: "gemini"; voice: string } | { kind: "openai"; voice: string };

/** Aura-2 English voices by accent. The learner can pick an accent; the default comes from runtime config. */
export const AURA_VOICES: Record<string, string> = {
  us: "aura-2-thalia-en",
  uk: "aura-2-pandora-en",
  au: "aura-2-theia-en",
};

export function parseTts(name: string, card?: Pick<LearnerCard, "voice_accent">): TtsChoice {
  if (name.startsWith("gemini")) return { kind: "gemini", voice: "Kore" };
  if (name.startsWith("openai:")) return { kind: "openai", voice: name.slice("openai:".length) || "alloy" };
  const accent = card?.voice_accent?.toLowerCase();
  const byAccent = accent ? AURA_VOICES[accent] : undefined;
  return { kind: "aura", voice: byAccent ?? name };
}

/**
 * Turn-taking settings (LLD voice pipeline). Flux decides the end of a turn itself ("stt" turn detection);
 * the fallback Nova-3 needs LiveKit's turn detector model. Learners at A2/B1 pause longer mid-sentence,
 * so they get extra endpointing delay.
 */
export function turnSettings(cfg: RuntimeConfig, cefr: string | null, stt: SttChoice) {
  const slow = cefr === null || ["A1", "A2", "B1"].includes(cefr.toUpperCase());
  const extra = slow ? cfg.low_level_extra_delay_s : 0;
  return {
    turnDetection: stt.kind === "flux" ? ("stt" as const) : ("model" as const),
    endpointing: {
      minDelay: Math.round((cfg.endpointing_min_delay_s + extra) * 1000),
      maxDelay: Math.round((cfg.endpointing_max_delay_s + extra) * 1000),
    },
    interruptionMinMs: Math.round(cfg.interruption_min_duration_s * 1000),
    preemptive: stt.kind === "flux" ? stt.eager : true,
  };
}

export function deepgramUrls(host: string) {
  const h = host.replace(/^\w+:\/\//, "").replace(/\/$/, "");
  return { fluxWs: `wss://${h}/v2/listen`, novaWs: `wss://${h}`, ttsHttp: `https://${h}` };
}
