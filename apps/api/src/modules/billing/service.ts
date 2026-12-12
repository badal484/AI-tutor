import { webhookFailures } from "../../platform/metrics.js";
import { one, type Db, type Queryable } from "../../db/db.js";
import { ApiError, ConfigError, NonRetryableError } from "../../lib/errors.js";
import { newId } from "../../lib/ids.js";
import { logger } from "../../lib/logger.js";
import { audit } from "../../platform/audit.js";
import { RetryLater } from "../../platform/jobs.js";
import { emit } from "../../platform/outbox.js";
import type { Notifier } from "../notifications/notifier.js";
import { regionFor, type PlanCatalog, type PlanRow } from "./catalog.js";
import {
  ENTITLED,
  type BillingProvider,
  type BillingProviderId,
  type Headers,
  type HostedCheckout,
  type NormalizedEvent,
  type StorePurchases,
  type SubStatus,
  type SubscriptionSnapshot,
} from "./types.js";

export interface SubscriptionRow {
  id: string;
  user_id: string;
  plan_id: string;
  provider: BillingProviderId | "manual";
  provider_sub_id: string;
  provider_customer_id: string | null;
  status: SubStatus;
  period_start: Date | null;
  period_end: Date | null;
  cancel_at: Date | null;
  grace_until: Date | null;
  country: string | null;
  last_event_at: Date;
  updated_at: Date;
}

export interface BillingDeps {
  db: Db;
  catalog: PlanCatalog;
  providers: Partial<Record<BillingProviderId, BillingProvider>>;
  checkout: HostedCheckout | null;
  stores: Partial<Record<"apple" | "google_play", StorePurchases>>;
  notifier: Notifier;
  appUrl: string;
  /** After the provider stops retrying a failed renewal, the plan stays this long before Free. */
  graceDays?: number;
  now?: () => Date;
}

/**
 * The new status for a subscription, given what the provider reports (the normalised state machine).
 * retries_exhausted starts our grace period once; a later recovery clears it.
 */
export function transition(
  current: Pick<SubscriptionRow, "status" | "grace_until"> | null,
  snap: Pick<SubscriptionSnapshot, "status" | "graceUntil">,
  at: Date,
  graceDays: number,
): { status: SubStatus; graceUntil: Date | null } {
  const ourGrace = new Date(at.getTime() + graceDays * 86_400_000);
  if (snap.status === "retries_exhausted") {
    if (current?.status === "expired") return { status: "expired", graceUntil: current.grace_until };
    return {
      status: "grace",
      graceUntil: current?.status === "grace" && current.grace_until ? current.grace_until : ourGrace,
    };
  }
  if (snap.status === "grace") {
    return { status: "grace", graceUntil: snap.graceUntil ?? current?.grace_until ?? ourGrace };
  }
  return { status: snap.status, graceUntil: null };
}

const isEntitled = (s: string | null | undefined): boolean => ENTITLED.includes(s as SubStatus);
/** An invoice that arrives before its subscription waits up to 20 times (with 30 s steps, 10 minutes). */
const MAX_WAITS = 20;

/** Subscriptions, payments and webhooks for every provider (LLD billing and payment webhooks). */
export class BillingService {
  private readonly now: () => Date;
  private readonly graceDays: number;

  constructor(private readonly d: BillingDeps) {
    this.now = d.now ?? (() => new Date());
    this.graceDays = d.graceDays ?? 3;
  }

  get catalog(): PlanCatalog {
    return this.d.catalog;
  }

  provider(id: string): BillingProvider {
    const p = this.d.providers[id as BillingProviderId];
    if (!p) throw new ApiError(404, "unknown_provider", "No such payment provider");
    return p;
  }

  // ---- learner surface ---------------------------------------------------------------------------

  async current(q: Queryable, userId: string): Promise<SubscriptionRow | null> {
    return one<SubscriptionRow>(
      q,
      `select * from subscriptions where user_id = $1 and status = any($2)
       order by period_end desc nulls last limit 1`,
      [userId, [...ENTITLED]],
    );
  }

