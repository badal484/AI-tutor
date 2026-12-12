import { randomBytes } from "node:crypto";
import { z } from "zod";
import { json, one, type Db } from "../../db/db.js";
import type { Role, UserPrincipal } from "../../http/userAuth.js";
import { requireRecentMfa } from "../../http/userAuth.js";
import { ApiError } from "../../lib/errors.js";
import { isUuid, newId } from "../../lib/ids.js";
import { audit } from "../../platform/audit.js";
import { emit } from "../../platform/outbox.js";
import type { BillingService } from "../billing/service.js";
import type { ConfigRegistry } from "../config/registry.js";
import type { StorageProvider } from "../storage/types.js";
import type { UsageService } from "../usage/service.js";
import { calibrationIds } from "../assessment/calibration/model.js";

const band = z.number().min(0).max(9).multipleOf(0.5);

export const GrantSchema = z
  .object({ minutes: z.number().int().min(1).max(600), reason: z.string().trim().min(3).max(300) })
  .strict();
export const RefundSchema = z
  .object({
    payment_id: z.uuid(),
    amount_minor: z.number().int().positive().optional(),
    reason_code: z.enum(["duplicate", "requested_by_customer", "service_issue", "fraudulent", "other"]),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export const ConfigPutSchema = z
  .object({
    value: z.unknown(),
    reason: z.string().trim().min(3).max(300),
    expected_version: z.number().int().optional(),
  })
  .strict();
export const ReleaseSchema = z
  .object({
    kind: z.enum(["prompt", "config", "calibration", "policy"]),
    target: z.string().trim().min(1).max(120),
    from_version: z.string().trim().min(1).max(200),
    to_version: z.string().trim().min(1).max(200),
    rationale: z.string().trim().min(3).max(2000),
    canary_pct: z.number().int().min(0).max(100).optional(),
  })
  .strict();
export const DraftSubmitSchema = z
  .object({
    to_version: z.string().trim().min(1).max(200),
    rationale: z.string().trim().min(3).max(2000).optional(),
    canary_pct: z.number().int().min(0).max(100).optional(),
  })
  .strict();

/** A release's new version in the form its kind needs, so a typo fails here rather than in the gate. */
export function checkVersion(kind: unknown, v: string) {
  const bad = (msg: string) => {
    throw new ApiError(422, "bad_version", msg);
  };
  if (kind === "prompt" && !/^[1-9]\d*$/.test(v))
    bad("A prompt release's new version is the prompt version number, such as 4");
  if (kind === "calibration" && !calibrationIds(v))
    throw new ApiError(
      422,
      "bad_calibration_version",

      "A calibration release's new version lists the model ids, one per criterion, such as cal_fc_ab12,cal_lr_cd34",
    );
  if (kind === "config" || kind === "policy") {
    try {
      JSON.parse(v);
    } catch {
      bad('This release\'s new version is the new value as JSON, such as {"explicit_min_severity":2}');
    }
  }
}
export const FindingReviewSchema = z
  .object({ confirmed: z.boolean(), note: z.string().trim().min(3).max(1000) })
  .strict();
export const GradeSchema = z
  .object({ fc: band, lr: band, gra: band, p: band, note: z.string().trim().max(1000).optional() })
  .strict();
export const ResolveSchema = z
  .object({ status: z.enum(["upheld", "rejected"]), note: z.string().trim().min(3).max(1000) })
  .strict();

/**
 * The most support staff may refund without an admin: ₹1,000 (LLD admin endpoints), with the same
 * rough value in the other plan currencies.
 */
export const SUPPORT_REFUND_LIMIT_MINOR: Record<string, number> = {
  INR: 100_000,
  USD: 1_200,
  EUR: 1_100,
  GBP: 1_000,
};
const DEFAULT_LIMIT_MINOR = 1_200;

/** Config keys are namespaced; anything else is refused so a typo can't create a dead key. */
const CONFIG_KEY =
  /^(runtime|billing|limits|agent|planner|memory|feature|regions?):[a-z0-9_.:-]{1,80}$|^[a-z0-9_]{2,60}$/;

export interface AdminDeps {
  db: Db;
  billing: BillingService;
  usage: UsageService;
  storage: StorageProvider;
  config: ConfigRegistry;
  now: () => Date;
}

type Actor = Pick<UserPrincipal, "userId" | "role" | "aal" | "mfaAt">;

/**
 * The admin console's services (LLD admin console). Each change runs audit(actor, action, target,
 * before, after) in the same transaction as the change itself.
 */
export class AdminService {
  constructor(private readonly d: AdminDeps) {}

  // ---- users --------------------------------------------------------------------------------------

  async searchUsers(q: string) {
    const term = q.trim();
    if (term.length < 2) return { users: [] };
    const { rows } = await this.d.db.query(
      `select u.id, u.email, u.display_name, u.role, u.country, u.created_at, u.deleted_at, e.plan_code, e.status as plan_status
       from users u left join entitlements e on e.user_id = u.id
       where ${isUuid(term) ? "u.id = $1::uuid" : "lower(u.email) like $1 or lower(u.display_name) like $1"}
       order by u.created_at desc limit 25`,
      [isUuid(term) ? term : `%${term.toLowerCase().replace(/[%_\\]/g, "\\$&")}%`],
    );
    return { users: rows };
  }

  async user(id: string) {
    if (!isUuid(id)) throw new ApiError(404, "user_not_found", "No such user");
    const user = await one(
      this.d.db,
      "select id, email, display_name, role, country, timezone, created_at, deleted_at from users where id = $1",
      [id],
    );
    if (!user) throw new ApiError(404, "user_not_found", "No such user");
    const balance = await this.d.usage.balance(this.d.db, id);
    const monthStart = new Date(Date.UTC(this.d.now().getUTCFullYear(), this.d.now().getUTCMonth(), 1));
    const [profile, subs, payments, sessions, cost, disputes, grants] = await Promise.all([
      one(
        this.d.db,
        "select goal, cefr, target_band, first_language, onboarding_done from learner_profiles where user_id = $1",
        [id],
      ),
      this.d.db.query(
        `select s.id, p.code as plan_code, p.region as plan_region, s.provider, s.status, s.period_start, s.period_end,
                s.cancel_at, s.grace_until, s.country, s.created_at
         from subscriptions s join plans p on p.id = s.plan_id where s.user_id = $1 order by s.created_at desc`,
        [id],
      ),
      this.d.db.query(
        `select p.id, p.provider, p.amount_minor, p.currency, p.status, p.created_at,
                coalesce((select sum(r.amount_minor) from refunds r where r.payment_id = p.id and r.status in ('requested','pending','succeeded')), 0)::int as refunded_minor
         from payments p where p.user_id = $1 order by p.created_at desc limit 50`,
        [id],
      ),
      this.d.db.query(
        "select id, mode, status, end_reason, billable_s, device, created_at from sessions where user_id = $1 order by created_at desc limit 20",
        [id],
      ),
      one<{ usd: string | null }>(
        this.d.db,
        "select sum(quantity * unit_cost_usd) as usd from usage_ledger where user_id = $1 and at >= $2",
        [id, monthStart],
      ),
      this.d.db.query(
        "select id, kind, reason, status, created_at from disputes where user_id = $1 order by created_at desc limit 20",
        [id],
      ),
      this.d.db.query(
        "select quantity, reason, at from usage_ledger where user_id = $1 and kind = 'grant_s' order by at desc limit 20",
        [id],
      ),
    ]);
    return {
      user,
      profile,
      plan: {
        code: balance.entitlement.plan_code,
        status: balance.entitlement.status,
        provider: balance.entitlement.provider,
        period_end: balance.entitlement.period_end,
      },
      minutes: {
        remaining_seconds: balance.remainingSeconds,
        used_seconds: balance.usedSeconds,
        allowance_seconds: balance.allowanceSeconds,
      },
      subscriptions: subs.rows.map((s) => ({
        ...s,
        region_mismatch: Boolean(s.country && s.plan_region === "IN" && s.country !== "IN"),
      })),
      payments: payments.rows,
      sessions: sessions.rows,
      cost_this_month_usd: Number(cost?.usd ?? 0),
      disputes: disputes.rows,
      grants: grants.rows,
    };
  }

  async grantMinutes(
    actor: Actor,
    userId: string,
    body: z.infer<typeof GrantSchema>,
    idemKey: string | undefined,
  ) {
    if (!isUuid(userId)) throw new ApiError(404, "user_not_found", "No such user");
    return this.d.db.tx(async (q) => {
      const user = await one(q, "select id from users where id = $1 and deleted_at is null", [userId]);
      if (!user) throw new ApiError(404, "user_not_found", "No such user");
      const before = await this.d.usage.remainingSeconds(q, userId);
      const recorded = await this.d.usage.record(q, {
        userId,
        kind: "grant_s",
        quantity: body.minutes * 60,
        idemKey: `grant:${idemKey ?? newId()}`,
        reason: body.reason,
      });
      const after = await this.d.usage.remainingSeconds(q, userId);
      if (recorded) {
        await audit(q, {
          actor: actor.userId,
          role: actor.role,
          action: "minutes.granted",
          target: `user:${userId}`,
          before: { remaining_seconds: before },
          after: { remaining_seconds: after, granted_seconds: body.minutes * 60 },
          reason: body.reason,
        });
      }
      return { granted_seconds: recorded ? body.minutes * 60 : 0, remaining_seconds: after };
    });
  }

  // ---- refunds ------------------------------------------------------------------------------------

  async refund(actor: Actor, body: z.infer<typeof RefundSchema>) {
    return this.d.billing.refund(
      { userId: actor.userId, role: actor.role },
      body.payment_id,
      body.amount_minor,
      body.reason_code,
      body.note ?? null,
      (amount, currency) => {
        const limit = SUPPORT_REFUND_LIMIT_MINOR[currency.toUpperCase()] ?? DEFAULT_LIMIT_MINOR;
        if (actor.role !== "admin" && amount > limit) {
          throw new ApiError(
            403,
            "refund_needs_admin",
            "Refunds over the support limit need an admin",
            false,
            {
              limit_minor: limit,
              currency,
            },
          );
        }
      },
    );
  }

  // ---- costs --------------------------------------------------------------------------------------

  async costs(params: { from?: string; to?: string; group?: string }) {
    const now = this.d.now();
    const to = params.to ? new Date(params.to) : now;
    const from = params.from ? new Date(params.from) : new Date(to.getTime() - 30 * 86_400_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      throw new ApiError(422, "invalid_request", "from and to must be dates with from before to");
    }
    const group = new Set((params.group ?? "day,provider").split(",").map((s) => s.trim()));
    const cols = [
      group.has("day") ? "date_trunc('day', at)::date as day" : null,
      group.has("provider") ? "coalesce(provider, 'unknown') as provider" : null,
      group.has("kind") ? "kind" : null,
    ].filter(Boolean) as string[];
    const by = cols.map((_, i) => String(i + 1)).join(", ");
    const { rows } = await this.d.db.query(
      `select ${cols.length ? `${cols.join(", ")},` : ""} sum(quantity)::bigint as quantity,
              coalesce(sum(quantity * unit_cost_usd), 0)::float8 as cost_usd
       from usage_ledger where at >= $1 and at < $2 and kind not in ('grant_s','topup_s')
       ${by ? `group by ${by} order by ${by}` : ""}`,
      [from, to],
    );
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const perUser = await this.d.db.query<{
      user_id: string;
      email: string | null;
      cost_usd: number;
      plan_code: string;
    }>(
      `select l.user_id, u.email, coalesce(e.plan_code, 'free') as plan_code,
              coalesce(sum(l.quantity * l.unit_cost_usd), 0)::float8 as cost_usd
       from usage_ledger l left join users u on u.id = l.user_id left join entitlements e on e.user_id = l.user_id
       where l.at >= $1 and l.kind not in ('grant_s','topup_s')
       group by l.user_id, u.email, e.plan_code order by cost_usd desc`,
      [monthStart],
    );
    const topCount = Math.max(1, Math.ceil(perUser.rows.length / 100));
    // Alarm at half the plan price (LLD abuse and cost), using app_config billing:fx_to_usd for the rate.
    const fx = await this.d.config.get<Record<string, number>>("billing:fx_to_usd", { USD: 1, INR: 0.012 });
    const plans = await this.d.billing.catalog.all();
    const priceUsd = new Map(plans.map((p) => [p.code, (p.price_minor / 100) * (fx[p.currency] ?? 0)]));
    const alerts = perUser.rows
      .filter((u) => {
        const price = priceUsd.get(u.plan_code) ?? 0;
        return price > 0 ? u.cost_usd > price * 0.5 : u.cost_usd > 1;
      })
      .map((u) => ({ ...u, threshold_usd: (priceUsd.get(u.plan_code) ?? 2) * 0.5 }));
    return {
      from,
      to,
      group: [...group],
      rows,
      total_usd: rows.reduce((s, r) => s + Number(r.cost_usd), 0),
      top_users: perUser.rows.slice(0, Math.max(10, topCount)),
      alerts,
    };
  }

  // ---- config -------------------------------------------------------------------------------------

  async getConfig(key: string) {
    const row = await one(
      this.d.db,
      "select key, value, version, updated_by, updated_at from app_config where key = $1",
      [key],
    );
    if (!row) throw new ApiError(404, "config_not_found", "No such config key");
    return row;
  }

  async listConfig() {
    const { rows } = await this.d.db.query("select key, version, updated_at from app_config order by key");
    return { keys: rows };
  }

  async putConfig(actor: Actor, key: string, body: z.infer<typeof ConfigPutSchema>) {
    if (!CONFIG_KEY.test(key))
      throw new ApiError(422, "invalid_key", "Config keys look like runtime:ielts_coach");
    if (body.value === undefined) throw new ApiError(422, "invalid_request", "value is required");
    const row = await this.d.db.tx(async (q) => {
      const before = await one<{ value: unknown; version: number }>(
        q,
        "select value, version from app_config where key = $1 for update",
        [key],
      );
      if (body.expected_version !== undefined && (before?.version ?? 0) !== body.expected_version) {
        throw new ApiError(409, "version_conflict", "Someone changed this key since you loaded it", false, {
          version: before?.version ?? 0,
        });
      }
      const saved = await one<{ key: string; value: unknown; version: number }>(
        q,
        `insert into app_config (key, value, version, updated_by, updated_at) values ($1, $2::jsonb, 1, $3, now())
         on conflict (key) do update set value = excluded.value, version = app_config.version + 1,
           updated_by = excluded.updated_by, updated_at = now()
         returning key, value, version`,
        [key, json(body.value), actor.userId],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: "config.updated",
        target: `config:${key}`,
        before: before ?? null,
        after: saved,
        reason: body.reason,
      });
      return saved;
    });
    this.d.config.invalidate();
    return row;
  }

  // ---- releases -----------------------------------------------------------------------------------

  async releases() {
    const { rows } = await this.d.db.query(
      `select id, kind, target, from_version, to_version, rationale, gate_results, status, canary_pct,
              approved_by, approved_at, started_at, ended_at, created_at, proposal
       from releases order by (status = 'draft') desc, created_at desc limit 100`,
    );
    return { releases: rows };
  }

  async proposeRelease(actor: Actor, body: z.infer<typeof ReleaseSchema>) {
    checkVersion(body.kind, body.to_version);
    return this.d.db.tx(async (q) => {
      const id = newId();
      const row = await one(
        q,
        `insert into releases (id, kind, target, from_version, to_version, rationale, gate_results, status, canary_pct, salt)
         values ($1, $2, $3, $4, $5, $6, null, 'gating', $7, $8) returning *`,
        [
          id,
          body.kind,
          body.target,
          body.from_version,
          body.to_version,
          body.rationale,
          // A calibration release runs in shadow, so it has no canary share.
          body.kind === "calibration" ? 0 : (body.canary_pct ?? 10),
          randomBytes(8).toString("hex"),
        ],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: "release.proposed",
        target: `release:${id}`,
        after: row,
      });
      // The offline gate runs next (releases/gate.ts); approval waits for its result.
      await emit(q, "release.proposed", id, { release_id: id, kind: body.kind, target: body.target });
      return row;
    });
  }

  /**
   * A person finishes a draft from the weekly propose_changes job: the new version (a prompt version
   * they made, or the policy as JSON) and why, then it goes to the offline eval gate like any release.
   */
  async submitDraft(actor: Actor, id: string, body: z.infer<typeof DraftSubmitSchema>) {
    return this.d.db.tx(async (q) => {
      const before = await this.lockRelease(q, id);
      if (before.status !== "draft")
        throw new ApiError(409, "release_not_draft", "Only a draft can be sent to the eval gate");
      checkVersion(before.kind, body.to_version);
      const row = await one(
        q,
        `update releases set to_version = $2, rationale = $3, canary_pct = $4, status = 'gating',
                updated_at = now() where id = $1 returning *`,
        [id, body.to_version, body.rationale ?? before.rationale, body.canary_pct ?? before.canary_pct],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: "release.proposed",
        target: `release:${id}`,
        before,
        after: row,
      });
      await emit(q, "release.proposed", id, { release_id: id, kind: before.kind, target: before.target });
      return row;
    });
  }

  async dismissDraft(actor: Actor, id: string, reason: string) {
    return this.d.db.tx(async (q) => {
      const before = await this.lockRelease(q, id);
      if (before.status !== "draft")
        throw new ApiError(409, "release_not_draft", "Only a draft can be dismissed");
      const row = await one(
        q,
        "update releases set status = 'cancelled', ended_at = $2, updated_at = now() where id = $1 returning *",
        [id, this.d.now()],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: "release.dismissed",
        target: `release:${id}`,
        before,
        after: row,
        reason,
      });
      return row;
    });
  }

  /**
   * Approving starts the canary, or for a calibration release the 7-day shadow (LLD shadow and canary):
   * it needs a passed gate and a second factor within 15 minutes.
   */
  async approveRelease(actor: Actor, id: string, nowS = this.d.now().getTime() / 1000) {
    requireRecentMfa(actor as UserPrincipal, 15 * 60, nowS);
    return this.d.db
      .tx(async (q) => {
        const before = await this.lockRelease(q, id);
        if (before.status !== "proposed")
          throw new ApiError(409, "release_not_proposed", `This release is ${String(before.status)}`);
        if ((before.gate_results as { passed?: boolean } | null)?.passed !== true) {
          throw new ApiError(409, "gate_not_passed", "The eval gate has not passed for this release");
        }
        const live = await one(
          q,
          "select id from releases where target = $1 and status in ('shadow','canary')",
          [before.target],
        );
        if (live)
          throw new ApiError(
            409,
            "release_already_live",
            "Another release for this target is live; roll it back first",
          );
        const after = await one(
          q,
          `update releases set status = $4, approved_by = $2, approved_at = $3, started_at = $3, updated_at = now()
         where id = $1 returning *`,
          [id, actor.userId, this.d.now(), before.kind === "calibration" ? "shadow" : "canary"],
        );
        await audit(q, {
          actor: actor.userId,
          role: actor.role,
          action: "release.approved",
          target: `release:${id}`,
          before,
          after,
        });
        await emit(q, "release.approved", id, { release_id: id, target: before.target });
        return after;
      })
      .finally(() => this.d.config.invalidate());
  }

  async rollbackRelease(actor: Actor, id: string, reason: string | undefined) {
    return this.d.db
      .tx(async (q) => {
        const before = await this.lockRelease(q, id);
        if (!["approved", "shadow", "canary", "promoted"].includes(String(before.status))) {
          throw new ApiError(409, "release_not_live", `This release is ${String(before.status)}`);
        }
        const after = await one(
          q,
          "update releases set status = 'rolled_back', ended_at = $2, updated_at = now() where id = $1 returning *",
          [id, this.d.now()],
        );
        await audit(q, {
          actor: actor.userId,
          role: actor.role,
          action: "release.rolled_back",
          target: `release:${id}`,
          before,
          after,
          reason,
        });
        await emit(q, "release.rolled_back", id, { release_id: id, target: before.target });
        return after;
      })
      .finally(() => this.d.config.invalidate());
  }

  private async lockRelease(q: Parameters<Parameters<Db["tx"]>[0]>[0], id: string) {
    if (!isUuid(id)) throw new ApiError(404, "release_not_found", "No such release");
    const row = await one<
      Record<string, unknown> & { status: string; target: string; gate_results: unknown }
    >(q, "select * from releases where id = $1 for update", [id]);
    if (!row) throw new ApiError(404, "release_not_found", "No such release");
    return row;
  }

  // ---- blind grading ------------------------------------------------------------------------------

  /** The next item this grader hasn't graded, fewest grades first. No AI score is ever sent. */
  async nextGradingItem(graderId: string) {
    const item = await one<{
      id: string;
      kind: string;
      payload: Record<string, unknown>;
      accent_group: string | null;
    }>(
      this.d.db,
      `select i.id, i.kind, i.payload, i.accent_group
       from eval_items i
       where not exists (select 1 from human_labels h where h.item_id = i.id and h.grader_id = $1)
         and (i.user_id is null or (select c.granted from consents c where c.user_id = i.user_id and c.kind = 'model_improvement' order by c.created_at desc limit 1))
       order by (select count(*) from human_labels h where h.item_id = i.id), i.created_at
       limit 1`,
      [graderId],
    );
    if (!item) return { item: null };
    const remaining = await one<{ n: number }>(
      this.d.db,
      `select count(*)::int as n from eval_items i
       where not exists (select 1 from human_labels h where h.item_id = i.id and h.grader_id = $1)
         and (i.user_id is null or (select c.granted from consents c where c.user_id = i.user_id and c.kind = 'model_improvement' order by c.created_at desc limit 1))`,
      [graderId],
    );
    const p = item.payload;
    const audioKey = typeof p.audio_key === "string" ? p.audio_key : null;
    const url = audioKey
      ? await this.d.storage.signedUrl(
          { key: audioKey, fileId: typeof p.audio_file_id === "string" ? p.audio_file_id : undefined },
          600,
        )
      : null;
    return {
      item: {
        id: item.id,
        kind: item.kind,
        question: typeof p.question === "string" ? p.question : null,
        part: typeof p.part === "number" ? p.part : null,
        transcript: typeof p.transcript === "string" ? p.transcript : null,
        has_audio: Boolean(audioKey),
        audio_url: url,
      },
      remaining: remaining?.n ?? 0,
    };
  }

  /** The item's audio, for storage providers that don't sign URLs (local files). */
  async gradingAudio(itemId: string): Promise<{ bytes: Buffer }> {
    if (!isUuid(itemId)) throw new ApiError(404, "item_not_found", "No such item");
    const item = await one<{ payload: Record<string, unknown> }>(
      this.d.db,
      "select payload from eval_items where id = $1",
      [itemId],
    );
    const key = item?.payload.audio_key;
    if (typeof key !== "string") throw new ApiError(404, "item_not_found", "No audio for this item");
    const fileId = typeof item!.payload.audio_file_id === "string" ? item!.payload.audio_file_id : undefined;
    return { bytes: await this.d.storage.get({ key, fileId }) };
  }

  async grade(actor: Actor, itemId: string, body: z.infer<typeof GradeSchema>) {
    if (!isUuid(itemId)) throw new ApiError(404, "item_not_found", "No such item");
    return this.d.db.tx(async (q) => {
      const item = await one(q, "select id from eval_items where id = $1", [itemId]);
      if (!item) throw new ApiError(404, "item_not_found", "No such item");
      const bands = { fc: body.fc, lr: body.lr, gra: body.gra, p: body.p };
      const before = await one(
        q,
        "select bands, note from human_labels where item_id = $1 and grader_id = $2",
        [itemId, actor.userId],
      );
      await q.query(
        `insert into human_labels (id, item_id, grader_id, bands, note) values ($1, $2, $3, $4::jsonb, $5)
         on conflict (item_id, grader_id) do update set bands = excluded.bands, note = excluded.note`,
        [newId(), itemId, actor.userId, json(bands), body.note ?? null],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: before ? "grade.changed" : "grade.added",
        target: `eval_item:${itemId}`,
        before,
        after: { bands, note: body.note ?? null },
      });
      return { item_id: itemId, bands };
    });
  }

  // ---- disputes -----------------------------------------------------------------------------------

  async disputes(status: string | undefined) {
    const st = status === "all" ? null : (status ?? "open");
    const { rows } = await this.d.db.query(
      `select d.id, d.user_id, u.email, d.kind, d.reason, d.note, d.status, d.resolution, d.created_at, d.resolved_at,
              a.score, a.session_id, t.text as turn_text, t.question_text, d.correction_idx
       from disputes d
       left join users u on u.id = d.user_id
       left join assessments a on a.id = d.assessment_id
       left join turns t on t.id = coalesce(d.turn_id, a.turn_id)
       where ($1::text is null or d.status = $1)
       order by d.created_at limit 100`,
      [st],
    );
    return { disputes: rows };
  }

  /**
   * Upheld or rejected, with a note. An upheld score dispute rescores the session (dispute.resolved);
   * the answer also joins the grading set when the learner allowed model improvement (dispute_to_eval).
   */
  async resolveDispute(actor: Actor, id: string, body: z.infer<typeof ResolveSchema>) {
    if (!isUuid(id)) throw new ApiError(404, "dispute_not_found", "No such dispute");
    return this.d.db.tx(async (q) => {
      const before = await one<{
        id: string;
        user_id: string;
        kind: string;
        status: string;
        reason: string | null;
        assessment_id: string | null;
        turn_id: string | null;
      }>(q, "select * from disputes where id = $1 for update", [id]);
      if (!before) throw new ApiError(404, "dispute_not_found", "No such dispute");
      if (before.status !== "open")
        throw new ApiError(409, "dispute_closed", `This dispute is already ${before.status}`);
      const after = await one(
        q,
        `update disputes set status = $2, resolution = $3, resolved_by = $4, resolved_at = $5, updated_at = now()
         where id = $1 returning id, status, resolution, resolved_at`,
        [id, body.status, body.note, actor.userId, this.d.now()],
      );
      const turn = await one<{
        id: string;
        session_id: string;
        text: string;
        question_text: string | null;
        part: number | null;
        audio_key: string | null;
        audio_file_id: string | null;
      }>(
        q,
        `select t.id, t.session_id, t.text, t.question_text, t.part, t.audio_key, t.audio_file_id
         from turns t where t.id = coalesce($1::uuid, (select turn_id from assessments where id = $2::uuid)) limit 1`,
        [before.turn_id, before.assessment_id],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: `dispute.${body.status}`,
        target: `dispute:${id}`,
        before,
        after,
        reason: body.note,
      });
      await emit(q, "dispute.resolved", id, {
        dispute_id: id,
        status: body.status,
        kind: before.kind,
        session_id: before.kind === "score" ? (turn?.session_id ?? null) : null,
      });
      const consent = await one<{ granted: boolean }>(
        q,
        "select granted from consents where user_id = $1 and kind = 'model_improvement' order by created_at desc limit 1",
        [before.user_id],
      );
      if (turn?.audio_key && consent?.granted) {
        await q.query(
          `insert into eval_items (id, kind, source, user_id, turn_id, payload) values ($1, 'answer', 'dispute', $2, $3, $4::jsonb)`,
          [
            newId(),
            before.user_id,
            turn.id,
            json({
              audio_key: turn.audio_key,
              audio_file_id: turn.audio_file_id,
              question: turn.question_text,
              part: turn.part,
              transcript: turn.text,
              dispute_id: id,
            }),
          ],
        );
      }
      return after;
    });
  }

  // ---- nightly evaluator findings -----------------------------------------------------------------

  /** Failed checks from the nightly evaluator, newest first; safety ones waiting for review on top. */
  async findings(status: "open" | "all") {
    const { rows } = await this.d.db.query(
      `select f.id, f.session_id, f.check_name, f.passed, f.detail, f.created_at, s.mode, s.release_variant
       from eval_findings f left join sessions s on s.id = f.session_id
       where not f.passed and ($1 = 'all' or f.detail->>'review' = 'open')
       order by (f.detail->>'review' = 'open') desc nulls last, f.created_at desc limit 200`,
      [status],
    );
    const { rows: rates } = await this.d.db.query<{ check_name: string; total: number; failed: number }>(
      `select check_name, count(*)::int as total, count(*) filter (where not passed)::int as failed
       from eval_findings where created_at >= $1 group by check_name order by check_name`,
      [new Date(this.d.now().getTime() - 7 * 86_400_000)],
    );
    return { findings: rows, last_7_days: rates };
  }

  /** The tutor turns behind a finding, so a reviewer can judge it. */
  async finding(id: string) {
    if (!isUuid(id)) throw new ApiError(404, "finding_not_found", "No such finding");
    const f = await one<{ id: string; session_id: string | null }>(
      this.d.db,
      "select id, session_id, check_name, passed, detail, created_at from eval_findings where id = $1",
      [id],
    );
    if (!f) throw new ApiError(404, "finding_not_found", "No such finding");
    const { rows: turns } = f.session_id
      ? await this.d.db.query(
          "select idx, speaker, text from turns where session_id = $1 order by idx limit 80",
          [f.session_id],
        )
      : { rows: [] };
    return { finding: f, turns };
  }

  /**
   * A person's verdict on a failed safety check. Only a confirmed one counts for the canary guard,
   * which rolls back a release at once on a confirmed safety failure in its canary.
   */
  async reviewFinding(actor: Actor, id: string, body: z.infer<typeof FindingReviewSchema>) {
    if (!isUuid(id)) throw new ApiError(404, "finding_not_found", "No such finding");
    return this.d.db.tx(async (q) => {
      const before = await one<{ id: string; detail: Record<string, unknown> | null; check_name: string }>(
        q,
        "select id, check_name, detail from eval_findings where id = $1 for update",
        [id],
      );
      if (!before) throw new ApiError(404, "finding_not_found", "No such finding");
      if (before.detail?.review !== "open")
        throw new ApiError(409, "finding_not_open", "This finding has no open review");
      const detail = {
        ...before.detail,
        review: body.confirmed ? "confirmed" : "dismissed",
        confirmed: body.confirmed,
        review_note: body.note,
        reviewed_by: actor.userId,
        reviewed_at: this.d.now().toISOString(),
      };
      await q.query("update eval_findings set detail = $2::jsonb where id = $1", [id, json(detail)]);
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: body.confirmed ? "finding.confirmed" : "finding.dismissed",
        target: `finding:${id}`,
        before: before.detail,
        after: detail,
        reason: body.note,
      });
      return { id, check_name: before.check_name, detail };
    });
  }

  // ---- audit --------------------------------------------------------------------------------------

  async auditLog(target: string | undefined) {
    const { rows } = await this.d.db.query(
      `select a.id, a.actor, u.email as actor_email, a.actor_role, a.action, a.target, a.before, a.after, a.reason, a.created_at
       from audit_log a left join users u on u.id = a.actor
       where ($1::text is null or a.target = $1) order by a.created_at desc limit 100`,
      [target ?? null],
    );
    return { entries: rows };
  }

  static roleCan(role: Role, ...allowed: Role[]): boolean {
    return allowed.includes(role);
  }
}
