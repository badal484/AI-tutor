import { createHmac, generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";

const here = dirname(fileURLToPath(import.meta.url));
export const APPLE_DIR = join(here, "fixtures/apple");
const pemBody = (file: string) =>
  readFileSync(join(APPLE_DIR, file), "utf8")
    .replace(/-----[A-Z ]+-----/g, "")
    .replace(/\s+/g, "");

export const STRIPE_SECRET = "whsec_test_0123456789";
export const STRIPE_ENV = {
  STRIPE_SECRET_KEY: "sk_test_fixture",
  STRIPE_WEBHOOK_SECRET: `whsec_old_secret,${STRIPE_SECRET}`,
  STRIPE_PRICES: "plus_month_in=price_in_month,plus_year_in=price_in_year,plus_month=price_usd_month",
};

export function stripeSignature(body: string, atS: number, secret = STRIPE_SECRET): string {
  const sig = createHmac("sha256", secret).update(`${atS}.${body}`).digest("hex");
  return `t=${atS},v1=${sig}`;
}

export interface Call {
  method: string;
  url: URL;
  body: URLSearchParams | null;
  headers: Record<string, string>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A Stripe API stand-in that keeps subscriptions in memory and records every call. */
export function fakeStripe() {
  const calls: Call[] = [];
  const subs = new Map<string, Record<string, unknown>>();
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? new URLSearchParams(String(init.body)) : null;
    calls.push({ method, url, body, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url.hostname !== "api.stripe.com") return json({}, 404);
    const p = url.pathname;
    if (method === "POST" && p === "/v1/checkout/sessions")
      return json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    if (method === "POST" && p === "/v1/billing_portal/sessions")
      return json({ url: "https://billing.stripe.com/p/session/test_1" });
    const m = /^\/v1\/subscriptions\/([^/]+)$/.exec(p);
    if (m) {
      const sub = subs.get(m[1]!);
      if (!sub) return json({ error: { message: "No such subscription" } }, 404);
      if (method === "DELETE") {
        sub.status = "canceled";
        sub.cancellation_details = { reason: "cancellation_requested" };
      }
      return json(sub);
    }
    if (method === "GET" && p === "/v1/invoice_payments")
      return json({ data: [{ payment: { type: "payment_intent", payment_intent: "pi_test_1" } }] });
    if (method === "POST" && p === "/v1/refunds")
      return json({ id: `re_test_${calls.length}`, status: "succeeded" });
    return json({ error: { message: "unexpected call" } }, 400);
  }) as typeof fetch;
  return { calls, subs, fetchFn };
}

export function stripeSub(
  id: string,
  userId: string,
  startS: number,
  over: Record<string, unknown> = {},
  price = "price_in_month",
): Record<string, unknown> {
  return {
    id,
    object: "subscription",
    status: "active",
    customer: "cus_test_1",
    metadata: { user_id: userId },
    cancel_at_period_end: false,
    cancel_at: null,
    trial_end: null,
    items: {
      data: [
        { price: { id: price }, current_period_start: startS, current_period_end: startS + 30 * 86_400 },
      ],
    },
    default_payment_method: { id: "pm_1", card: { country: "IN" } },
    ...over,
  };
}

export function stripeEvent(
  id: string,
  type: string,
  object: Record<string, unknown>,
  createdS: number,
): string {
  return JSON.stringify({ id, object: "event", type, created: createdS, data: { object } });
}

// ---- Apple ------------------------------------------------------------------------------------------

export const APPLE_BUNDLE = "com.aitutor";
export const APPLE_ENV = {
  APPLE_BUNDLE_ID: APPLE_BUNDLE,
  APPLE_ROOT_CERTS: join(APPLE_DIR, "root.pem"),
  APPLE_PRODUCTS: "plus_month_in=com.aitutor.plus.month.in,plus_month=com.aitutor.plus.month",
};

/** Sign a payload the way the App Store does: ES256 with the leaf key and the x5c chain in the header. */
export async function appleJws(
  payload: Record<string, unknown>,
  chain = ["leaf.pem", "intermediate.pem", "root.pem"],
) {
  const { importPKCS8 } = await import("jose");
  const key = await importPKCS8(readFileSync(join(APPLE_DIR, "leaf.key"), "utf8"), "ES256");
  const { CompactSign } = await import("jose");
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "ES256", x5c: chain.map(pemBody) })
    .sign(key);
}