  /** Plans in the learner's price region, and which of them each store or Stripe can sell. */
  async plans(userId: string) {
    const user = await one<{ country: string | null }>(this.d.db, "select country from users where id = $1", [
      userId,
    ]);
    const region = regionFor(user?.country);
    const current = await this.current(this.d.db, userId);
    const plans = (await this.d.catalog.all()).filter((p) => p.code !== "free" && p.region === region);
    return {
      region,
      current: current
        ? {
            plan_code: (await this.d.catalog.byId(current.plan_id))?.code ?? null,
            provider: current.provider,
            status: current.status,
            period_end: current.period_end,
            cancel_at: current.cancel_at,
            can_manage_on_web: current.provider === "stripe",
          }
        : null,
      plans: plans.map((p) => ({
        code: p.code,
        name: p.name,
        price_minor: p.price_minor,
        currency: p.currency,
        interval: p.interval,
        voice_minutes: p.voice_minutes,
        mock_tests: p.mock_tests,
        features: p.features,
        stripe: Boolean(p.provider_plan_ids.stripe && this.d.checkout && this.d.providers.stripe?.configured),
        apple_product_id: this.d.providers.apple?.configured ? (p.provider_plan_ids.apple ?? null) : null,
        google_product_id: this.d.providers.google_play?.configured
          ? (p.provider_plan_ids.google_play ?? null)
          : null,
      })),
    };
  }

  /** A Stripe Checkout link for the plan (POST /v1/billing/checkout). */
  async checkout(userId: string, planCode: string, idempotencyKey: string): Promise<{ url: string }> {
    const checkout = this.d.checkout;
    if (!checkout || !this.d.providers.stripe?.configured) {
      throw new ApiError(503, "billing_not_configured", "Payments are not switched on yet");
    }
    const plan = await this.d.catalog.byCode(planCode);
    const priceId = plan?.provider_plan_ids.stripe;
    if (!plan || !plan.active || plan.code === "free" || !priceId) {
      throw new ApiError(404, "plan_not_found", "No such plan");
    }
    const user = await one<{ email: string | null; country: string | null }>(
      this.d.db,
      "select email, country from users where id = $1",
      [userId],
    );
    if (plan.region !== regionFor(user?.country)) {
      throw new ApiError(409, "wrong_region", "This plan is priced for another region");
    }
    const current = await this.current(this.d.db, userId);
    if (current) {
      throw new ApiError(
        409,
        "already_subscribed",
        "You already have a plan; change it from Manage billing",
        false,
        {
          provider: current.provider,
        },
      );
    }
    const prior = await one<{ provider_customer_id: string }>(
      this.d.db,
      `select provider_customer_id from subscriptions where user_id = $1 and provider = 'stripe'
         and provider_customer_id is not null order by created_at desc limit 1`,
      [userId],
    );
    const base = this.d.appUrl.replace(/\/$/, "");
    const s = await checkout.createCheckout({
      userId,
      email: user?.email ?? null,
      customerId: prior?.provider_customer_id ?? null,
      priceId,
      planCode: plan.code,
      successUrl: `${base}/account?billing=success`,
      cancelUrl: `${base}/account?billing=cancelled`,
      idempotencyKey,
    });
    return { url: s.url };
  }

  /** Stripe's customer portal, where the learner changes card or cancels (POST /v1/billing/portal). */
  async portal(userId: string): Promise<{ url: string }> {
    if (!this.d.checkout)
      throw new ApiError(503, "billing_not_configured", "Payments are not switched on yet");
    const row = await one<{ provider_customer_id: string }>(
      this.d.db,
      `select provider_customer_id from subscriptions where user_id = $1 and provider = 'stripe'
         and provider_customer_id is not null order by created_at desc limit 1`,
      [userId],
    );
    if (!row) throw new ApiError(404, "no_billing_account", "There is no card payment to manage");
    return this.d.checkout.createPortal(
      row.provider_customer_id,
      `${this.d.appUrl.replace(/\/$/, "")}/account`,
    );
  }

