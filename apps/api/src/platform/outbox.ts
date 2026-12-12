import { json, type Queryable } from "../db/db.js";
import { newId } from "../lib/ids.js";

/** Every event the outbox carries (LLD event catalogue). */
export type EventName =
  | "session.started"
  | "correction.feedback"
  | "turn.completed"
  | "session.ended"
  | "assessment.disputed"
  | "memory.updated"
  | "report.ready"
  | "report.partial"
  | "webhook.received"
  | "subscription.changed"
  | "user.deletion_requested"
  | "user.export_requested"
  | "release.proposed"
  | "release.approved"
  | "release.rolled_back"
  | "release.promoted"
  | "release.gated"
  | "consent.changed"
  | "dispute.resolved";

export interface OutboxRow {
  id: string;
  event: EventName;
  aggregate_id: string | null;
  payload: Record<string, unknown>;
  available_at: Date;
  attempts: number;
  /** When the change happened; product events carry it, so a retried row keeps its time. */
  created_at?: Date;
}

/**
 * Write an event in the caller's transaction, next to the change it describes, so the side effect can
 * never be lost or happen without the change. availableAt delays it (report.partial retries).
 */
export async function emit(
  q: Queryable,
  event: EventName,
  aggregateId: string | null,
  payload: Record<string, unknown>,
  opts: { availableAt?: Date } = {},
): Promise<string> {
  const id = newId();
  await q.query(
    "insert into outbox (id, event, aggregate_id, payload, available_at) values ($1, $2, $3, $4::jsonb, $5)",
    [id, event, aggregateId, json(payload), opts.availableAt ?? new Date()],
  );
  return id;
}
