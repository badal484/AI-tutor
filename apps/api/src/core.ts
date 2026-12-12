import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Env } from "./config/env.js";
import type { Container } from "./container.js";
import { buildPipeline } from "./container.js";
import type { Db } from "./db/db.js";
import { migrate, MIGRATIONS_DIR, openDb } from "./db/migrate.js";
import { makeUserAuth } from "./http/userAuth.js";
import { logger } from "./lib/logger.js";
import type { PublishedAgreement } from "./modules/assessment/aggregate.js";
import { engineVersions, type PipelineDeps } from "./modules/assessment/pipeline.js";
import { ConfigRegistry } from "./modules/config/registry.js";
import { buildBilling, type BillingOverrides, type BillingService } from "./modules/billing/index.js";
import { AdminService } from "./modules/admin/service.js";
import { GeminiJsonLlm } from "./modules/assessment/providers/llm.js";
import type { JsonLlm } from "./modules/assessment/providers/types.js";
import type { LessonPlanner } from "./modules/content/planner.js";
import { seedContent } from "./modules/content/repo.js";
import { type FactCurator, LlmFactCurator, noCurator } from "./modules/memory/facts.js";
import { LlmPlanPhraser, MemoryPlanner } from "./modules/memory/planner.js";
import { LearnerMemory } from "./modules/memory/service.js";
import { GateService } from "./modules/releases/gate.js";
import { LogNotifier, ResendNotifier, type Notifier } from "./modules/notifications/notifier.js";
import { CombinedNotifier, FcmPushSender, parseServiceAccount } from "./modules/notifications/fcm.js";
import { ReportsService } from "./modules/reports/service.js";
import type { LearnerCards } from "./modules/sessions/card.js";
import {
  DisabledLiveKit,
  FakeLiveKit,
  LiveKitCloud,
  type LiveKitGateway,
} from "./modules/sessions/livekit.js";
import { SessionsService } from "./modules/sessions/service.js";
import { UsageService } from "./modules/usage/service.js";
import { UsersService } from "./modules/users/service.js";
import { OutboxDispatcher } from "./platform/dispatcher.js";
import { InlineQueue, type JobInput, type JobQueue, type WorkflowDef } from "./platform/jobs.js";
import { type LearnerMemoryHook, type PaymentsHook, type WorkflowDeps } from "./workflows/deps.js";
import { buildWorkflows, EVENT_ROUTES } from "./workflows/index.js";
import { LangfuseTraceStore, type TraceStore } from "./platform/langfuse.js";
import { noEvents, PostHogEvents, type ProductEvents } from "./platform/analytics.js";
import { CalibrationRegistry } from "./modules/assessment/calibration/model.js";

/** Everything the product API needs beyond the pilot: database, services, jobs and the outbox. */
export interface Core {
  db: Db;
  auth: ReturnType<typeof makeUserAuth>;
  usage: UsageService;
  users: UsersService;
  config: ConfigRegistry;
  planner: LessonPlanner;
  memory: LearnerMemory;
  sessions: SessionsService;
  reports: ReportsService;
  livekit: LiveKitGateway;
  notifier: Notifier;
  billing: BillingService;
  admin: AdminService;
  gate: GateService;
  workflows: WorkflowDef<JobInput>[];
  workflowDeps: WorkflowDeps;
  queue: JobQueue;
  dispatcher: OutboxDispatcher;
  close(): Promise<void>;
}

/** How long a built scoring pipeline is used before live.json and the prompts are read again. */
const PIPELINE_TTL_MS = 5 * 60_000;

/** Email through Resend and push through FCM, each logged instead when its key is unset. */
export function buildNotifier(env: Env): Notifier {
  const log = new LogNotifier();
  const mailer = env.RESEND_API_KEY ? new ResendNotifier(env.RESEND_API_KEY, env.EMAIL_FROM) : log;
  const pusher = env.FCM_SERVICE_ACCOUNT_JSON
    ? new FcmPushSender(parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON))
    : log;
  return new CombinedNotifier(pusher, mailer);
}

export interface CoreOverrides {
  db?: Db;
  /** The nightly evaluator's model (null turns it off). */
  evaluator?: JsonLlm | null;
  livekit?: LiveKitGateway;
  notifier?: Notifier;
  pipeline?: () => Promise<Omit<PipelineDeps, "steps">>;
  planner?: LessonPlanner;
  cards?: LearnerCards;
  memory?: LearnerMemoryHook;
  /** Proposes learner facts after a session; the default uses MEMORY_LLM_MODEL when a key is set. */
  curator?: FactCurator;
  payments?: PaymentsHook;
  /** Payment providers or a fetch to use in place of the real ones. */
  billing?: BillingOverrides;
  /** Where LLM traces are deleted with a learner (tests pass a fake). */
  traces?: TraceStore;
  /** Product events (tests pass a recorder); PostHog when POSTHOG_API_KEY is set. */
  events?: ProductEvents;
  queue?: (db: Db, defs: WorkflowDef<JobInput>[]) => JobQueue;
  now?: () => Date;
}

async function loadPublished(dir: string): Promise<PublishedAgreement> {
  try {
    const raw = JSON.parse(await readFile(join(resolve(dir), "published_agreement.json"), "utf8")) as {
      agreement?: PublishedAgreement;
    };
    return raw.agreement ?? {};
  } catch {
    return {}; // nothing published yet: every report shows a range, not a band
  }
}

