import { z } from "zod";

/**
 * The agent's environment. Keys come only from environment variables; nothing is read from files at
 * runtime except the .env file that the dev command loads. Model and voice choices come from the API's
 * runtime config (per session, with canaries and kill switches), not from here.
 */
const EnvSchema = z.object({
  API_BASE_URL: z.string().url(),
  INTERNAL_SERVICE_SECRET: z.string().min(16),
  AGENT_NAME: z.string().default("tutor-ap-south"),
  AGENT_REGION: z.string().default("ap-south"),
  LIVEKIT_URL: z.string().optional(),
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  DEEPGRAM_API_KEY: z.string().optional(),
  /** Deepgram host, for example a regional or dedicated endpoint. Defaults to Deepgram's global host. */
  DEEPGRAM_HOST: z.string().default("api.deepgram.com"),
  GOOGLE_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  /** Encode turn audio as Opus in WebM (needs ffmpeg in the image). WAV otherwise. */
  TURN_AUDIO_OPUS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  LOG_LEVEL: z.string().default("info"),
  /** Sentry (optional): unrecoverable pipeline errors, tagged with the session id only. */
  SENTRY_DSN: z.string().optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  SENTRY_RELEASE: z.string().optional(),
  /** Traces (optional): OTLP/HTTP traces URL (Grafana Tempo) and "Name=value" header pairs. */
  OTLP_TRACES_URL: z.string().optional(),
  OTLP_TRACES_HEADERS: z.string().optional(),
  /** Langfuse (optional): receives the LLM call spans only. */
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  LANGFUSE_BASE_URL: z.string().optional(),
});
export type AgentEnv = z.infer<typeof EnvSchema>;

export function loadEnv(env: NodeJS.ProcessEnv = process.env): AgentEnv {
  const r = EnvSchema.safeParse(env);
  if (!r.success) {
    const missing = r.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`agent environment is incomplete: ${missing}. See apps/agent/.env.example.`);
  }
  return r.data;
}

/** The provider keys a session needs for the models its runtime config names. */
export function missingKeys(env: AgentEnv, names: { llm: string[]; stt: string[]; tts: string[] }): string[] {
  const need = new Set<string>();
  for (const n of [...names.stt, ...names.tts]) {
    if (n.startsWith("deepgram:") || n.startsWith("aura")) need.add("DEEPGRAM_API_KEY");
    if (n.startsWith("gemini")) need.add("GOOGLE_API_KEY");
    if (n.startsWith("openai:")) need.add("OPENAI_API_KEY");
  }
  for (const n of names.llm) {
    if (n.startsWith("gemini")) need.add("GOOGLE_API_KEY");
    if (n.startsWith("gpt") || n.startsWith("openai:")) need.add("OPENAI_API_KEY");
  }
  return [...need].filter((k) => !env[k as keyof AgentEnv]);
}
