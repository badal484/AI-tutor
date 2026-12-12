/**
 * Billing types shared by the provider adapters and the billing service (LLD payment webhooks).
 * Each adapter's only provider-specific parts are the signature check, the calls to its API and the
 * mapping onto these normalised shapes; everything after that is one code path for every provider.
 */
export type BillingProviderId = "stripe" | "apple" | "google_play";
export const BILLING_PROVIDERS: readonly BillingProviderId[] = ["stripe", "apple", "google_play"];

export type SubStatus = "trialing" | "active" | "past_due" | "grace" | "cancelled" | "expired";
/** Statuses that keep paid minutes (the entitlements view uses the same set). */
export const ENTITLED: readonly SubStatus[] = ["trialing", "active", "past_due", "grace"];

/**
 * What the provider says a subscription looks like now. retries_exhausted means the provider stopped
 * retrying a failed renewal: the learner keeps the plan for the grace period, then drops to Free.
 */
export interface SubscriptionSnapshot {
  provider: BillingProviderId;
  /** Stripe subscription id, Apple original transaction id, or Google Play purchase token. */
  ref: string;
  /** Our user id when the provider carries it (Stripe metadata, Apple appAccountToken, Google account id). */
  userId: string | null;
  /** Stripe price id, Apple product id, or Google "productId:basePlanId". */
  providerPlanId: string | null;
  status: SubStatus | "retries_exhausted";
  periodStart: Date | null;
  periodEnd: Date | null;
  cancelAt: Date | null;
  trialEnd: Date | null;
  customerId: string | null;
  /** The store's own grace end (Apple billing grace, Google grace period), when it reports one. */
  graceUntil?: Date | null;
  /** Country of the card or store account (ISO alpha-2 when known), for the price-region check. */
  country?: string | null;
  /** Google: the purchase token this one replaced on an upgrade or resubscribe. */
  replaces?: string | null;
  environment?: string | null;
}

export interface PaymentSnapshot {
  ref: string;
  amountMinor: number;
  currency: string;
  taxMinor?: number | null;
  feeMinor?: number | null;
  status: "succeeded" | "failed" | "refunded" | "partially_refunded";
  country?: string | null;
  raw: unknown;
}

export interface RefundSnapshot {
  refundRef: string;
  paymentRef: string | null;
  amountMinor: number;
  status: "pending" | "succeeded" | "failed";
}

export type EventKind =
  | "activated"
  | "renewed"
  | "charged"
  | "payment_failed"
  | "retries_exhausted"
  | "updated"
  | "cancelled"
  | "expired"
  | "refunded"
  | "reconcile"
  | "ignored";

export interface NormalizedEvent {
  kind: EventKind;
  occurredAt: Date;
  /** Present when the event says what the subscription looks like; null when it only carries money. */
  subscription: SubscriptionSnapshot | null;
  /** For payment-only events (Stripe invoices): which subscription the payment belongs to. */
  subscriptionRef?: string | null;
  payment?: PaymentSnapshot | null;
  refunds?: RefundSnapshot[];
}

export type Headers = Record<string, string | undefined>;

export interface VerifiedWebhook {
  eventId: string;
  type: string;
  /** The subscription it concerns, when the envelope says (used as the outbox aggregate id). */
  ref: string | null;
}

/** One payment provider. Nothing outside the billing module calls a provider directly. */
export interface BillingProvider {
  readonly id: BillingProviderId;
  /** Whether the keys it needs are set; unconfigured providers refuse webhooks and checkouts. */
  readonly configured: boolean;
  /** Check the signature on the raw body. Throws ApiError(400) when it doesn't verify. */
  verifyWebhook(raw: Buffer, headers: Headers): Promise<VerifiedWebhook>;
  /** Turn a stored, verified webhook into events, asking the provider's API for the truth where needed. */
  normalize(raw: Buffer): Promise<NormalizedEvent[]>;
  /** The subscription as the provider's API reports it now (nightly reconcile); null if it doesn't exist. */
  fetchSubscription(ref: string, providerPlanId: string | null): Promise<SubscriptionSnapshot | null>;
  /** Stop renewal and access now (account deletion). Stores that can't be cancelled from a server say so. */
  cancel(ref: string, providerPlanId: string | null): Promise<"cancelled" | "unsupported">;
  /** Refund a payment through the provider's API. */
  refund(
    payment: { ref: string; amountMinor: number; raw: unknown },
    amountMinor: number,
    reason: string,
    idempotencyKey: string,
  ): Promise<{ refundRef: string | null; status: "pending" | "succeeded" }>;
}

/** Stripe's hosted pages: Checkout to buy, the customer portal to change card or cancel. */
export interface HostedCheckout {
  createCheckout(req: {
    userId: string;
    email: string | null;
    customerId: string | null;
    priceId: string;
    planCode: string;
    successUrl: string;
    cancelUrl: string;
    idempotencyKey: string;
  }): Promise<{ url: string; id: string }>;
  createPortal(customerId: string, returnUrl: string): Promise<{ url: string }>;
}

/** In-app purchases: the phone sends what the store gave it, the server checks it with the store. */
export interface StorePurchases {
  linkPurchase(input: Record<string, unknown>): Promise<NormalizedEvent>;
}
