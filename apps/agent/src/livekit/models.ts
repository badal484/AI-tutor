import { llm, stt, tts, type VAD } from "@livekit/agents";
import * as deepgram from "@livekit/agents-plugin-deepgram";
import * as google from "@livekit/agents-plugin-google";
import * as lkPlugin from "@livekit/agents-plugin-livekit";
import * as openai from "@livekit/agents-plugin-openai";
import type { Bootstrap } from "../api/types.js";
import type { AgentEnv } from "../config.js";
import {
  deepgramUrls,
  parseLlm,
  parseStt,
  parseTts,
  turnSettings,
  type LlmChoice,
  type TtsChoice,
} from "./choices.js";

/**
 * Builds the session's speech-to-text, LLM and text-to-speech from the API's runtime config. Each is a
 * LiveKit FallbackAdapter, so a failing provider is skipped within the same turn (LLD resilience):
 * Flux falls back to Nova-3, Gemini to the configured OpenAI model, Aura-2 to Gemini TTS.
 */
export function buildModels(b: Bootstrap, env: AgentEnv, vad: VAD) {
  const cfg = b.runtime_config;
  const urls = deepgramUrls(env.DEEPGRAM_HOST);
  const primaryStt = parseStt(cfg.stt, cfg.eager_eot);
  const fallbackStt = parseStt(cfg.stt_fallback, false);

  const makeStt = (c: ReturnType<typeof parseStt>): stt.STT =>
    c.kind === "flux"
      ? new deepgram.STTv2({
          apiKey: env.DEEPGRAM_API_KEY,
          model: c.model,
          endpointUrl: urls.fluxWs,
          // Eager end-of-turn lets the LLM start drafting before Flux is sure the learner has finished.
          ...(c.eager ? { eagerEotThreshold: 0.5 } : {}),
          eotThreshold: 0.75,
          eotTimeoutMs: 5000,
          mipOptOut: true,
        })
      : new deepgram.STT({
          apiKey: env.DEEPGRAM_API_KEY,
          model: c.model,
          baseUrl: urls.novaWs,
          language: "en",
          interimResults: true,
          smartFormat: true,
          fillerWords: true, // fillers count towards fluency scoring
        });

  const sttAdapter = new stt.FallbackAdapter({
    sttInstances: [makeStt(primaryStt), ...(cfg.stt_fallback !== cfg.stt ? [makeStt(fallbackStt)] : [])],
    vad,
    attemptTimeoutMs: 10_000,
  });

  const makeLlm = (c: LlmChoice): llm.LLM | null => {
    if (c.kind === "gemini") {
      if (!env.GOOGLE_API_KEY) return null;
      return new google.LLM({
        model: c.model,
        apiKey: env.GOOGLE_API_KEY,
        temperature: 0.6,
        maxOutputTokens: 200,
      });
    }
    if (!env.OPENAI_API_KEY) return null;
    return new openai.LLM({ model: c.model, apiKey: env.OPENAI_API_KEY, temperature: 0.6 });
  };
  const llms = [makeLlm(parseLlm(cfg.llm_primary)), makeLlm(parseLlm(cfg.llm_fallback))].filter(
    (x): x is llm.LLM => x !== null,
  );
  if (llms.length === 0)
    throw new Error("no LLM can be built: set GOOGLE_API_KEY (and OPENAI_API_KEY for the fallback)");
  // A 1.5 s first-token timeout moves a stalled turn to the fallback model (LLD resilience).
  const llmAdapter =
    llms.length > 1 ? new llm.FallbackAdapter({ llms, attemptTimeout: 1.5, maxRetryPerLLM: 0 }) : llms[0]!;

  const makeTts = (c: TtsChoice): tts.TTS | null => {
    if (c.kind === "aura") {
      if (!env.DEEPGRAM_API_KEY) return null;
      return new deepgram.TTS({
        apiKey: env.DEEPGRAM_API_KEY,
        model: c.voice,
        baseUrl: urls.ttsHttp,
        mipOptOut: true,
      });
    }
    if (c.kind === "gemini") {
      if (!env.GOOGLE_API_KEY) return null;
      // Gemini TTS synthesises whole chunks; the adapter feeds it sentence by sentence.
      return new tts.StreamAdapter(new google.beta.TTS({ apiKey: env.GOOGLE_API_KEY, voiceName: c.voice }));
    }
    if (!env.OPENAI_API_KEY) return null;
    return new openai.TTS({ apiKey: env.OPENAI_API_KEY, voice: c.voice as never });
  };
  const ttsList = [
    makeTts(parseTts(cfg.tts_voice, b.learner_card)),
    makeTts(parseTts(cfg.tts_fallback)),
  ].filter((x): x is tts.TTS => x !== null);
  if (ttsList.length === 0) throw new Error("no TTS can be built: set DEEPGRAM_API_KEY or GOOGLE_API_KEY");
  const ttsAdapter = ttsList.length > 1 ? new tts.FallbackAdapter({ ttsInstances: ttsList }) : ttsList[0]!;

  const turn = turnSettings(cfg, b.learner_card.cefr, primaryStt);
  return {
    stt: sttAdapter,
    llm: llmAdapter,
    tts: ttsAdapter,
    turn,
    /** LiveKit's turn detector, used when Nova-3 transcribes (it has no end-of-turn model of its own). */
    turnDetector: () => new lkPlugin.turnDetector.EnglishModel(),
    fallbackTurn: turnSettings(cfg, b.learner_card.cefr, fallbackStt),
  };
}
