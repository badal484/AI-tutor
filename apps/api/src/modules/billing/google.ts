import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT, type JWTVerifyGetKey } from "jose";
import { ApiError, ConfigError, ProviderError } from "../../lib/errors.js";
import type {
  BillingProvider,
  EventKind,
  Headers,
  NormalizedEvent,
  PaymentSnapshot,
  StorePurchases,
  SubscriptionSnapshot,
  VerifiedWebhook,
} from "./types.js";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const iso = (v: unknown): Date | null => (str(v) ? new Date(String(v)) : null);

const PLAY = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface GoogleConfig {
  packageName: string;
  serviceAccount: ServiceAccount | null;
  /** The audience set on the Pub/Sub push subscription, and the account that signs its tokens. */
  pushAudience: string;
  pushServiceAccount: string;
}

/** Real-time developer notification types (subscriptionNotification.notificationType). */
const NOTIFICATION_KIND: Record<number, EventKind> = {
  1: "renewed", // recovered from account hold
  2: "renewed",
  3: "updated", // renewal turned off; access continues to expiry
  4: "activated",
  5: "payment_failed", // account hold
  6: "payment_failed", // grace period
  7: "renewed", // restarted
  12: "cancelled", // revoked
  13: "expired",
};

/** A Play subscription (purchases.subscriptionsv2) as our snapshot. */
export function playSnapshot(token: string, p: Obj, now: Date): SubscriptionSnapshot {
  const item = obj((p.lineItems as Obj[] | undefined)?.[0]);
  const expiry = iso(item.expiryTime);
  const basePlan = str(obj(item.offerDetails).basePlanId);
  const productId = str(item.productId);
  let status: SubscriptionSnapshot["status"];
  switch (str(p.subscriptionState)) {
    case "SUBSCRIPTION_STATE_ACTIVE":
      status = "active";
      break;
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD":
      status = "grace";
      break;
    case "SUBSCRIPTION_STATE_CANCELED": // renewal off, but paid until expiry
      status = expiry && expiry > now ? "active" : "expired";
      break;
    default: // ON_HOLD (Google requires access to stop), PAUSED, EXPIRED, PENDING
      status = "expired";
  }
  const autoRenew = obj(item.autoRenewingPlan);
  return {
    provider: "google_play",
    ref: token,
    userId: str(obj(p.externalAccountIdentifiers).obfuscatedExternalAccountId)?.toLowerCase() ?? null,
    providerPlanId: productId ? (basePlan ? `${productId}:${basePlan}` : productId) : null,
    status,
    periodStart: iso(p.startTime),
    periodEnd: expiry,
    cancelAt:
      autoRenew.autoRenewEnabled === false || str(p.subscriptionState) === "SUBSCRIPTION_STATE_CANCELED"
        ? expiry
        : null,
    trialEnd: null,
    customerId: null,
    graceUntil: status === "grace" ? expiry : null,
    country: str(p.regionCode),
    replaces: str(p.linkedPurchaseToken),
    environment: p.testPurchase ? "test" : "production",
  };
}

function playPayment(p: Obj): PaymentSnapshot | null {
  const orderId = str(p.latestOrderId);
  const price = obj(obj(obj((p.lineItems as Obj[] | undefined)?.[0]).autoRenewingPlan).recurringPrice);
  const currency = str(price.currencyCode);
  if (!orderId || !currency) return null;
  const minor = Math.round((Number(price.units ?? 0) + Number(price.nanos ?? 0) / 1e9) * 100);
  return {
    ref: orderId,
    amountMinor: minor,
    currency,
    status: "succeeded",
    country: str(p.regionCode),
    raw: { orderId, acknowledgementState: p.acknowledgementState },
  };
}

/**
 * Google Play Billing for the Android app. Real-time developer notifications arrive as Pub/Sub pushes,
 * checked by the OIDC token Pub/Sub attaches; the subscription's state always comes from the Play
 * Developer API (the notification only says which purchase token to look at).
 */
export class GooglePlayBilling implements BillingProvider, StorePurchases {
  readonly id = "google_play" as const;
  private token: { value: string; exp: number } | null = null;
  private readonly jwks: JWTVerifyGetKey;

  constructor(
    private readonly cfg: GoogleConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
    jwks?: JWTVerifyGetKey,
  ) {
    this.jwks = jwks ?? createRemoteJWKSet(new URL(GOOGLE_CERTS));
  }

  get configured(): boolean {
    return Boolean(this.cfg.packageName && this.cfg.serviceAccount && this.cfg.pushAudience);
  }

