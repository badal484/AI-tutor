import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError, ConfigError, ProviderError } from "../../lib/errors.js";
import type {
  BillingProvider,
  Headers,
  HostedCheckout,
  NormalizedEvent,
  PaymentSnapshot,
  RefundSnapshot,
  SubscriptionSnapshot,
  VerifiedWebhook,
} from "./types.js";

const API = "https://api.stripe.com";
/** Stripe's own default tolerance for the signed timestamp. */
const TOLERANCE_S = 300;

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const date = (v: unknown): Date | null => (num(v) === null ? null : new Date((v as number) * 1000));
const idOf = (v: unknown): string | null => str(v) ?? str((v as Obj | null)?.id);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

/** application/x-www-form-urlencoded with Stripe's bracket notation for nested fields. */
export function formEncode(data: Obj, prefix = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === "object") parts.push(formEncode(item as Obj, `${key}[${i}]`));
        else parts.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof v === "object") parts.push(formEncode(v as Obj, key));
    else parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return parts.filter(Boolean).join("&");
}

/**
 * Stripe-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">. Several secrets may be set (comma
 * separated) so retries signed with the old secret still verify during a rotation.
 */
export function verifyStripeSignature(
  raw: Buffer,
  header: string | undefined,
  secrets: string[],
  nowS: number,
): void {
  if (!header) throw new ApiError(400, "signature_missing", "Stripe-Signature header is missing");
  const fields = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = Number(fields.find(([k]) => k === "t")?.[1]);
  const sigs = fields.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isFinite(t) || sigs.length === 0) {
    throw new ApiError(400, "signature_invalid", "Stripe-Signature header is malformed");
  }
  if (Math.abs(nowS - t) > TOLERANCE_S) {
    throw new ApiError(400, "signature_expired", "Stripe-Signature timestamp is too old");
  }
  const signed = Buffer.concat([Buffer.from(`${t}.`), raw]);
  const ok = secrets.some((secret) => {
    const expected = Buffer.from(createHmac("sha256", secret).update(signed).digest("hex"));
    return sigs.some((s) => {
      const got = Buffer.from(s);
      return got.length === expected.length && timingSafeEqual(got, expected);
    });
  });
  if (!ok) throw new ApiError(400, "signature_invalid", "Stripe signature does not match");
}

/** A Stripe subscription object as our normalised snapshot. */
export function stripeSnapshot(sub: Obj): SubscriptionSnapshot {
  const item = obj((obj(sub.items).data as Obj[] | undefined)?.[0]);
  const periodStart = date(item.current_period_start ?? sub.current_period_start);
  const periodEnd = date(item.current_period_end ?? sub.current_period_end);
  const raw = str(sub.status);
  let status: SubscriptionSnapshot["status"];
  switch (raw) {
    case "trialing":
    case "active":
    case "past_due":
      status = raw;
      break;
    case "unpaid":
      status = "retries_exhausted";
      break;
    case "canceled": {
      const reason = str(obj(sub.cancellation_details).reason);
      const endedAt = date(sub.ended_at);
      if (reason === "payment_failed") status = "retries_exhausted";
      else if (endedAt && periodEnd && endedAt.getTime() < periodEnd.getTime() - 60_000) status = "cancelled";
      else status = "expired";
      break;
    }
    default: // incomplete, incomplete_expired, paused: no paid minutes
      status = "expired";
  }
  const pm = obj(sub.default_payment_method);
  return {
    provider: "stripe",
    ref: String(sub.id),
    userId: str(obj(sub.metadata).user_id),
    providerPlanId: idOf(item.price),
    status,
    periodStart,
    periodEnd,
    cancelAt: date(sub.cancel_at) ?? (sub.cancel_at_period_end === true ? periodEnd : null),
    trialEnd: date(sub.trial_end),
    customerId: idOf(sub.customer),
    country: str(obj(pm.card).country),
  };
}

/** The subscription an invoice belongs to, in both the older and the 2025 invoice shapes. */
const invoiceSubscription = (inv: Obj): string | null =>
  idOf(inv.subscription) ?? idOf(obj(obj(inv.parent).subscription_details).subscription);

