import { json, type Queryable } from "../db/db.js";
import { newId } from "../lib/ids.js";

/** One audit row per change, in the same transaction as the change (admin console rule). */
export async function audit(
  q: Queryable,
  e: {
    actor: string | null;
    role?: string;
    action: string;
    target: string;
    before?: unknown;
    after?: unknown;
    reason?: string;
  },
): Promise<void> {
  await q.query(
    `insert into audit_log (id, actor, actor_role, action, target, before, after, reason)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      newId(),
      e.actor,
      e.role ?? null,
      e.action,
      e.target,
      json(e.before ?? null),
      json(e.after ?? null),
      e.reason ?? null,
    ],
  );
}
