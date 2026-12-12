import type { Db } from "../db/db.js";
import { logger } from "../lib/logger.js";
import { reportError } from "./errors.js";
import { noEvents, productEventFor, type ProductEvents } from "./analytics.js";
import type { JobQueue } from "./jobs.js";
import { outboxAlerts } from "./metrics.js";
import type { EventName, OutboxRow } from "./outbox.js";

/** Which workflows each event starts. An event with no route is marked dispatched (analytics only). */
export type EventRoutes = Partial<
  Record<EventName, (row: OutboxRow) => { workflow: string; input: Record<string, unknown> }[]>
>;

export const MAX_ATTEMPTS_BEFORE_ALERT = 20;

/**
 * Turns outbox rows into workflow runs. Rows are claimed with FOR UPDATE SKIP LOCKED so several
 * dispatchers can run; if the enqueue succeeds and the update fails, the row is sent again, which is
 * safe because every workflow is idempotent. A failed enqueue backs off and counts attempts.
 */
export class OutboxDispatcher {
  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly routes: EventRoutes,
    private readonly now: () => Date = () => new Date(),
    private readonly events: ProductEvents = noEvents,
  ) {}

  /** The same dispatcher sending to another queue (the worker swaps in Hatchet). */
  withQueue(queue: JobQueue): OutboxDispatcher {
    return new OutboxDispatcher(this.db, queue, this.routes, this.now, this.events);
  }

  async tick(limit = 50): Promise<number> {
    return this.db.tx(async (q) => {
      const { rows } = await q.query<OutboxRow>(
        `select id, event, aggregate_id, payload, available_at, attempts, created_at from outbox
         where dispatched_at is null and available_at <= $1
         order by available_at limit $2 for update skip locked`,
        [this.now(), limit],
      );
      // A learner who asked to be deleted sends PostHog nothing more, or delete_user's erasure there
      // could be undone by an event that was still waiting here.
      const evUsers = [
        ...new Set(rows.map((r) => productEventFor(r)?.userId).filter((u) => u !== undefined)),
      ];
      const deleted = new Set<string>();
      if (evUsers.length > 0) {
        const { rows: gone } = await q.query<{ id: string }>(
          "select id::text as id from users where id::text = any($1::text[]) and deleted_at is not null",
          [evUsers],
        );
        for (const g of gone) deleted.add(g.id);
      }
      for (const row of rows) {
        try {
          const runs = this.routes[row.event]?.(row) ?? [];
          for (const r of runs) await this.queue.enqueue(r.workflow, { ...r.input, event_id: row.id });
          await q.query("update outbox set dispatched_at = $2, last_error = null where id = $1", [
            row.id,
            this.now(),
          ]);
          // Product events ride on the same rows; the row id dedupes a row that is sent twice.
          const ev = productEventFor(row);
          if (ev && !deleted.has(ev.userId))
            this.events.capture({ ...ev, at: new Date(row.created_at ?? row.available_at) });
        } catch (err) {
          const attempts = row.attempts + 1;
          const backoffS = Math.min(300, 5 * 2 ** Math.min(attempts, 6));
          await q.query("update outbox set attempts = $2, last_error = $3, available_at = $4 where id = $1", [
            row.id,
            attempts,
            String((err as Error).message ?? err).slice(0, 1000),
            new Date(this.now().getTime() + backoffS * 1000),
          ]);
          const level = attempts >= MAX_ATTEMPTS_BEFORE_ALERT ? "error" : "warn";
          logger[level]({ err, outboxId: row.id, event: row.event, attempts }, "outbox enqueue failed");
          outboxAlerts.inc();
          if (attempts === MAX_ATTEMPTS_BEFORE_ALERT)
            reportError(err, { outbox_id: row.id, event: row.event, attempts });
        }
      }
      return rows.length;
    });
  }

  /** Poll every intervalMs until stopped (the dispatcher loop inside the worker process). */
  start(intervalMs = 1000): () => void {
    let stopped = false;
    const loop = async (): Promise<void> => {
      while (!stopped) {
        try {
          const n = await this.tick();
          if (n === 0) await new Promise((r) => setTimeout(r, intervalMs));
        } catch (err) {
          logger.error({ err }, "dispatcher tick failed");
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    };
    void loop();
    return () => {
      stopped = true;
    };
  }
}