  /** The phone reports an App Store or Play purchase; the store's API confirms it before minutes change. */
  async linkPurchase(userId: string, provider: "apple" | "google_play", input: Record<string, unknown>) {
    const store = this.d.stores[provider];
    if (!store || !this.d.providers[provider]?.configured) {
      throw new ApiError(503, "billing_not_configured", "In-app purchases are not switched on yet");
    }
    const ev = await store.linkPurchase(input);
    const snap = ev.subscription!;
    if (snap.userId && snap.userId !== userId.toLowerCase()) {
      throw new ApiError(
        409,
        "purchase_belongs_to_another_account",
        "This purchase is linked to another account",
      );
    }
    snap.userId = userId;
    await this.d.db.tx(async (q) => {
      const existing = await one<{ user_id: string }>(
        q,
        "select user_id from subscriptions where provider = $1 and provider_sub_id = $2",
        [provider, snap.ref],
      );
      if (existing && existing.user_id !== userId) {
        throw new ApiError(
          409,
          "purchase_belongs_to_another_account",
          "This purchase is linked to another account",
        );
      }
      await this.apply(q, { ...ev, kind: existing ? "reconcile" : "activated" }, provider);
    });
    return this.plans(userId);
  }

  // ---- webhooks -----------------------------------------------------------------------------------

  /**
   * POST /webhooks/{provider}: verify the signature on the raw body, store the event once and queue it,
   * then answer at once. Duplicates are answered the same way and change nothing.
   */
  async receiveWebhook(providerId: string, raw: Buffer, headers: Headers): Promise<{ duplicate: boolean }> {
    const provider = this.provider(providerId);
    if (!provider.configured) {
      throw new ApiError(503, "billing_not_configured", `${providerId} is not configured`, true);
    }
    let v;
    try {
      v = await provider.verifyWebhook(raw, headers);
    } catch (err) {
      if (err instanceof ConfigError) throw new ApiError(503, "billing_not_configured", err.message, true);
      webhookFailures.inc({ provider: provider.id, stage: "verify" });
      throw err;
    }
    return this.d.db.tx(async (q) => {
      const id = newId();
      const ins = await q.query(
        `insert into webhook_events (id, provider, provider_event_id, event_type, signature_ok, raw_body)
         values ($1, $2, $3, $4, true, $5) on conflict (provider, provider_event_id) do nothing`,
        [id, provider.id, v.eventId, v.type, raw],
      );
      if (ins.rowCount === 0) return { duplicate: true };
      await emit(q, "webhook.received", v.ref, { webhook_event_id: id, provider: provider.id, type: v.type });
      return { duplicate: false };
    });
  }

  /** The billing_event workflow: normalise one stored webhook and apply it. */
  async processWebhook(webhookEventId: string, attempt = 0): Promise<{ applied: number; skipped?: string }> {
    const row = await one<{
      provider: string;
      raw_body: Uint8Array;
      processed_at: Date | null;
      event_type: string;
    }>(this.d.db, "select provider, raw_body, processed_at, event_type from webhook_events where id = $1", [
      webhookEventId,
    ]);
    if (!row) return { applied: 0, skipped: "missing" };
    if (row.processed_at) return { applied: 0, skipped: "already processed" };
    const provider = this.provider(row.provider);
    try {
      const events = await provider.normalize(Buffer.from(row.raw_body));
      await this.d.db.tx(async (q) => {
        for (const ev of events) await this.apply(q, ev, provider.id);
        await q.query("update webhook_events set processed_at = $2, error = null where id = $1", [
          webhookEventId,
          this.now(),
        ]);
      });
      return { applied: events.length };
    } catch (err) {
      if (!(err instanceof RetryLater)) webhookFailures.inc({ provider: provider.id, stage: "process" });
      const message = err instanceof Error ? err.message : String(err);
      // A planned wait isn't a failure, so it leaves error empty and stays off the failing-webhooks gauge
      // until it gives up.
      const waiting = err instanceof RetryLater && attempt < MAX_WAITS;
      await this.d.db.query("update webhook_events set error = $2 where id = $1", [
        webhookEventId,
        waiting ? null : (err instanceof RetryLater ? `gave up waiting: ${message}` : message).slice(0, 500),
      ]);
      if (err instanceof RetryLater) {
        if (attempt >= MAX_WAITS) {
          logger.warn({ webhookEventId, type: row.event_type }, "billing event still waiting; giving up");
          return { applied: 0, skipped: "waited too long" };
        }
        // Run again later through the outbox, like the report's wait for scores.
        await emit(
          this.d.db,
          "webhook.received",
          webhookEventId,
          {
            webhook_event_id: webhookEventId,
            provider: provider.id,
            type: row.event_type,
            attempt: attempt + 1,
          },
          { availableAt: new Date(this.now().getTime() + err.delayMs) },
        );
        throw err;
      }
      if (err instanceof NonRetryableError || err instanceof ApiError) {
        logger.warn({ webhookEventId, type: row.event_type, err: message }, "billing event not applied");
        return { applied: 0, skipped: message };
      }
      throw err;
    }
  }