function invoicePayment(inv: Obj, status: PaymentSnapshot["status"]): PaymentSnapshot {
  const tax = (inv.total_taxes as { amount?: number }[] | undefined)?.reduce(
    (s, t) => s + (t.amount ?? 0),
    0,
  );
  return {
    ref: String(inv.id),
    amountMinor: num(status === "succeeded" ? inv.amount_paid : inv.amount_due) ?? 0,
    currency: String(inv.currency ?? "").toUpperCase(),
    taxMinor: num(inv.tax) ?? tax ?? null,
    feeMinor: null,
    status,
    raw: { invoice: inv.id, payment_intent: idOf(inv.payment_intent), customer: idOf(inv.customer) },
  };
}

export interface StripeConfig {
  secretKey: string;
  webhookSecrets: string[];
}

/** Stripe Billing over its REST API (Checkout, the customer portal, subscriptions, refunds). */
export class StripeBilling implements BillingProvider, HostedCheckout {
  readonly id = "stripe" as const;

  constructor(
    private readonly cfg: StripeConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly nowS: () => number = () => Date.now() / 1000,
  ) {}

  get configured(): boolean {
    return Boolean(this.cfg.secretKey && this.cfg.webhookSecrets.length);
  }

  private async call<T = Obj>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: Obj,
    idempotencyKey?: string,
  ): Promise<T> {
    if (!this.cfg.secretKey) throw new ConfigError("STRIPE_SECRET_KEY is not set");
    const headers: Record<string, string> = { authorization: `Bearer ${this.cfg.secretKey}` };
    if (body) headers["content-type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const res = await this.fetchFn(`${API}${path}`, {
      method,
      headers,
      body: body ? formEncode(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      const msg = str(obj(obj(safeJson(text)).error).message) ?? text.slice(0, 200);
      throw new ProviderError(
        `Stripe ${method} ${path}: ${res.status} ${msg}`,
        "stripe",
        res.status >= 500 || res.status === 429,
      );
    }
    return safeJson(text) as T;
  }

  async createCheckout(
    req: Parameters<HostedCheckout["createCheckout"]>[0],
  ): Promise<{ url: string; id: string }> {
    const s = await this.call(
      "POST",
      "/v1/checkout/sessions",
      {
        mode: "subscription",
        line_items: [{ price: req.priceId, quantity: 1 }],
        client_reference_id: req.userId,
        customer: req.customerId ?? undefined,
        customer_email: req.customerId ? undefined : (req.email ?? undefined),
        metadata: { user_id: req.userId, plan_code: req.planCode },
        subscription_data: { metadata: { user_id: req.userId, plan_code: req.planCode } },
        success_url: req.successUrl,
        cancel_url: req.cancelUrl,
      },
      req.idempotencyKey,
    );
    const url = str(s.url);
    if (!url) throw new ProviderError("Stripe returned a checkout session without a URL", "stripe", true);
    return { url, id: String(s.id) };
  }

  async createPortal(customerId: string, returnUrl: string): Promise<{ url: string }> {
    const s = await this.call("POST", "/v1/billing_portal/sessions", {
      customer: customerId,
      return_url: returnUrl,
    });
    return { url: String(s.url) };
  }

  async verifyWebhook(raw: Buffer, headers: Headers): Promise<VerifiedWebhook> {
    if (!this.cfg.webhookSecrets.length) throw new ConfigError("STRIPE_WEBHOOK_SECRET is not set");
    verifyStripeSignature(raw, headers["stripe-signature"], this.cfg.webhookSecrets, this.nowS());
    const ev = obj(safeJson(raw.toString("utf8")));
    const o = obj(obj(ev.data).object);
    const ref =
      str(o.object) === "subscription"
        ? idOf(o.id)
        : str(o.object) === "invoice"
          ? invoiceSubscription(o)
          : idOf(o.subscription);
    if (!str(ev.id) || !str(ev.type)) throw new ApiError(400, "invalid_event", "Not a Stripe event");
    return { eventId: String(ev.id), type: String(ev.type), ref };
  }

  async normalize(raw: Buffer): Promise<NormalizedEvent[]> {
    const ev = obj(safeJson(raw.toString("utf8")));
    const type = String(ev.type);
    const o = obj(obj(ev.data).object);
    const occurredAt = date(ev.created) ?? new Date(this.nowS() * 1000);
    switch (type) {
      case "checkout.session.completed": {
        const subId = idOf(o.subscription);
        if (str(o.mode) !== "subscription" || !subId) return [];
        const snap = await this.fetchSubscription(subId);
        if (!snap) return [];
        snap.userId ??= str(o.client_reference_id) ?? str(obj(o.metadata).user_id);
        return [{ kind: "activated", occurredAt, subscription: snap }];
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.resumed":
      case "customer.subscription.paused":
        return [
          {
            kind: type.endsWith("created") ? "activated" : "updated",
            occurredAt,
            subscription: stripeSnapshot(o),
          },
        ];
      case "customer.subscription.deleted": {
        const snap = stripeSnapshot(o);
        const kind =
          snap.status === "retries_exhausted"
            ? "retries_exhausted"
            : snap.status === "cancelled"
              ? "cancelled"
              : "expired";
        return [{ kind, occurredAt, subscription: snap }];
      }
      case "invoice.paid":
        return [
          {
            kind: "charged",
            occurredAt,
            subscription: null,
            subscriptionRef: invoiceSubscription(o),
            payment: invoicePayment(o, "succeeded"),
          },
        ];
      case "invoice.payment_failed": {
        const subId = invoiceSubscription(o);
        const snap = subId ? await this.fetchSubscription(subId) : null;
        return [
          {
            kind: "payment_failed",
            occurredAt,
            subscription: snap,
            subscriptionRef: subId,
            payment: {
              ...invoicePayment(o, "failed"),
              ref: `${String(o.id)}:failed:${String(o.attempt_count ?? 1)}`,
            },
          },
        ];
      }
      case "charge.refunded":
      case "refund.updated":
      case "refund.created": {
        const list: Obj[] =
          type === "charge.refunded" ? ((obj(o.refunds).data as Obj[] | undefined) ?? []) : [o];
        const refunds: RefundSnapshot[] = list.map((r) => ({
          refundRef: String(r.id),
          paymentRef: null,
          amountMinor: num(r.amount) ?? 0,
          status:
            r.status === "succeeded"
              ? "succeeded"
              : r.status === "failed" || r.status === "canceled"
                ? "failed"
                : "pending",
        }));
        return [{ kind: "refunded", occurredAt, subscription: null, refunds }];
      }
      default:
        return [];
    }
  }

  async fetchSubscription(ref: string): Promise<SubscriptionSnapshot | null> {
    try {
      const sub = await this.call(
        "GET",
        `/v1/subscriptions/${encodeURIComponent(ref)}?expand[]=default_payment_method`,
      );
      return stripeSnapshot(sub);
    } catch (err) {
      if (err instanceof ProviderError && / 404 /.test(err.message)) return null;
      throw err;
    }
  }

  async cancel(ref: string): Promise<"cancelled"> {
    await this.call("DELETE", `/v1/subscriptions/${encodeURIComponent(ref)}`);
    return "cancelled";
  }

  async refund(
    payment: { ref: string; raw: unknown },
    amountMinor: number,
    reason: string,
    idempotencyKey: string,
  ): Promise<{ refundRef: string; status: "pending" | "succeeded" }> {
    let paymentIntent = str(obj(payment.raw).payment_intent);
    if (!paymentIntent) {
      // Newer invoices list their payments separately rather than carrying payment_intent.
      const list = await this.call<{ data?: Obj[] }>(
        "GET",
        `/v1/invoice_payments?invoice=${encodeURIComponent(payment.ref)}`,
      );
      paymentIntent = idOf(obj(list.data?.[0]?.payment).payment_intent);
    }
    if (!paymentIntent)
      throw new ApiError(409, "refund_unavailable", "Stripe has no charge for this invoice");
    const stripeReason = reason === "duplicate" || reason === "fraudulent" ? reason : "requested_by_customer";
    const r = await this.call(
      "POST",
      "/v1/refunds",
      {
        payment_intent: paymentIntent,
        amount: amountMinor,
        reason: stripeReason,
        metadata: { reason_code: reason },
      },
      idempotencyKey,
    );
    return { refundRef: String(r.id), status: r.status === "succeeded" ? "succeeded" : "pending" };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
