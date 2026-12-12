import { join, resolve } from "node:path";
import type { Env } from "./config/env.js";
import { CalibrationRegistry } from "./modules/assessment/calibration/model.js";
import { loadCefrLexicon } from "./modules/assessment/features/lexicon.js";
import type { PipelineDeps } from "./modules/assessment/pipeline.js";
import { AzurePronunciation } from "./modules/assessment/providers/azure.js";
import { DeepgramStt } from "./modules/assessment/providers/deepgram.js";
import { GeminiEmbedder, GeminiJsonLlm, OpenAiJsonLlm } from "./modules/assessment/providers/llm.js";
import { loadRubricPrompt } from "./modules/assessment/rubric/rubric.js";
import { PilotService } from "./modules/pilot/service.js";
import { PilotStore } from "./modules/pilot/store.js";
import { ImageKitStorage } from "./modules/storage/imagekit.js";
import { LocalStorage } from "./modules/storage/local.js";
import type { StorageProvider } from "./modules/storage/types.js";

export function buildStorage(env: Env): StorageProvider {
  if (env.STORAGE_PROVIDER === "imagekit") {
    return new ImageKitStorage(env.IMAGEKIT_PRIVATE_KEY, env.IMAGEKIT_URL_ENDPOINT, env.IMAGEKIT_FOLDER);
  }
  return new LocalStorage(join(resolve(env.DATA_DIR), "audio"));
}

/** Real providers from the environment. Keys are checked when a provider is first called. */
export async function buildPipeline(env: Env, store: PilotStore): Promise<PipelineDeps> {
  const [rubricPrompt, lexicon, calibration] = await Promise.all([
    loadRubricPrompt(env.RUBRIC_PROMPT_FILE, env.RUBRIC_DESCRIPTORS_FILE),
    loadCefrLexicon(env.CEFR_WORDLIST_PATH),
    new CalibrationRegistry(resolve(env.CALIBRATION_DIR)).live(),
  ]);
  return {
    stt: new DeepgramStt(env.DEEPGRAM_API_KEY, env.DEEPGRAM_MODEL, env.DEEPGRAM_LANGUAGE),
    pron: new AzurePronunciation(env.AZURE_SPEECH_KEY, env.AZURE_SPEECH_REGION, env.AZURE_PRON_LOCALE),
    rubricLlm: new GeminiJsonLlm(env.GEMINI_API_KEY, env.GEMINI_MODEL),
    rubricFallback: env.OPENAI_API_KEY ? new OpenAiJsonLlm(env.OPENAI_API_KEY, env.OPENAI_MODEL) : null,
    rubricPrompt,
    embedder: env.RELEVANCE_ENABLED
      ? new GeminiEmbedder(env.GEMINI_API_KEY, env.GEMINI_EMBEDDING_MODEL)
      : null,
    lexicon,
    calibration,
    steps: store,
  };
}

export interface Container {
  env: Env;
  store: PilotStore;
  storage: StorageProvider;
  pilot: PilotService;
}

export function buildContainer(
  env: Env,
  overrides: Partial<Pick<Container, "storage">> & { pipeline?: () => Promise<PipelineDeps> } = {},
): Container {
  const store = new PilotStore(resolve(env.DATA_DIR));
  const storage = overrides.storage ?? buildStorage(env);
  const pilot = new PilotService({
    store,
    storage,
    ffmpegPath: env.FFMPEG_PATH,
    pipeline: overrides.pipeline ?? (() => buildPipeline(env, store)),
  });
  return { env, store, storage, pilot };
}
