import { X509Certificate } from "node:crypto";
import { compactVerify, decodeProtectedHeader, importPKCS8, SignJWT } from "jose";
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
const ms = (v: unknown): Date | null => (typeof v === "number" && Number.isFinite(v) ? new Date(v) : null);

// Marker extensions Apple puts on the certificates that sign App Store data (DER-encoded OIDs):
// 1.2.840.113635.100.6.11.1 on the leaf and 1.2.840.113635.100.6.2.1 on the intermediate.
const LEAF_OID = Buffer.from("060a2a864886f76364060b01", "hex");
const INTERMEDIATE_OID = Buffer.from("060a2a864886f76364060201", "hex");

/** Currencies without minor units: Apple's price is in milliunits, so these divide by 1000, not 10. */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "HUF", "TWD", "UGX"]);
export const appleMinor = (milli: number, currency: string): number =>
  Math.round(ZERO_DECIMAL.has(currency.toUpperCase()) ? milli / 1000 : milli / 10);

/** Storefront codes are ISO alpha-3; the price-region check only needs India. */
const storefrontCountry = (s: string | null): string | null => (s === "IND" ? "IN" : s);

/**
 * Verify a JWS that App Store Server Notifications V2 and the App Store Server API sign: the x5c chain
 * must end in one of the pinned Apple roots, each certificate signed by the next, all of them valid now,
 * with Apple's marker extensions; then the payload's signature with the leaf key (ES256).
 */
export async function verifyAppleJws(jws: string, roots: X509Certificate[], now = new Date()): Promise<Obj> {
  if (!roots.length) throw new ConfigError("APPLE_ROOT_CERTS is not set");
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(jws);
  } catch {
    throw new ApiError(400, "signature_invalid", "Not a signed App Store payload");
  }
  const chain = (header.x5c ?? []).map((b64) => {
    try {
      return new X509Certificate(Buffer.from(b64, "base64"));
    } catch {
      throw new ApiError(400, "signature_invalid", "App Store certificate chain is malformed");
    }
  });
  if (header.alg !== "ES256" || chain.length < 3) {
    throw new ApiError(400, "signature_invalid", "App Store payload is not signed by a certificate chain");
  }
  const [leaf, intermediate, root] = chain as [X509Certificate, X509Certificate, X509Certificate];
  if (!roots.some((r) => r.raw.equals(root.raw))) {
    throw new ApiError(400, "signature_invalid", "App Store payload is not signed by Apple's root");
  }
  for (const c of chain) {
    if (now < new Date(c.validFrom) || now > new Date(c.validTo)) {
      throw new ApiError(400, "signature_invalid", "An App Store certificate is outside its validity");
    }
  }
  if (!leaf.verify(intermediate.publicKey) || !intermediate.verify(root.publicKey)) {
    throw new ApiError(400, "signature_invalid", "App Store certificate chain does not verify");
  }
  if (!leaf.raw.includes(LEAF_OID) || !intermediate.raw.includes(INTERMEDIATE_OID)) {
    throw new ApiError(400, "signature_invalid", "App Store certificates lack Apple's markers");
  }
  try {
    const { payload } = await compactVerify(jws, leaf.publicKey);
    return obj(JSON.parse(new TextDecoder().decode(payload)));
  } catch {
    throw new ApiError(400, "signature_invalid", "App Store payload signature does not verify");
  }
}

/** Load pinned roots from PEM text (one or more certificates). */
export function parseRoots(pem: string): X509Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((b) => new X509Certificate(b));
}

export interface AppleConfig {
  bundleId: string;
  issuerId: string;
  keyId: string;
  privateKey: string; // the .p8 key from App Store Connect, PEM
  environment: "production" | "sandbox";
  roots: X509Certificate[];
}

/** App Store Server API status values for a subscription. */
const API_STATUS: Record<number, SubscriptionSnapshot["status"]> = {
  1: "active",
  2: "expired",
  3: "past_due", // billing retry
  4: "grace", // Apple's billing grace period
  5: "cancelled", // revoked (refunded or Family Sharing removed)
};

function kindFor(type: string, subtype: string | null): EventKind {
  switch (type) {
    case "SUBSCRIBED":
      return "activated";
    case "DID_RENEW":
      return "renewed";
    case "DID_FAIL_TO_RENEW":
      return "payment_failed";
    case "GRACE_PERIOD_EXPIRED":
      return "retries_exhausted";
    case "EXPIRED":
      return subtype === "BILLING_RETRY" ? "retries_exhausted" : "expired";
    case "REFUND":
      return "refunded";
    case "REVOKE":
      return "cancelled";
    default:
      return "updated";
  }
}

