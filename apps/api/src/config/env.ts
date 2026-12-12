import { config } from "dotenv";

config({ quiet: true }); // apps/api/.env, when present; real environment variables win
import { z } from "zod";

/**
 * Every setting comes from the environment. Provider keys are optional here so the
 * server, the tests and the evaluation harness all start without them; each provider
 * checks for its own key when it is first used and fails with a ConfigError naming it.
 */
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v.trim()));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),

  // Where pilot answers, grades, step results, scores and reports live on disk.
  DATA_DIR: z.string().default("./data"),

  // Answer audio storage: "local" (DATA_DIR/audio) or "imagekit".
  STORAGE_PROVIDER: z.enum(["local", "imagekit"]).default("local"),
  IMAGEKIT_PRIVATE_KEY: optionalString,
  IMAGEKIT_URL_ENDPOINT: optionalString,
  IMAGEKIT_FOLDER: z.string().default("/ai-tutor/pilot-audio"),

  // Speech to text for scoring (Deepgram Nova-3, pre-recorded).
  DEEPGRAM_API_KEY: optionalString,
  DEEPGRAM_MODEL: z.string().default("nova-3"),
  DEEPGRAM_LANGUAGE: z.string().default("en"),

  // Pronunciation (Azure Pronunciation Assessment).
  AZURE_SPEECH_KEY: optionalString,
  AZURE_SPEECH_REGION: optionalString,
  AZURE_PRON_LOCALE: z.string().default("en-US"),

  // Rubric LLM and relevance embeddings.
  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: z.string().default("gemini-2.5-flash"),
  GEMINI_EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  // Learner memory: the fact curator (Flash-Lite) and the plan's intro line (Flash). Both are skipped
  // without GEMINI_API_KEY: facts are then not learned and the intro line is the template sentence.
  MEMORY_LLM_MODEL: z.string().default("gemini-2.5-flash-lite"),
  PLAN_LLM_MODEL: z.string().default("gemini-2.5-flash"),
  /** The nightly evaluator that grades a sample of yesterday's lessons against the tutor checklist. */
  EVAL_LLM_MODEL: z.string().default("gemini-2.5-flash"),
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),

  // Pilot access. Grader ids come from the token, so a grader can't label as someone else.
  RECORDER_TOKEN: optionalString,
  ADMIN_TOKEN: optionalString,
  GRADER_TOKENS: optionalString, // "trainer_a:longrandomtoken,trainer_b:otherlongtoken"

  // Scoring inputs that live in files.
  CEFR_WORDLIST_PATH: optionalString, // "word,level" lines; enables above_b1_share
  CALIBRATION_DIR: z.string().default("./calibration"), // fitted models and live.json
  RUBRIC_PROMPT_FILE: z.string().default("rubric/v2.md"),
  RUBRIC_DESCRIPTORS_FILE: z.string().default("descriptors/ielts_speaking_paraphrase_v1.md"),
  RELEVANCE_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  // Database: Supabase Postgres (use the pooler URL) or real Postgres. Without one the API runs on an
  // embedded PGlite database under DATA_DIR, which needs no server and no keys (local runs only).
  DATABASE_URL: z.string().default("pglite://./data/db"),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  RUN_MIGRATIONS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),

  // Learner sign-in (Supabase Auth). SUPABASE_URL verifies tokens with the project's signing keys;
  // SUPABASE_JWT_SECRET is for projects still on the legacy shared secret.
  SUPABASE_URL: optionalString,
  SUPABASE_JWT_SECRET: optionalString,
  SUPABASE_JWT_AUDIENCE: z.string().default("authenticated"),

  // Shared with the voice agent: signs its /internal calls (at least 32 random characters).
  INTERNAL_SERVICE_SECRET: optionalString,

  // LiveKit (Cloud or self-hosted). Without these the API uses a fake that issues test tokens.
  LIVEKIT_URL: optionalString,
  LIVEKIT_API_KEY: optionalString,
  LIVEKIT_API_SECRET: optionalString,
  LIVEKIT_AGENT_NAME: z.string().default("tutor-ap-south"),

  // Background jobs: "inline" runs workflows in the API process (local), "hatchet" uses Hatchet with
  // HATCHET_CLIENT_TOKEN (and HATCHET_CLIENT_HOST_PORT when self-hosted) read by the Hatchet SDK.
  JOB_RUNNER: z.enum(["inline", "hatchet"]).default("inline"),
  HATCHET_CLIENT_TOKEN: optionalString,
  WORKER_SLOTS: z.coerce.number().int().positive().default(20),

  // Transactional email (Resend). Without a key, emails are logged instead of sent.
  RESEND_API_KEY: optionalString,
  // Firebase service account key (the JSON, or the JSON in base64) for push to Android, iOS and web.
  FCM_SERVICE_ACCOUNT_JSON: optionalString,
  EMAIL_FROM: z.string().default("AI English Tutor <no-reply@example.com>"),
  APP_URL: z.string().default("http://localhost:5173"),

  // Payments. Each provider stays off until its keys are set; plan ids map our plan codes to the
  // provider's own ids, written as "plus_month_in=price_123,plus_year_in=price_456".
  STRIPE_SECRET_KEY: optionalString,
  STRIPE_WEBHOOK_SECRET: optionalString, // comma-separated: old and new during a secret rotation
  STRIPE_PRICES: optionalString,
  APPLE_BUNDLE_ID: optionalString,
  APPLE_ISSUER_ID: optionalString,
  APPLE_KEY_ID: optionalString,
  APPLE_PRIVATE_KEY: optionalString, // the App Store Connect .p8 key, PEM (\n escapes allowed)
  APPLE_ENVIRONMENT: z.enum(["production", "sandbox"]).default("production"),
  APPLE_ROOT_CERTS: optionalString, // path to a PEM file with Apple Root CA - G3 (and any other pinned roots)
  APPLE_PRODUCTS: optionalString,
  GOOGLE_PLAY_PACKAGE: optionalString,
  GOOGLE_PLAY_SERVICE_ACCOUNT: optionalString, // the service account key: JSON text, or a path to the file
  GOOGLE_PLAY_PRODUCTS: optionalString, // plan code = productId:basePlanId
  GOOGLE_PUBSUB_AUDIENCE: optionalString, // the audience set on the Pub/Sub push subscription
  GOOGLE_PUBSUB_SERVICE_ACCOUNT: optionalString, // the account the push subscription signs tokens as
  BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(3),

  // Observability. /metrics needs "Authorization: Bearer <METRICS_TOKEN>" when the token is set, and is
  // off in production without one. METRICS_PORT gives the worker its own /metrics listener.
  METRICS_TOKEN: optionalString,
  METRICS_PORT: z.coerce.number().int().positive().optional(),
  SENTRY_DSN: optionalString,
  /** Where the canary guard sends rollback and promotion notices; logged only when unset. */
  OPS_ALERT_EMAIL: optionalString,
  SENTRY_ENVIRONMENT: optionalString,
  SENTRY_RELEASE: optionalString,
  // Traces. OTLP_TRACES_URL is a full OTLP/HTTP traces URL (Grafana Tempo); OTLP_TRACES_HEADERS is
  // "Name=value" pairs separated by commas. Langfuse receives the LLM spans only. Both are optional.
  OTLP_TRACES_URL: optionalString,
  OTLP_TRACES_HEADERS: optionalString,
  LANGFUSE_PUBLIC_KEY: optionalString,
  LANGFUSE_SECRET_KEY: optionalString,
  LANGFUSE_BASE_URL: optionalString,
  // Product events (PostHog). The project key sends events; the personal key (person:write) and
  // project id let delete_user remove a learner's person and events.
  POSTHOG_API_KEY: optionalString,
  POSTHOG_HOST: z.string().default("https://us.i.posthog.com"),
  POSTHOG_API_HOST: optionalString,
  POSTHOG_PERSONAL_API_KEY: optionalString,
  POSTHOG_PROJECT_ID: optionalString,

  FFMPEG_PATH: z.string().default("ffmpeg"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  return parsed.data;
}

export function parseGraderTokens(raw: string | undefined): Map<string, string> {
  const byToken = new Map<string, string>();
  if (!raw) return byToken;
  for (const pair of raw.split(",")) {
    const [graderId, token] = pair.split(":").map((s) => s.trim());
    if (!graderId || !token) throw new Error(`GRADER_TOKENS entry "${pair}" must look like grader_id:token`);
    if (token.length < 16)
      throw new Error(`GRADER_TOKENS token for ${graderId} must be at least 16 characters`);
    byToken.set(token, graderId);
  }
  return byToken;
}
