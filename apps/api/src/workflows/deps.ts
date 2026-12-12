import type { Db, Queryable } from "../db/db.js";
import type { PublishedAgreement } from "../modules/assessment/aggregate.js";
import type { CalibrationRegistry } from "../modules/assessment/calibration/model.js";
import type { PipelineDeps } from "../modules/assessment/pipeline.js";
import type { JsonLlm } from "../modules/assessment/providers/types.js";
import type { LessonPlanner } from "../modules/content/planner.js";
import type { StorageProvider } from "../modules/storage/types.js";
import type { Notifier } from "../modules/notifications/notifier.js";
import type { TraceStore } from "../platform/langfuse.js";
import type { UsageService } from "../modules/usage/service.js";
import type { ProductEvents } from "../platform/analytics.js";

/** The learner-memory module (LearnerMemory) plugs in here; noMemory learns nothing. */
export interface LearnerMemoryHook {
  /** Optional slow part (one LLM call), run before the wrap-up transaction and cached for retries. */
  prepare?(sessionId: string): Promise<unknown>;
  applySession(q: Queryable, sessionId: string, prepared?: unknown): Promise<object>;
  forgetUser(q: Queryable, userId: string): Promise<void>;
}

export const noMemory: LearnerMemoryHook = {
  async applySession() {
    return { applied: false };
  },
  async forgetUser() {},
};

/** The payments module plugs in here: deleting an account cancels its subscriptions first. */
export interface PaymentsHook {
  cancelAllForUser(userId: string): Promise<void>;
}

export const noPayments: PaymentsHook = { async cancelAllForUser() {} };

/** What the billing workflows call (the billing module's BillingService). */
export interface BillingJobs {
  processWebhook(webhookEventId: string, attempt?: number): Promise<unknown>;
  reconcile(): Promise<unknown>;
  expireGrace(): Promise<unknown>;
}

export const noBilling: BillingJobs = {
  async processWebhook() {
    return { applied: 0, skipped: "billing not wired" };
  },
  async reconcile() {
    return {};
  },
  async expireGrace() {
    return { expired: 0 };
  },
};

export interface WorkflowDeps {
  db: Db;
  /** The usage ledger, for what scoring and wrap-up calls cost. */
  usage?: UsageService;
  storage: StorageProvider;
  /** Scoring providers without a step store; the workflow adds the Postgres one. */
  pipeline: () => Promise<Omit<PipelineDeps, "steps">>;
  ffmpegPath: string;
  planner: LessonPlanner;
  memory: LearnerMemoryHook;
  payments: PaymentsHook;
  billing: BillingJobs;
  notifier: Notifier;
  published: () => Promise<PublishedAgreement>;
  /** LLM traces to delete with the learner (Langfuse); none when Langfuse is not configured. */
  traces?: TraceStore;
  /** Product events, whose PostHog person is deleted with the learner. */
  events?: ProductEvents;
  appUrl: string;
  /** The nightly evaluator's model; none without GEMINI_API_KEY, and the job then does nothing. */
  evaluator?: JsonLlm | null;
  /**
   * The calibration model files (CALIBRATION_DIR), for shadow scoring and promotion. Without it a
   * calibration release in shadow scores nothing and is never promoted.
   */
  calibrations?: CalibrationRegistry;
  /** Drops the cached scoring pipeline, so the next answer reads live.json again. */
  reloadScoring?: () => void;
  /** Rollback and promotion notices from the canary guard (OPS_ALERT_EMAIL). */
  opsAlertEmail?: string;
  now: () => Date;
}