/**
 * Apple In-App Purchase for the iOS app. Notifications are checked against Apple's certificate chain;
 * the subscription's state then comes from the App Store Server API (entitlement truth), falling back to
 * the signed notification itself only when the API keys are not set.
 */
export class AppleBilling implements BillingProvider, StorePurchases {
  readonly id = "apple" as const;
  private token: { value: string; exp: number } | null = null;

  constructor(
    private readonly cfg: AppleConfig,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get configured(): boolean {
    return Boolean(this.cfg.bundleId && this.cfg.roots.length);
  }

  private get apiConfigured(): boolean {
    return Boolean(this.cfg.issuerId && this.cfg.keyId && this.cfg.privateKey);
  }

  private base(): string {
    return this.cfg.environment === "sandbox"
      ? "https://api.storekit-sandbox.itunes.apple.com"
      : "https://api.storekit.itunes.apple.com";
  }

  private async bearer(): Promise<string> {
    const nowS = Math.floor(this.now().getTime() / 1000);
    if (this.token && this.token.exp - 60 > nowS) return this.token.value;
    const key = await importPKCS8(this.cfg.privateKey, "ES256");
    const value = await new SignJWT({ bid: this.cfg.bundleId })
      .setProtectedHeader({ alg: "ES256", kid: this.cfg.keyId, typ: "JWT" })
      .setIssuer(this.cfg.issuerId)
      .setIssuedAt(nowS)
      .setExpirationTime(nowS + 1200)
      .setAudience("appstoreconnect-v1")
      .sign(key);
    this.token = { value, exp: nowS + 1200 };
    return value;
  }

  private verify(jws: string): Promise<Obj> {
    return verifyAppleJws(jws, this.cfg.roots, this.now());
  }

  private checkBundle(bundleId: unknown): void {
    if (bundleId !== this.cfg.bundleId) {
      throw new ApiError(400, "wrong_app", "This App Store payload is for another app");
    }
  }

  async verifyWebhook(raw: Buffer, _headers: Headers): Promise<VerifiedWebhook> {
    if (!this.configured) throw new ConfigError("APPLE_BUNDLE_ID and APPLE_ROOT_CERTS are not set");
    const body = obj(safeJson(raw));
    const signed = str(body.signedPayload);
    if (!signed) throw new ApiError(400, "invalid_event", "signedPayload is missing");
    const n = await this.verify(signed);
    const data = obj(n.data);
    this.checkBundle(data.bundleId);
    const tx = str(data.signedTransactionInfo) ? await this.verify(String(data.signedTransactionInfo)) : {};
    const subtype = str(n.subtype);
    return {
      eventId: String(n.notificationUUID),
      type: subtype ? `${String(n.notificationType)}.${subtype}` : String(n.notificationType),
      ref: str(tx.originalTransactionId),
    };
  }

  /** The latest transaction and renewal info as a snapshot (+ the payment the transaction records). */
  private async snapshotFrom(
    txJws: string,
    renewalJws: string | null,
    apiStatus: number | null,
  ): Promise<{ snap: SubscriptionSnapshot; tx: Obj }> {
    const tx = await this.verify(txJws);
    this.checkBundle(tx.bundleId);
    const renewal = renewalJws ? await this.verify(renewalJws) : {};
    const expires = ms(tx.expiresDate);
    let status: SubscriptionSnapshot["status"];
    if (apiStatus !== null) status = API_STATUS[apiStatus] ?? "expired";
    else if (ms(tx.revocationDate)) status = "cancelled";
    else status = expires && expires > this.now() ? "active" : "expired";
    return {
      tx,
      snap: {
        provider: "apple",
        ref: String(tx.originalTransactionId),
        userId: str(tx.appAccountToken)?.toLowerCase() ?? null,
        providerPlanId: str(tx.productId),
        status,
        periodStart: ms(tx.purchaseDate),
        periodEnd: expires,
        cancelAt: renewal.autoRenewStatus === 0 ? expires : null,
        trialEnd: tx.offerType === 1 ? expires : null,
        customerId: null,
        graceUntil: ms(renewal.gracePeriodExpiresDate),
        country: storefrontCountry(str(tx.storefront)),
        environment: str(tx.environment),
      },
    };
  }

  private payment(tx: Obj): PaymentSnapshot | null {
    if (typeof tx.price !== "number" || !str(tx.currency)) return null;
    const currency = String(tx.currency).toUpperCase();
    return {
      ref: String(tx.transactionId),
      amountMinor: appleMinor(tx.price, currency),
      currency,
      status: ms(tx.revocationDate) ? "refunded" : "succeeded",
      country: storefrontCountry(str(tx.storefront)),
      raw: { transactionId: tx.transactionId, originalTransactionId: tx.originalTransactionId },
    };
  }

  /** The App Store Server API's view of one subscription: status plus its latest signed transaction. */
  private async apiStatus(
    originalTransactionId: string,
  ): Promise<{ status: number; tx: string; renewal: string | null } | null> {
    const res = await this.fetchFn(
      `${this.base()}/inApps/v1/subscriptions/${encodeURIComponent(originalTransactionId)}`,
      { headers: { authorization: `Bearer ${await this.bearer()}` } },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new ProviderError(
        `App Store Server API: ${res.status}`,
        "apple",
        res.status >= 500 || res.status === 429,
      );
    }
    const body = obj(await res.json());
    for (const group of (body.data as Obj[] | undefined) ?? []) {
      for (const last of (group.lastTransactions as Obj[] | undefined) ?? []) {
        if (String(last.originalTransactionId) === originalTransactionId && str(last.signedTransactionInfo)) {
          return {
            status: Number(last.status),
            tx: String(last.signedTransactionInfo),
            renewal: str(last.signedRenewalInfo),
          };
        }
      }
    }
    return null;
  }

  async normalize(raw: Buffer): Promise<NormalizedEvent[]> {
    const n = await this.verify(String(obj(safeJson(raw)).signedPayload));
    const data = obj(n.data);
    if (!str(data.signedTransactionInfo)) return []; // e.g. TEST notifications
    const type = String(n.notificationType);
    const kind = kindFor(type, str(n.subtype));
    const notified = await this.snapshotFrom(
      String(data.signedTransactionInfo),
      str(data.signedRenewalInfo),
      null,
    );
    let { snap } = notified;
    if (this.apiConfigured) {
      const truth = await this.apiStatus(snap.ref);
      if (truth) snap = (await this.snapshotFrom(truth.tx, truth.renewal, truth.status)).snap;
      snap.userId ??= notified.snap.userId;
    } else if (typeof data.status === "number") {
      snap.status = API_STATUS[data.status] ?? snap.status;
    }
    if (kind === "retries_exhausted" && snap.status === "expired") snap.status = "retries_exhausted";
    const payment =
      kind === "activated" || kind === "renewed" || kind === "refunded" ? this.payment(notified.tx) : null;
    return [{ kind, occurredAt: ms(n.signedDate) ?? this.now(), subscription: snap, payment }];
  }

  async fetchSubscription(ref: string): Promise<SubscriptionSnapshot | null> {
    if (!this.apiConfigured)
      throw new ConfigError("APPLE_ISSUER_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY are not set");
    const truth = await this.apiStatus(ref);
    return truth ? (await this.snapshotFrom(truth.tx, truth.renewal, truth.status)).snap : null;
  }

  /** The phone sends StoreKit 2's signed transaction (or its id) after a purchase or restore. */
  async linkPurchase(input: Record<string, unknown>): Promise<NormalizedEvent> {
    if (!this.configured) throw new ConfigError("APPLE_BUNDLE_ID and APPLE_ROOT_CERTS are not set");
    const signed = str(input.signed_transaction);
    let fromPhone: { snap: SubscriptionSnapshot; tx: Obj } | null = signed
      ? await this.snapshotFrom(signed, null, null)
      : null;
    const original = fromPhone
      ? fromPhone.snap.ref
      : (str(input.original_transaction_id) ?? str(input.transaction_id));
    if (!original) throw new ApiError(422, "invalid_request", "Send signed_transaction or transaction_id");
    let snap = fromPhone?.snap ?? null;
    if (this.apiConfigured) {
      const truth = await this.apiStatus(original);
      if (truth) {
        const t = await this.snapshotFrom(truth.tx, truth.renewal, truth.status);
        snap = { ...t.snap, userId: t.snap.userId ?? fromPhone?.snap.userId ?? null };
        fromPhone ??= t;
      }
    }
    if (!snap || !fromPhone)
      throw new ApiError(404, "purchase_not_found", "The App Store has no such purchase");
    return {
      kind: "activated",
      occurredAt: this.now(),
      subscription: snap,
      payment: this.payment(fromPhone.tx),
    };
  }

  async cancel(): Promise<"unsupported"> {
    return "unsupported"; // only the learner can cancel an App Store subscription, in their Apple settings
  }

  async refund(): Promise<never> {
    throw new ApiError(
      409,
      "refund_by_apple",
      "Apple handles App Store refunds: the learner asks at reportaproblem.apple.com",
    );
  }
}

function safeJson(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    return {};
  }
}
