import { readFileSync } from "node:fs";
import type { Env } from "../../config/env.js";
import type { Db } from "../../db/db.js";
import type { Notifier } from "../notifications/notifier.js";
import { AppleBilling, parseRoots } from "./apple.js";
import { parsePlanIds, PlanCatalog } from "./catalog.js";
import { GooglePlayBilling, type ServiceAccount } from "./google.js";
import { BillingService } from "./service.js";
import { StripeBilling } from "./stripe.js";
import type { BillingProvider, BillingProviderId } from "./types.js";

export { BillingService } from "./service.js";

const pem = (v: string | undefined): string => (v ?? "").replace(/\\n/g, "\n");

function readMaybeFile(v: string | undefined): string {
  if (!v) return "";
  const t = v.trim();
  if (t.startsWith("{") || t.startsWith("-----BEGIN")) return t;
  return readFileSync(t, "utf8");
}

function serviceAccount(v: string | undefined): ServiceAccount | null {
  const text = readMaybeFile(v);
  if (!text) return null;
  const sa = JSON.parse(text) as ServiceAccount;
  return { ...sa, private_key: pem(sa.private_key) };
}

export interface BillingOverrides {
  providers?: Partial<Record<BillingProviderId, BillingProvider>>;
  fetch?: typeof fetch;
}

/** Billing from the environment. A provider with no keys is present but unconfigured, and refuses calls. */
export function buildBilling(
  env: Env,
  db: Db,
  notifier: Notifier,
  now: () => Date,
  o: BillingOverrides = {},
): BillingService {
  const f = o.fetch ?? fetch;
  const stripe = new StripeBilling(
    {
      secretKey: env.STRIPE_SECRET_KEY ?? "",
      webhookSecrets: (env.STRIPE_WEBHOOK_SECRET ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    f,
    () => now().getTime() / 1000,
  );
  const apple = new AppleBilling(
    {
      bundleId: env.APPLE_BUNDLE_ID ?? "",
      issuerId: env.APPLE_ISSUER_ID ?? "",
      keyId: env.APPLE_KEY_ID ?? "",
      privateKey: pem(env.APPLE_PRIVATE_KEY),
      environment: env.APPLE_ENVIRONMENT,
      roots: parseRoots(readMaybeFile(env.APPLE_ROOT_CERTS)),
    },
    f,
    now,
  );
  const google = new GooglePlayBilling(
    {
      packageName: env.GOOGLE_PLAY_PACKAGE ?? "",
      serviceAccount: serviceAccount(env.GOOGLE_PLAY_SERVICE_ACCOUNT),
      pushAudience: env.GOOGLE_PUBSUB_AUDIENCE ?? "",
      pushServiceAccount: env.GOOGLE_PUBSUB_SERVICE_ACCOUNT ?? "",
    },
    f,
    now,
  );
  const providers = { stripe, apple, google_play: google, ...o.providers };
  const checkout = providers.stripe instanceof StripeBilling ? providers.stripe : null;
  return new BillingService({
    db,
    catalog: new PlanCatalog(db, {
      stripe: parsePlanIds(env.STRIPE_PRICES),
      apple: parsePlanIds(env.APPLE_PRODUCTS),
      google_play: parsePlanIds(env.GOOGLE_PLAY_PRODUCTS),
    }),
    providers,
    checkout,
    stores: {
      apple: providers.apple instanceof AppleBilling ? providers.apple : undefined,
      google_play: providers.google_play instanceof GooglePlayBilling ? providers.google_play : undefined,
    },
    notifier,
    appUrl: env.APP_URL,
    graceDays: env.BILLING_GRACE_DAYS,
    now,
  });
}
