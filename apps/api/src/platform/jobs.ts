import { json, one, type Db } from "../db/db.js";
import { NonRetryableError } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { logger } from "../lib/logger.js";
import { realSleep, type Sleep } from "../lib/retry.js";
import { reportError } from "./errors.js";
import { workflowFailures } from "./metrics.js";
import { shortHash } from "../lib/hash.js";
import { inSpan, sessionLinks, withTraceTags } from "./tracing.js";

/** What every workflow input carries: the outbox row that started it, when one did. */
export interface JobInput {
  event_id?: string;
  [k: string]: unknown;
}

export interface JobContext {
  db: Db;
  now: () => Date;
  attempt: number;
  log: typeof logger;
}

/**
 * A durable workflow, independent of the engine that runs it. The Hatchet worker registers each one as
 * a Hatchet task with these retries, timeout, concurrency and cron; the inline runner (tests and local
 * runs without Hatchet) honours the same retries and idempotency rules.
 */
export interface WorkflowDef<I extends JobInput = JobInput> {
  name: string;
  /** Natural key: a second run with the same key is skipped once one succeeded (LLD idempotency rules). */
  idemKey: (input: I) => string;
  retries: number;
  backoff?: { factor: number; maxSeconds: number };
  timeoutSeconds: number;
  /** Hatchet concurrency: CEL expression over the input, max runs per key, and the strategy. */
  concurrency?: { expression: string; maxRuns: number; strategy: "GROUP_ROUND_ROBIN" | "CANCEL_IN_PROGRESS" };
  /** UTC cron expressions (Hatchet crons run in UTC). */
  crons?: string[];
  run: (input: I, ctx: JobContext) => Promise<unknown>;
}

export interface JobQueue {
  enqueue(workflow: string, input: JobInput): Promise<void>;
}

/** A workflow asks to run again later without counting as a failure (e.g. waiting for scores). */
export class RetryLater extends Error {
  constructor(readonly delayMs: number) {
    super(`retry in ${delayMs} ms`);
  }
}

/**
 * Run one workflow with the job_runs guard: the first step inserts (workflow, idem_key) or exits if a
 * successful run exists. On success it also marks the outbox row's result_at, which the recovery query
 * in the reliability section uses to find work Hatchet lost.
 */
export async function runGuarded<I extends JobInput>(
  def: WorkflowDef<I>,
  input: I,
  ctx: JobContext,
): Promise<{ skipped: boolean; result?: unknown }> {
  // Each run is its own trace, linked to the lesson it belongs to (score_answer, session_wrapup).
  const sessionId = sessionOf(input);
  return inSpan(
    def.name,
    {
      root: true,
      links: sessionLinks(sessionId),
      attributes: {
        workflow: def.name,
        attempt: ctx.attempt,
        ...(sessionId ? { session_id: sessionId } : {}),
      },
    },
    async (span) => {
      const userId = (input as Record<string, unknown>).user_id;
      const tags = {
        ...(sessionId ? { sessionId } : {}),
        ...(typeof userId === "string" ? { userIdHash: shortHash(userId) } : {}),
      };
      const out = await withTraceTags(tags, () => runGuardedOnce(def, input, ctx));
      span.setAttribute("skipped", out.skipped);
      return out;
    },
    (err) => err instanceof RetryLater,
  );
}

async function runGuardedOnce<I extends JobInput>(
  def: WorkflowDef<I>,
  input: I,
  ctx: JobContext,
): Promise<{ skipped: boolean; result?: unknown }> {
  const key = def.idemKey(input);
  const prior = await one<{ status: string; result: unknown }>(
    ctx.db,
    "select status, result from job_runs where workflow = $1 and idem_key = $2",
    [def.name, key],
  );
  if (prior?.status === "succeeded") {
    if (input.event_id) await markResult(ctx.db, input.event_id);
    return { skipped: true, result: prior.result };
  }
  await ctx.db.query(
    `insert into job_runs (id, workflow, idem_key, status) values ($1, $2, $3, 'running')
     on conflict (workflow, idem_key) do update set status = 'running', attempts = job_runs.attempts + 1,
       started_at = now(), error = null`,
    [newId(), def.name, key],
  );
  try {
    const result = await def.run(input, ctx);
    await ctx.db.query(
      "update job_runs set status = 'succeeded', result = $3::jsonb, finished_at = now() where workflow = $1 and idem_key = $2",
      [def.name, key, json(result ?? null)],
    );
    if (input.event_id) await markResult(ctx.db, input.event_id);
    return { skipped: false, result };
  } catch (err) {
    if (err instanceof RetryLater) throw err;
    await ctx.db.query(
      "update job_runs set status = 'failed', error = $3, finished_at = now() where workflow = $1 and idem_key = $2",
      [def.name, key, String((err as Error).message ?? err).slice(0, 2000)],
    );
    throw err;
  }
}