  private async accessToken(): Promise<string> {
    const sa = this.cfg.serviceAccount;
    if (!sa) throw new ConfigError("GOOGLE_PLAY_SERVICE_ACCOUNT is not set");
    const nowS = Math.floor(this.now().getTime() / 1000);
    if (this.token && this.token.exp - 60 > nowS) return this.token.value;
    const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/androidpublisher" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(sa.client_email)
      .setAudience(tokenUri)
      .setIssuedAt(nowS)
      .setExpirationTime(nowS + 3600)
      .sign(await importPKCS8(sa.private_key, "RS256"));
    const res = await this.fetchFn(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${assertion}`,
    });
    if (!res.ok) throw new ProviderError(`Google token: ${res.status}`, "google_play", res.status >= 500);
    const body = obj(await res.json());
    this.token = { value: String(body.access_token), exp: nowS + Number(body.expires_in ?? 3600) };
    return this.token.value;
  }

  private async play(method: "GET" | "POST", path: string): Promise<Obj | null> {
    const res = await this.fetchFn(`${PLAY}/${encodeURIComponent(this.cfg.packageName)}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    if (res.status === 404 || res.status === 410) return null;
    if (!res.ok) {
      throw new ProviderError(
        `Play Developer API ${method} ${path.split("/tokens/")[0]}: ${res.status}`,
        "google_play",
        res.status >= 500 || res.status === 429,
      );
    }
    const text = await res.text();
    return text ? obj(JSON.parse(text)) : {};
  }

  async verifyWebhook(raw: Buffer, headers: Headers): Promise<VerifiedWebhook> {
    if (!this.cfg.pushAudience) throw new ConfigError("GOOGLE_PUBSUB_AUDIENCE is not set");
    const token = headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!token) throw new ApiError(400, "signature_missing", "Pub/Sub push token is missing");
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: this.cfg.pushAudience,
        currentDate: this.now(),
      });
      if (
        this.cfg.pushServiceAccount &&
        (payload.email !== this.cfg.pushServiceAccount || payload.email_verified !== true)
      ) {
        throw new Error("wrong service account");
      }
    } catch {
      throw new ApiError(400, "signature_invalid", "Pub/Sub push token does not verify");
    }
    const { message, data } = this.decode(raw);
    if (str(data.packageName) !== this.cfg.packageName) {
      throw new ApiError(400, "wrong_app", "This notification is for another app");
    }
    const sn = obj(data.subscriptionNotification);
    return {
      eventId: String(message.messageId ?? message.message_id),
      type: data.testNotification
        ? "test"
        : sn.notificationType !== undefined
          ? `subscription.${String(sn.notificationType)}`
          : "other",
      ref: str(sn.purchaseToken),
    };
  }

  private decode(raw: Buffer): { message: Obj; data: Obj } {
    const message = obj(obj(safeJson(raw.toString("utf8"))).message);
    const data = obj(safeJson(Buffer.from(String(message.data ?? ""), "base64").toString("utf8")));
    if (!str(message.messageId) && !str(message.message_id)) {
      throw new ApiError(400, "invalid_event", "Not a Pub/Sub push");
    }
    return { message, data };
  }

  async normalize(raw: Buffer): Promise<NormalizedEvent[]> {
    const { data } = this.decode(raw);
    const sn = obj(data.subscriptionNotification);
    const token = str(sn.purchaseToken);
    if (!token) return []; // test and one-time product notifications
    const p = await this.play("GET", `/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`);
    if (!p) return [];
    const kind = NOTIFICATION_KIND[Number(sn.notificationType)] ?? "updated";
    const snap = playSnapshot(token, p, this.now());
    await this.acknowledge(token, p);
    const occurredAt = Number.isFinite(Number(data.eventTimeMillis))
      ? new Date(Number(data.eventTimeMillis))
      : this.now();
    return [
      {
        kind,
        occurredAt,
        subscription: snap,
        payment: kind === "activated" || kind === "renewed" ? playPayment(p) : null,
      },
    ];
  }

  /** Play refunds a purchase not acknowledged within three days, so every new one is acknowledged. */
  private async acknowledge(token: string, p: Obj): Promise<void> {
    if (str(p.acknowledgementState) !== "ACKNOWLEDGEMENT_STATE_PENDING") return;
    const productId = str(obj((p.lineItems as Obj[] | undefined)?.[0]).productId);
    if (!productId) return;
    await this.play(
      "POST",
      `/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}:acknowledge`,
    );
  }

  async fetchSubscription(ref: string): Promise<SubscriptionSnapshot | null> {
    const p = await this.play("GET", `/purchases/subscriptionsv2/tokens/${encodeURIComponent(ref)}`);
    return p ? playSnapshot(ref, p, this.now()) : null;
  }

  async linkPurchase(input: Record<string, unknown>): Promise<NormalizedEvent> {
    const token = str(input.purchase_token);
    if (!token) throw new ApiError(422, "invalid_request", "Send purchase_token");
    const p = await this.play("GET", `/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`);
    if (!p) throw new ApiError(404, "purchase_not_found", "Google Play has no such purchase");
    await this.acknowledge(token, p);
    return {
      kind: "activated",
      occurredAt: this.now(),
      subscription: playSnapshot(token, p, this.now()),
      payment: playPayment(p),
    };
  }

  async cancel(ref: string, providerPlanId: string | null): Promise<"cancelled" | "unsupported"> {
    const productId = providerPlanId?.split(":")[0];
    if (!productId) return "unsupported";
    await this.play(
      "POST",
      `/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(ref)}:cancel`,
    );
    return "cancelled";
  }

  async refund(
    payment: { ref: string; amountMinor: number },
    amountMinor: number,
  ): Promise<{ refundRef: string; status: "succeeded" }> {
    if (amountMinor !== payment.amountMinor) {
      throw new ApiError(422, "partial_refund_unsupported", "Google Play refunds a whole order only");
    }
    await this.play("POST", `/orders/${encodeURIComponent(payment.ref)}:refund?revoke=true`);
    return { refundRef: payment.ref, status: "succeeded" };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