  // ---- the state machine --------------------------------------------------------------------------

  /** Apply one normalised event in the caller's transaction. */
  async apply(q: Queryable, ev: NormalizedEvent, provider: BillingProviderId): Promise<void> {
    for (const r of ev.refunds ?? []) {
      const refund = await one<{ id: string; payment_id: string }>(
        q,
        "update refunds set status = $2, updated_at = now() where provider_refund_id = $1 returning id, payment_id",
        [r.refundRef, r.status],
      );
      if (refund) await this.refreshPaymentStatus(q, refund.payment_id);
      else logger.info({ refund: r.refundRef }, "refund made outside the admin console; not tracked");
    }

    let sub: SubscriptionRow | null = null;
    if (ev.subscription) sub = await this.applySubscription(q, ev, ev.subscription);
    else if (ev.subscriptionRef) {
      sub = await one<SubscriptionRow>(
        q,
        "select * from subscriptions where provider = $1 and provider_sub_id = $2",
        [provider, ev.subscriptionRef],
      );
    }

    if (ev.payment) {
      if (!sub) {
        // An invoice can arrive before the checkout event that tells us whose subscription it is.
        throw new RetryLater(30_000);
      }
      await q.query(
        `insert into payments (id, subscription_id, user_id, provider, provider_payment_id, amount_minor, currency,
                               tax_minor, fee_minor, status, raw)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
         on conflict (provider, provider_payment_id) do update set status = excluded.status, updated_at = now()`,
        [
          newId(),
          sub.id,
          sub.user_id,
          provider,
          ev.payment.ref,
          ev.payment.amountMinor,
          ev.payment.currency,
          ev.payment.taxMinor ?? null,
          ev.payment.feeMinor ?? null,
          ev.payment.status,
          JSON.stringify({ ...(ev.payment.raw as object), country: ev.payment.country ?? null }),
        ],
      );
    }

    if (sub && (ev.kind === "payment_failed" || ev.kind === "retries_exhausted")) {
      await this.notifyPaymentProblem(q, sub, ev.kind);
    }
  }