export function appleTransaction(userId: string, nowMs: number, over: Record<string, unknown> = {}) {
  return {
    transactionId: "2000000000000001",
    originalTransactionId: "2000000000000000",
    bundleId: APPLE_BUNDLE,
    productId: "com.aitutor.plus.month.in",
    purchaseDate: nowMs,
    expiresDate: nowMs + 30 * 86_400_000,
    type: "Auto-Renewable Subscription",
    appAccountToken: userId,
    storefront: "IND",
    price: 499_000,
    currency: "INR",
    environment: "Sandbox",
    ...over,
  };
}

export async function appleNotification(
  type: string,
  tx: Record<string, unknown>,
  nowMs: number,
  over: Record<string, unknown> = {},
) {
  return appleJws({
    notificationType: type,
    notificationUUID: `uuid-${type}-${String(tx.transactionId)}`,
    signedDate: nowMs,
    data: {
      bundleId: APPLE_BUNDLE,
      environment: "Sandbox",
      status: 1,
      signedTransactionInfo: await appleJws(tx),
      signedRenewalInfo: await appleJws({
        autoRenewStatus: 1,
        originalTransactionId: tx.originalTransactionId,
      }),
    },
    ...over,
  });
}

// ---- Google -----------------------------------------------------------------------------------------

export const PLAY_PACKAGE = "com.aitutor";
export const PUSH_AUDIENCE = "https://api.example.com/webhooks/google_play";
export const PUSH_ACCOUNT = "rtdn@aitutor.iam.gserviceaccount.com";

/** A key that plays Google's OIDC signer, and a service account key for the Play API. */
export function googleKeys() {
  const signer = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    signer,
    serviceAccount: {
      client_email: "play-api@aitutor.iam.gserviceaccount.com",
      private_key: sa.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      token_uri: "https://oauth2.googleapis.com/token",
    },
  };
}

export async function pushToken(signer: KeyObject, over: { aud?: string; email?: string; atS: number }) {
  return new SignJWT({ email: over.email ?? PUSH_ACCOUNT, email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
    .setIssuer("https://accounts.google.com")
    .setAudience(over.aud ?? PUSH_AUDIENCE)
    .setIssuedAt(over.atS)
    .setExpirationTime(over.atS + 3600)
    .sign(signer);
}

export function pushBody(messageId: string, notification: Record<string, unknown>) {
  const data = Buffer.from(
    JSON.stringify({ version: "1.0", packageName: PLAY_PACKAGE, ...notification }),
  ).toString("base64");
  return JSON.stringify({
    message: { data, messageId, publishTime: "2030-01-07T10:00:00Z" },
    subscription: "projects/p/subscriptions/rtdn",
  });
}

export function playSubscription(userId: string, nowMs: number, over: Record<string, unknown> = {}) {
  return {
    kind: "androidpublisher#subscriptionPurchaseV2",
    regionCode: "IN",
    startTime: new Date(nowMs).toISOString(),
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
    latestOrderId: "GPA.1234-5678-9012-34567",
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    externalAccountIdentifiers: { obfuscatedExternalAccountId: userId },
    lineItems: [
      {
        productId: "plus_month_in",
        expiryTime: new Date(nowMs + 30 * 86_400_000).toISOString(),
        offerDetails: { basePlanId: "monthly" },
        autoRenewingPlan: {
          autoRenewEnabled: true,
          recurringPrice: { currencyCode: "INR", units: "499", nanos: 0 },
        },
      },
    ],
    ...over,
  };
}

/** A Play Developer API stand-in: OAuth token, subscriptionsv2.get, acknowledge, cancel and refund. */
export function fakePlay() {
  const calls: Call[] = [];
  const purchases = new Map<string, Record<string, unknown>>();
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: null, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url.hostname === "oauth2.googleapis.com")
      return json({ access_token: "ya29.test", expires_in: 3600 });
    const p = decodeURIComponent(url.pathname);
    const get = /purchases\/subscriptionsv2\/tokens\/(.+)$/.exec(p);
    if (get) {
      const sub = purchases.get(get[1]!);
      return sub ? json(sub) : json({ error: { code: 404 } }, 404);
    }
    const ack = /purchases\/subscriptions\/[^/]+\/tokens\/(.+):acknowledge$/.exec(p);
    if (ack) {
      const sub = purchases.get(ack[1]!);
      if (sub) sub.acknowledgementState = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
      return new Response("", { status: 200 });
    }
    if (/:cancel$/.test(p) || /:refund$/.test(p)) return new Response("", { status: 200 });
    return json({ error: { code: 400 } }, 400);
  }) as typeof fetch;
  return { calls, purchases, fetchFn };
}