export function buildLiveKit(env: Env): LiveKitGateway {
  if (env.LIVEKIT_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET) {
    return new LiveKitCloud(env.LIVEKIT_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
  }
  if (env.NODE_ENV === "production") {
    logger.warn("LIVEKIT_* not set: live sessions are refused until it is");
    return new DisabledLiveKit();
  }
  return new FakeLiveKit();
}

export async function buildCore(env: Env, c: Container, o: CoreOverrides = {}): Promise<Core> {
  const now = o.now ?? (() => new Date());
  const db = o.db ?? (await openDb(env.DATABASE_URL, env.DATABASE_POOL_MAX));
  if (env.RUN_MIGRATIONS) {
    await migrate(db, MIGRATIONS_DIR);
    await seedContent(db);
  }
  const usage = new UsageService(now);
  const users = new UsersService(db, usage, now);
  const config = new ConfigRegistry(db, 60_000);
  const gemini = (model: string) =>
    env.GEMINI_API_KEY ? new GeminiJsonLlm(env.GEMINI_API_KEY, model) : null;
  const curatorLlm = gemini(env.MEMORY_LLM_MODEL);
  const phraserLlm = gemini(env.PLAN_LLM_MODEL);
  const memory = new LearnerMemory(
    db,
    o.curator ?? (curatorLlm ? new LlmFactCurator(curatorLlm) : noCurator),
    now,
  );
  const planner =
    o.planner ?? new MemoryPlanner(memory, phraserLlm ? new LlmPlanPhraser(phraserLlm) : null, now);
  const cards = o.cards ?? memory;
  const livekit = o.livekit ?? buildLiveKit(env);
  const notifier = o.notifier ?? buildNotifier(env);

  // The pipeline is rebuilt every few minutes, so a calibration the shadow guard promoted (or a new
  // live.json) reaches every process without a restart. A failed rebuild keeps the last good one.
  type Built = Omit<PipelineDeps, "steps">;
  let cached: { at: number; p: Promise<Built> } | null = null;
  let engine: string | null = null;
  const pipeline =
    o.pipeline ??
    (() => {
      const t = Date.now();
      if (cached && t - cached.at < PIPELINE_TTL_MS) return cached.p;
      const prev = cached;
      const p = buildPipeline(env, c.store)
        .then(({ steps: _steps, ...rest }) => rest)
        .catch((err: unknown) => {
          if (prev) {
            logger.warn({ err }, "scoring pipeline reload failed; keeping the previous one");
            return prev.p;
          }
          cached = null;
          throw err;
        });
      cached = { at: t, p };
      return p;
    });
  const refreshEngine = () =>
    pipeline()
      .then((p) => (engine = engineVersions(p).engineVersion))
      .catch((err: unknown) =>
        logger.warn({ err }, "scoring pipeline not ready; sessions start without an engine version"),
      );
  void refreshEngine();

  const sessions = new SessionsService({
    db,
    usage,
    users,
    config,
    planner,
    cards,
    livekit,
    storage: c.storage,
    serviceSecret: env.INTERNAL_SERVICE_SECRET,
    agentName: env.LIVEKIT_AGENT_NAME,
    engineVersion: () => {
      void refreshEngine();
      return engine;
    },
    now,
  });
  const reports = new ReportsService(db, now);
  const billing = buildBilling(env, db, notifier, now, o.billing);
  const admin = new AdminService({ db, billing, usage, storage: c.storage, config, now });
  const events: ProductEvents =
    o.events ??
    (env.POSTHOG_API_KEY
      ? new PostHogEvents({
          apiKey: env.POSTHOG_API_KEY,
          host: env.POSTHOG_HOST,
          apiHost: env.POSTHOG_API_HOST,
          personalApiKey: env.POSTHOG_PERSONAL_API_KEY,
          projectId: env.POSTHOG_PROJECT_ID,
        })
      : noEvents);
  const workflowDeps: WorkflowDeps = {
    usage,
    db,
    storage: c.storage,
    pipeline,
    ffmpegPath: env.FFMPEG_PATH,
    planner,
    memory: o.memory ?? memory,
    payments: o.payments ?? billing,
    billing,
    notifier,
    published: () => loadPublished(env.CALIBRATION_DIR),
    traces:
      o.traces ??
      (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY
        ? new LangfuseTraceStore(env.LANGFUSE_PUBLIC_KEY, env.LANGFUSE_SECRET_KEY, env.LANGFUSE_BASE_URL)
        : undefined),
    events,
    appUrl: env.APP_URL,
    opsAlertEmail: env.OPS_ALERT_EMAIL,
    calibrations: new CalibrationRegistry(resolve(env.CALIBRATION_DIR)),
    reloadScoring: () => {
      cached = null;
      void refreshEngine();
    },
    evaluator: o.evaluator !== undefined ? o.evaluator : gemini(env.EVAL_LLM_MODEL),
    now,
  };
  const workflows = buildWorkflows(workflowDeps);
  const gate = new GateService({ db, notifier, now, alertEmail: env.OPS_ALERT_EMAIL });
  const queue = o.queue ? o.queue(db, workflows) : new InlineQueue(db, workflows, { now });
  const dispatcher = new OutboxDispatcher(db, queue, EVENT_ROUTES, now, events);
  const auth = makeUserAuth(
    {
      supabaseUrl: env.SUPABASE_URL,
      jwtSecret: env.SUPABASE_JWT_SECRET,
      audience: env.SUPABASE_JWT_AUDIENCE,
    },
    (id) => users.role(id),
  );
  return {
    db,
    auth,
    usage,
    users,
    config,
    planner,
    memory,
    sessions,
    reports,
    livekit,
    notifier,
    billing,
    admin,
    gate,
    workflows,
    workflowDeps,
    queue,
    dispatcher,
    close: async () => {
      await events.flush();
      await db.close();
    },
  };
}