  private async applySubscription(
    q: Queryable,
    ev: NormalizedEvent,
    snap: SubscriptionSnapshot,
  ): Promise<SubscriptionRow> {
    const plan = await this.d.catalog.forProvider(snap.provider, snap.providerPlanId, q);
    if (!plan) {
      throw new NonRetryableError(`no plan sells ${snap.provider} ${snap.providerPlanId ?? "(none)"}`);
    }
    const existing = await one<SubscriptionRow>(
      q,
      "select * from subscriptions where provider = $1 and provider_sub_id = $2 for update",
      [snap.provider, snap.ref],
    );
    const userId = existing?.user_id ?? snap.userId;
    if (!userId) throw new NonRetryableError(`${snap.provider} subscription ${snap.ref} carries no user`);
    const user = await one<{ id: string }>(q, "select id from users where id = $1 and deleted_at is null", [
      userId,
    ]);
    if (!user) throw new NonRetryableError(`subscription ${snap.ref} belongs to no current user`);

    // Out-of-order delivery: an older event never overwrites a newer one. Reconcile is the API's truth.
    if (existing && ev.kind !== "reconcile" && existing.last_event_at > ev.occurredAt) return existing;

    const next = transition(existing, snap, ev.occurredAt, this.graceDays);
    this.checkRegion(plan, snap);
    const row = await one<SubscriptionRow>(
      q,
      `insert into subscriptions (id, user_id, plan_id, provider, provider_sub_id, provider_customer_id, status,
                                  period_start, period_end, cancel_at, trial_end, grace_until, country, environment,
                                  last_event_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       on conflict (provider, provider_sub_id) do update set
         plan_id = excluded.plan_id, status = excluded.status,
         provider_customer_id = coalesce(excluded.provider_customer_id, subscriptions.provider_customer_id),
         period_start = coalesce(excluded.period_start, subscriptions.period_start),
         period_end = coalesce(excluded.period_end, subscriptions.period_end),
         cancel_at = excluded.cancel_at, trial_end = excluded.trial_end, grace_until = excluded.grace_until,
         country = coalesce(excluded.country, subscriptions.country),
         environment = coalesce(excluded.environment, subscriptions.environment),
         last_event_at = greatest(subscriptions.last_event_at, excluded.last_event_at), updated_at = now()
       returning *`,
      [
        newId(),
        userId,
        plan.id,
        snap.provider,
        snap.ref,
        snap.customerId,
        next.status,
        snap.periodStart,
        snap.periodEnd,
        snap.cancelAt,
        snap.trialEnd,
        next.graceUntil,
        snap.country ?? null,
        snap.environment ?? null,
        ev.occurredAt,
      ],
    );
    if (snap.replaces) {
      await q.query(
        `update subscriptions set status = 'expired', updated_at = now()
         where provider = $1 and provider_sub_id = $2 and status = any($3)`,
        [snap.provider, snap.replaces, [...ENTITLED]],
      );
    }
    if (!existing || existing.status !== next.status || existing.plan_id !== plan.id) {
      await emit(q, "subscription.changed", row!.id, {
        user_id: userId,
        provider: snap.provider,
        from: existing?.status ?? null,
        to: next.status,
        plan_code: plan.code,
        kind: ev.kind,
      });
    }
    return row!;
  }

  /**
   * The price region is the card's or store account's country, not the IP (Global-readiness 6). A
   * mismatch is kept on the subscription (country) and shown in the admin console; Stripe Radar blocks it
   * at payment time with a rule on card country and currency.
   */
  private checkRegion(plan: PlanRow, snap: SubscriptionSnapshot): void {
    if (snap.country && plan.region !== regionFor(snap.country)) {
      logger.warn(
        { provider: snap.provider, ref: snap.ref, plan: plan.code, country: snap.country },
        "subscription bought outside its price region",
      );
    }
  }

  private async refreshPaymentStatus(q: Queryable, paymentId: string): Promise<void> {
    await q.query(
      `update payments p set status = case
          when r.done >= p.amount_minor then 'refunded'
          when r.done > 0 then 'partially_refunded' else p.status end, updated_at = now()
       from (select coalesce(sum(amount_minor) filter (where status = 'succeeded'), 0) as done
             from refunds where payment_id = $1) r
       where p.id = $1`,
      [paymentId],
    );
  }

  private async notifyPaymentProblem(q: Queryable, sub: SubscriptionRow, kind: string): Promise<void> {
    const key = `${sub.id}:${sub.period_end?.toISOString() ?? "none"}`;
    const ins = await q.query(
      `insert into notification_log (id, kind, target_id, user_id, channel) values ($1, $2, $3, $4, 'email')
       on conflict (kind, target_id) do nothing`,
      [newId(), `billing:${kind}`, key, sub.user_id],
    );
    if (ins.rowCount === 0) return;
    const user = await one<{ email: string | null }>(q, "select email from users where id = $1", [
      sub.user_id,
    ]);
    const where =
      sub.provider === "stripe"
        ? `Update your card under Account, Manage billing: ${this.d.appUrl.replace(/\/$/, "")}/account`
        : sub.provider === "apple"
          ? "Update your payment method in your Apple ID settings."
          : "Update your payment method in the Google Play app, under Payments and subscriptions.";
    const text =
      kind === "retries_exhausted"
        ? `We couldn't take payment for your plan. You keep your minutes for ${this.graceDays} more days; after that your account moves to Free and keeps all your data. ${where}`
        : `Your last payment for your plan didn't go through. We'll try again over the next few days. ${where}`;
    if (user?.email) {
      await this.d.notifier.email({ to: user.email, subject: "A problem with your payment", text });
    }
  }