async function markResult(db: Db, eventId: string): Promise<void> {
  await db.query("update outbox set result_at = coalesce(result_at, now()) where id = $1", [eventId]);
}

/**
 * Runs workflows in this process. Used by the test suite and by `npm run dev` without Hatchet. In
 * "deferred" mode enqueued runs wait for drain(), so tests control exactly when side effects happen.
 */
export class InlineQueue implements JobQueue {
  private readonly defs = new Map<string, WorkflowDef<JobInput>>();
  private readonly pending: { name: string; input: JobInput }[] = [];
  readonly history: { name: string; input: JobInput; ok: boolean; error?: string }[] = [];

  constructor(
    private readonly db: Db,
    defs: WorkflowDef<JobInput>[],
    private readonly opts: { mode?: "immediate" | "deferred"; sleep?: Sleep; now?: () => Date } = {},
  ) {
    for (const d of defs) this.defs.set(d.name, d);
  }

  register(def: WorkflowDef<JobInput>): void {
    this.defs.set(def.name, def);
  }

  async enqueue(workflow: string, input: JobInput): Promise<void> {
    if (!this.defs.has(workflow)) throw new Error(`unknown workflow ${workflow}`);
    if (this.opts.mode === "deferred") {
      this.pending.push({ name: workflow, input });
      return;
    }
    // Immediate mode still returns before the run: like Hatchet, enqueue never waits for the work.
    setImmediate(() => void this.execute(workflow, input));
  }

  /** Run everything enqueued so far, and anything those runs enqueue, until the queue is empty. */
  async drain(max = 1000): Promise<number> {
    let n = 0;
    while (this.pending.length > 0 && n < max) {
      const next = this.pending.shift()!;
      await this.execute(next.name, next.input);
      n += 1;
    }
    return n;
  }

  get queued(): readonly { name: string; input: JobInput }[] {
    return this.pending;
  }

  async execute(workflow: string, input: JobInput): Promise<void> {
    const def = this.defs.get(workflow)!;
    const sleep = this.opts.sleep ?? realSleep;
    for (let attempt = 0; ; attempt++) {
      try {
        await runGuarded(def, input, {
          db: this.db,
          now: this.opts.now ?? (() => new Date()),
          attempt,
          log: logger,
        });
        this.history.push({ name: workflow, input, ok: true });
        return;
      } catch (err) {
        if (err instanceof RetryLater) {
          this.history.push({ name: workflow, input, ok: true });
          return; // the workflow re-emitted itself through the outbox
        }
        const final = attempt >= def.retries || err instanceof NonRetryableError;
        if (final) {
          logger.error({ err, workflow, input }, "workflow failed after retries");
          workflowFailures.inc({ workflow });
          reportError(err, { workflow, session_id: sessionOf(input) });
          this.history.push({ name: workflow, input, ok: false, error: (err as Error).message });
          return;
        }
        const f = def.backoff?.factor ?? 2;
        const cap = (def.backoff?.maxSeconds ?? 60) * 1000;
        await sleep(Math.min(cap, 1000 * f ** attempt));
      }
    }
  }
}

/** The session a job is about, for the error report's tags (inputs carry it as session_id). */
export function sessionOf(input: JobInput): string | undefined {
  const v = (input as Record<string, unknown>).session_id;
  return typeof v === "string" ? v : undefined;
}
