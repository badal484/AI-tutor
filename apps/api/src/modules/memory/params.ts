import { z } from "zod";
import type { Queryable } from "../../db/db.js";
import { json } from "../../db/db.js";
import { isCefr, type Cefr } from "./mastery.js";

/**
 * Tunable learner parameters (LLD learner_params), each with bounds and a changed_at. Level moves by
 * itself at most one CEFR step a learner day; strictness and desired retention are the learner's own
 * settings; topic weights drift with what the learner talks about at length.
 */
export interface LearnerParams {
  level: Cefr | null;
  strictness: 0 | 1 | 2;
  desired_retention: number;
  topic_weights: Record<string, number>;
  changed_at: Partial<Record<ParamKey, Date>>;
}

export type ParamKey = "level" | "strictness" | "desired_retention" | "topic_weights";

export const TOPIC_WEIGHT_BOUNDS = [0.5, 2] as const;
export const RETENTION_BOUNDS = [0.8, 0.95] as const;

export const ParamsPatchSchema = z
  .object({
    strictness: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
    desired_retention: z.number().min(RETENTION_BOUNDS[0]).max(RETENTION_BOUNDS[1]).optional(),
    /** Off: no new personal facts are learned and the tutor doesn't use the stored ones. */
    remember_facts: z.boolean().optional(),
  })
  .strict();
export type ParamsPatch = z.infer<typeof ParamsPatchSchema>;

export async function loadParams(
  q: Queryable,
  userId: string,
  defaultStrictness = 1,
): Promise<LearnerParams> {
  const { rows } = await q.query<{ key: string; value: unknown; changed_at: Date }>(
    "select key, value, changed_at from learner_params where user_id = $1",
    [userId],
  );
  const p: LearnerParams = {
    level: null,
    strictness: Math.min(2, Math.max(0, Math.round(defaultStrictness))) as 0 | 1 | 2,
    desired_retention: 0.85,
    topic_weights: {},
    changed_at: {},
  };
  for (const r of rows) {
    const at = new Date(r.changed_at);
    if (r.key === "level" && isCefr(r.value)) p.level = r.value;
    else if (r.key === "strictness" && (r.value === 0 || r.value === 1 || r.value === 2))
      p.strictness = r.value;
    else if (r.key === "desired_retention" && typeof r.value === "number")
      p.desired_retention = Math.min(RETENTION_BOUNDS[1], Math.max(RETENTION_BOUNDS[0], r.value));
    else if (r.key === "topic_weights" && r.value && typeof r.value === "object")
      p.topic_weights = clampWeights(r.value as Record<string, number>);
    else continue;
    p.changed_at[r.key as ParamKey] = at;
  }
  return p;
}

export function clampWeights(w: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(w)) {
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    out[k] = Math.round(Math.min(TOPIC_WEIGHT_BOUNDS[1], Math.max(TOPIC_WEIGHT_BOUNDS[0], v)) * 100) / 100;
  }
  return out;
}

export async function setParam(q: Queryable, userId: string, key: ParamKey, value: unknown, now: Date) {
  await q.query(
    `insert into learner_params (user_id, key, value, changed_at) values ($1, $2, $3::jsonb, $4)
     on conflict (user_id, key) do update set value = excluded.value, changed_at = excluded.changed_at`,
    [userId, key, json(value), now],
  );
}
