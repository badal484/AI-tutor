import type { Db, Queryable } from "../db/db.js";
import type { PublishedAgreement } from "../modules/assessment/aggregate.js";
import type { PipelineDeps } from "../modules/assessment/pipeline.js";
import type { LessonPlanner } from "../modules/content/planner.js";
import type { StorageProvider } from "../modules/storage/types.js";
import type { Notifier } from "../modules/notifications/notifier.js";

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

export interface WorkflowDeps {
  db: Db;
  storage: StorageProvider;
  /** Scoring providers without a step store; the workflow adds the Postgres one. */
  pipeline: () => Promise<Omit<PipelineDeps, "steps">>;
  ffmpegPath: string;
  planner: LessonPlanner;
  memory: LearnerMemoryHook;
  payments: PaymentsHook;
  notifier: Notifier;
  published: () => Promise<PublishedAgreement>;
  appUrl: string;
  now: () => Date;
}
