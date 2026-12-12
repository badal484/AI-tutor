import type { Request } from "express";
import { json, one, type Db } from "../db/db.js";
import { sha256 } from "../lib/hash.js";
import { ApiError } from "../lib/errors.js";

/**
 * Idempotency-Key on writes (LLD API conventions): (user, key) → stored response for 24 hours. A replay
 * returns the stored response; the same key with a different body is a 422. Without the header the
 * write runs normally.
 */
export async function withIdempotency<T>(
  db: Db,
  req: Request,
  scope: string,
  fn: () => Promise<{ status: number; body: T }>,
): Promise<{ status: number; body: T }> {
  const key = req.header("idempotency-key");
  if (!key) return fn();
  if (key.length > 200) throw new ApiError(422, "invalid_idempotency_key", "Idempotency-Key is too long");
  const owner = `${scope}:${req.user?.userId ?? req.service?.sid ?? "anon"}`;
  const hash = sha256(`${req.method} ${req.path} ${JSON.stringify(req.body ?? null)}`);
  const prior = await one<{ request_hash: string; status_code: number | null; response: T }>(
    db,
    "select request_hash, status_code, response from idempotency_keys where user_id = $1 and key = $2 and created_at > now() - interval '24 hours'",
    [owner, key],
  );
  if (prior) {
    if (prior.request_hash !== hash) {
      throw new ApiError(
        422,
        "idempotency_key_reused",
        "This Idempotency-Key was used for a different request",
      );
    }
    if (prior.status_code !== null) return { status: prior.status_code, body: prior.response };
    throw new ApiError(409, "request_in_progress", "The first request with this key is still running", true);
  }
  await db.query(
    `insert into idempotency_keys (user_id, key, request_hash) values ($1, $2, $3)
     on conflict (user_id, key) do update set request_hash = excluded.request_hash, status_code = null,
       response = null, created_at = now()`,
    [owner, key, hash],
  );
  try {
    const out = await fn();
    await db.query(
      "update idempotency_keys set status_code = $3, response = $4::jsonb where user_id = $1 and key = $2",
      [owner, key, out.status, json(out.body)],
    );
    return out;
  } catch (err) {
    // A failed request does not burn the key: the client may retry with the same one.
    await db.query("delete from idempotency_keys where user_id = $1 and key = $2", [owner, key]);
    throw err;
  }
}