  // ---- scheduled ----------------------------------------------------------------------------------

  /**
   * Nightly reconcile_billing: ask each provider about subscriptions that are paid or changed in the
   * last 48 hours and fix any difference through the same state machine.
   */
  async reconcile(): Promise<Record<string, { checked: number; fixed: number; error?: string }>> {
    const out: Record<string, { checked: number; fixed: number; error?: string }> = {};
    const since = new Date(this.now().getTime() - 48 * 3_600_000);
    for (const provider of Object.values(this.d.providers)) {
      if (!provider?.configured) continue;
      const stats = { checked: 0, fixed: 0 } as { checked: number; fixed: number; error?: string };
      out[provider.id] = stats;
      const { rows } = await this.d.db.query<SubscriptionRow & { plan_provider_id: string | null }>(
        `select * from subscriptions where provider = $1 and (status = any($2) or updated_at > $3)
         order by updated_at limit 1000`,
        [provider.id, [...ENTITLED], since],
      );
      for (const row of rows) {
        stats.checked++;
        let snap: SubscriptionSnapshot | null;
        try {
          const plan = await this.d.catalog.byId(row.plan_id);
          snap = await provider.fetchSubscription(
            row.provider_sub_id,
            plan?.provider_plan_ids[provider.id] ?? null,
          );
        } catch (err) {
          stats.error = err instanceof Error ? err.message : String(err);
          if (err instanceof ConfigError) break;
          continue;
        }
        if (!snap) {
          if (!isEntitled(row.status)) continue;
          snap = {
            provider: provider.id,
            ref: row.provider_sub_id,
            userId: row.user_id,
            providerPlanId: (await this.d.catalog.byId(row.plan_id))?.provider_plan_ids[provider.id] ?? null,
            status: "expired",
            periodStart: row.period_start,
            periodEnd: row.period_end,
            cancelAt: row.cancel_at,
            trialEnd: null,
            customerId: row.provider_customer_id,
          };
        }
        const next = transition(row, snap, this.now(), this.graceDays);
        const sameEnd = (row.period_end?.getTime() ?? null) === (snap.periodEnd?.getTime() ?? null);
        if (next.status === row.status && sameEnd) continue;
        stats.fixed++;
        logger.warn(
          { provider: provider.id, ref: row.provider_sub_id, ours: row.status, theirs: snap.status },
          "billing reconcile fixed a difference",
        );
        await this.d.db.tx((q) =>
          this.apply(q, { kind: "reconcile", occurredAt: this.now(), subscription: snap }, provider.id),
        );
      }
    }
    return out;
  }

  /** Grace periods that ran out: the learner moves to Free and keeps every bit of their data. */
  async expireGrace(): Promise<{ expired: number }> {
    return this.d.db.tx(async (q) => {
      const { rows } = await q.query<{ id: string; user_id: string; provider: string }>(
        `update subscriptions set status = 'expired', updated_at = now()
         where status = 'grace' and grace_until is not null and grace_until <= $1
         returning id, user_id, provider`,
        [this.now()],
      );
      for (const r of rows) {
        await emit(q, "subscription.changed", r.id, {
          user_id: r.user_id,
          provider: r.provider,
          from: "grace",
          to: "expired",
          kind: "grace_ended",
        });
      }
      return { expired: rows.length };
    });
  }

  // ---- account deletion and refunds ---------------------------------------------------------------

  /** PaymentsHook: deleting an account stops its renewals first. */
  async cancelAllForUser(userId: string): Promise<void> {
    const { rows } = await this.d.db.query<SubscriptionRow>(
      "select * from subscriptions where user_id = $1 and status = any($2)",
      [userId, [...ENTITLED]],
    );
    for (const row of rows) {
      const provider = this.d.providers[row.provider as BillingProviderId];
      if (provider?.configured) {
        const plan = await this.d.catalog.byId(row.plan_id);
        const result = await provider.cancel(
          row.provider_sub_id,
          plan?.provider_plan_ids[provider.id] ?? null,
        );
        if (result === "unsupported") {
          logger.info(
            { provider: row.provider },
            "store subscription must be cancelled by the learner in the store",
          );
        }
      }
      await this.d.db.query(
        "update subscriptions set status = 'cancelled', updated_at = now() where id = $1",
        [row.id],
      );
    }
  }

  /**
   * Refund a payment through its provider (POST /admin/refunds). The refund row and its audit row are
   * written first, in one transaction; the provider is then called with the refund's id as its
   * idempotency key, so a retry never refunds twice.
   */
  async refund(
    actor: { userId: string; role: string },
    paymentId: string,
    amountMinor: number | undefined,
    reasonCode: string,
    note: string | null,
    canRefund: (amountMinor: number, currency: string) => void,
  ) {
    const prepared = await this.d.db.tx(async (q) => {
      const payment = await one<{
        id: string;
        user_id: string | null;
        provider: BillingProviderId;
        provider_payment_id: string;
        amount_minor: number;
        currency: string;
        status: string;
        raw: unknown;
      }>(q, "select * from payments where id = $1 for update", [paymentId]);
      if (!payment) throw new ApiError(404, "payment_not_found", "No such payment");
      if (payment.status === "failed")
        throw new ApiError(409, "payment_failed", "This payment was never taken");
      const done = await one<{ n: number }>(
        q,
        "select coalesce(sum(amount_minor), 0)::int as n from refunds where payment_id = $1 and status in ('requested','pending','succeeded')",
        [paymentId],
      );
      const remaining = payment.amount_minor - Number(done?.n ?? 0);
      const amount = amountMinor ?? remaining;
      if (amount <= 0 || amount > remaining) {
        throw new ApiError(
          422,
          "refund_too_large",
          `At most ${remaining} ${payment.currency} minor units can be refunded`,
        );
      }
      canRefund(amount, payment.currency);
      const id = newId();
      await q.query(
        `insert into refunds (id, payment_id, user_id, amount_minor, currency, reason, status, requested_by)
         values ($1, $2, $3, $4, $5, $6, 'requested', $7)`,
        [
          id,
          paymentId,
          payment.user_id,
          amount,
          payment.currency,
          note ? `${reasonCode}: ${note}` : reasonCode,
          actor.userId,
        ],
      );
      await audit(q, {
        actor: actor.userId,
        role: actor.role,
        action: "refund.requested",
        target: `payment:${paymentId}`,
        after: { refund_id: id, amount_minor: amount, currency: payment.currency },
        reason: note ? `${reasonCode}: ${note}` : reasonCode,
      });
      return { id, payment, amount };
    });

    const provider = this.provider(prepared.payment.provider);
    try {
      const r = await provider.refund(
        {
          ref: prepared.payment.provider_payment_id,
          amountMinor: prepared.payment.amount_minor,
          raw: prepared.payment.raw,
        },
        prepared.amount,
        reasonCode,
        `refund:${prepared.id}`,
      );
      await this.d.db.tx(async (q) => {
        await q.query(
          "update refunds set status = $2, provider_refund_id = $3, updated_at = now() where id = $1",
          [prepared.id, r.status, r.refundRef],
        );
        await this.refreshPaymentStatus(q, prepared.payment.id);
      });
      return {
        id: prepared.id,
        status: r.status,
        amount_minor: prepared.amount,
        currency: prepared.payment.currency,
      };
    } catch (err) {
      const rejected = err instanceof ApiError && err.status < 500;
      await this.d.db.query("update refunds set status = $2, updated_at = now() where id = $1", [
        prepared.id,
        rejected ? "rejected" : "failed",
      ]);
      if (err instanceof ApiError) throw err;
      throw new ApiError(502, "refund_failed", "The payment provider did not take the refund", true);
    }
  }
}
