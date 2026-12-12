import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK } from "jose";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { one } from "../src/db/db.js";
import { appleMinor, parseRoots, verifyAppleJws } from "../src/modules/billing/apple.js";
import { parsePlanIds, regionFor } from "../src/modules/billing/catalog.js";
import { GooglePlayBilling } from "../src/modules/billing/google.js";
import { transition } from "../src/modules/billing/service.js";
import { formEncode, stripeSnapshot, verifyStripeSignature } from "../src/modules/billing/stripe.js";
import { readDbSnapshot } from "../src/platform/metrics.js";
import {
  APPLE_DIR,
  APPLE_ENV,
  appleJws,
  appleNotification,
  appleTransaction,
  fakePlay,
  fakeStripe,
  googleKeys,
  PLAY_PACKAGE,
  playSubscription,
  PUSH_ACCOUNT,
  PUSH_AUDIENCE,
  pushBody,
  pushToken,
  STRIPE_ENV,
  STRIPE_SECRET,
  stripeEvent,
  stripeSignature,
  stripeSub,
} from "./billing-helpers.js";
import { adultLearner, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore | null = null;
afterEach(async () => {
  await tc?.cleanup();
  tc = null;
});

const nowS = () => Math.floor(tc!.clock.now.getTime() / 1000);

async function plan(userId: string) {
  const me = await one<{ plan_code: string; status: string | null }>(
    tc!.core.db,
    "select plan_code, status from entitlements where user_id = $1",
    [userId],
  );
  return me;
}

describe("billing units", () => {
  it("verifies Stripe signatures over the raw body, with rotation and a 5-minute window", () => {
    const body = Buffer.from('{"id":"evt_1"}');
    const t = 1_900_000_000;
    verifyStripeSignature(body, stripeSignature(body.toString(), t), ["whsec_other", STRIPE_SECRET], t + 10);
    expect(() =>
      verifyStripeSignature(
        Buffer.from('{"id":"evt_2"}'),
        stripeSignature(body.toString(), t),
        [STRIPE_SECRET],
        t,
      ),
    ).toThrow(/does not match/);
    expect(() =>
      verifyStripeSignature(body, stripeSignature(body.toString(), t), [STRIPE_SECRET], t + 301),
    ).toThrow(/too old/);
    expect(() => verifyStripeSignature(body, undefined, [STRIPE_SECRET], t)).toThrow(/missing/);
  });

  it("encodes Stripe form bodies with bracket notation", () => {
    expect(
      decodeURIComponent(
        formEncode({
          mode: "subscription",
          line_items: [{ price: "p_1", quantity: 1 }],
          metadata: { a: "b" },
        }),
      ),
    ).toBe("mode=subscription&line_items[0][price]=p_1&line_items[0][quantity]=1&metadata[a]=b");
  });

  it("maps Stripe statuses, including a cancellation for failed payment", () => {
    const base = stripeSub("sub_1", "u", 1_900_000_000);
    expect(stripeSnapshot(base).status).toBe("active");
    expect(stripeSnapshot({ ...base, status: "unpaid" }).status).toBe("retries_exhausted");
    expect(
      stripeSnapshot({ ...base, status: "canceled", cancellation_details: { reason: "payment_failed" } })
        .status,
    ).toBe("retries_exhausted");
    expect(stripeSnapshot({ ...base, status: "canceled", ended_at: 1_900_000_100 }).status).toBe("cancelled");
    expect(
      stripeSnapshot({ ...base, status: "canceled", ended_at: 1_900_000_000 + 30 * 86_400 }).status,
    ).toBe("expired");
    expect(stripeSnapshot({ ...base, status: "incomplete" }).status).toBe("expired");
    expect(stripeSnapshot({ ...base, cancel_at_period_end: true }).cancelAt?.getTime()).toBe(
      (1_900_000_000 + 30 * 86_400) * 1000,
    );
  });

  it("starts grace once when retries run out, and a recovery clears it", () => {
    const at = new Date("2030-01-01T00:00:00Z");
    const g = transition({ status: "past_due", grace_until: null }, { status: "retries_exhausted" }, at, 3);
    expect(g).toEqual({ status: "grace", graceUntil: new Date("2030-01-04T00:00:00Z") });
    const again = transition(
      { status: "grace", grace_until: g.graceUntil },
      { status: "retries_exhausted" },
      new Date("2030-01-02T00:00:00Z"),
      3,
    );
    expect(again.graceUntil).toEqual(g.graceUntil);
    expect(transition({ status: "grace", grace_until: g.graceUntil }, { status: "active" }, at, 3)).toEqual({
      status: "active",
      graceUntil: null,
    });
  });

  it("parses plan id settings, price regions and Apple prices", () => {
    expect(parsePlanIds("a=price_1, b = price_2,bad,=x")).toEqual({ a: "price_1", b: "price_2" });
    expect(regionFor("in")).toBe("IN");
    expect(regionFor("IND")).toBe("IN");
    expect(regionFor("US")).toBe("global");
    expect(regionFor(null)).toBe("global");
    expect(appleMinor(4_990, "USD")).toBe(499);
    expect(appleMinor(499_000, "INR")).toBe(49_900);
    expect(appleMinor(160_000, "JPY")).toBe(160);
  });

  it("checks App Store signatures against the pinned root and Apple's markers", async () => {
    const roots = parseRoots(readFileSync(join(APPLE_DIR, "root.pem"), "utf8"));
    const jws = await appleJws({ hello: "world" });
    await expect(verifyAppleJws(jws, roots, new Date("2030-01-07T00:00:00Z"))).resolves.toEqual({
      hello: "world",
    });
    const other = [new X509Certificate(readFileSync(join(APPLE_DIR, "other-root.pem")))];
    await expect(verifyAppleJws(jws, other, new Date("2030-01-07T00:00:00Z"))).rejects.toThrow(
      /Apple's root/,
    );
    const [h, , s] = jws.split(".");
    const forged = `${h}.${Buffer.from('{"hello":"mallory"}').toString("base64url")}.${s}`;
    await expect(verifyAppleJws(forged, roots, new Date("2030-01-07T00:00:00Z"))).rejects.toThrow(
      /does not verify/,
    );
    // A chain with the leaf twice (no intermediate marker) is refused.
    const noMarker = await appleJws({ a: 1 }, ["leaf.pem", "leaf.pem", "root.pem"]);
    await expect(verifyAppleJws(noMarker, roots, new Date("2030-01-07T00:00:00Z"))).rejects.toThrow();
    await expect(verifyAppleJws(jws, roots, new Date("2090-01-01T00:00:00Z"))).rejects.toThrow(/validity/);
  });
});

describe("Stripe checkout and webhooks", () => {
  async function setup() {
    const stripe = fakeStripe();
    tc = await makeCore({ env: STRIPE_ENV, billing: { fetch: stripe.fetchFn } });
    const learner = await adultLearner(tc);
    return { stripe, learner };
  }

  async function deliver(id: string, type: string, object: Record<string, unknown>, createdS = nowS()) {
    const body = stripeEvent(id, type, object, createdS);
    const res = await request(tc!.app)
      .post("/webhooks/stripe")
      .set("content-type", "application/json")
      .set("stripe-signature", stripeSignature(body, nowS()))
      .send(body);
    await tc!.settle();
    return res;
  }

  it("lists the learner's regional plans and opens Stripe Checkout for one", async () => {
    const { stripe, learner } = await setup();
    const plans = await request(tc!.app).get("/v1/billing/plans").set(learner.auth).expect(200);
    expect(plans.body.region).toBe("IN");
    expect(plans.body.plans.map((p: { code: string }) => p.code).sort()).toEqual([
      "plus_month_in",
      "plus_year_in",
    ]);
    expect(plans.body.plans.find((p: { code: string }) => p.code === "plus_month_in")).toMatchObject({
      price_minor: 49_900,
      currency: "INR",
      stripe: true,
    });

    await request(tc!.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .send({ plan_code: "plus_month" })
      .expect(409);
    await request(tc!.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .send({ plan_code: "nope" })
      .expect(404);
    const out = await request(tc!.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .set("idempotency-key", "k1")
      .send({ plan_code: "plus_month_in" })
      .expect(201);
    expect(out.body.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const call = stripe.calls.find((c) => c.url.pathname === "/v1/checkout/sessions")!;
    expect(call.body!.get("line_items[0][price]")).toBe("price_in_month");
    expect(call.body!.get("client_reference_id")).toBe(learner.id);
    expect(call.body!.get("subscription_data[metadata][user_id]")).toBe(learner.id);
    expect(call.body!.get("customer_email")).toBe(`${learner.id}@example.com`);
    expect(call.headers["idempotency-key"]).toBe(`checkout:${learner.id}:k1`);
    // A replay with the same key answers from the store, without a second Stripe call.
    await request(tc!.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .set("idempotency-key", "k1")
      .send({ plan_code: "plus_month_in" })
      .expect(201);
    expect(stripe.calls.filter((c) => c.url.pathname === "/v1/checkout/sessions")).toHaveLength(1);
  });

  it("refuses checkout and webhooks while Stripe has no keys", async () => {
    tc = await makeCore();
    const learner = await adultLearner(tc);
    await request(tc.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .send({ plan_code: "plus_month_in" })
      .expect(503);
    await request(tc.app)
      .post("/webhooks/stripe")
      .set("content-type", "application/json")
      .send("{}")
      .expect(503);
    await request(tc.app)
      .post("/webhooks/paypal")
      .set("content-type", "application/json")
      .send("{}")
      .expect(404);
  });

  it("activates on checkout, records the payment, and ignores duplicates and bad signatures", async () => {
    const { stripe, learner } = await setup();
    const sub = stripeSub("sub_1", learner.id, nowS());
    stripe.subs.set("sub_1", sub);

    const bad = stripeEvent("evt_bad", "customer.subscription.updated", sub, nowS());
    await request(tc!.app)
      .post("/webhooks/stripe")
      .set("content-type", "application/json")
      .set("stripe-signature", stripeSignature(bad, nowS(), "whsec_wrong"))
      .send(bad)
      .expect(400);
    expect((await one<{ n: number }>(tc!.core.db, "select count(*)::int as n from webhook_events"))!.n).toBe(
      0,
    );

    const session = {
      id: "cs_test_1",
      object: "checkout.session",
      mode: "subscription",
      subscription: "sub_1",
      client_reference_id: learner.id,
    };
    const first = await deliver("evt_1", "checkout.session.completed", session);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, duplicate: false });
    const again = await deliver("evt_1", "checkout.session.completed", session);
    expect(again.body.duplicate).toBe(true);

    expect(await plan(learner.id)).toEqual({ plan_code: "plus_month_in", status: "active" });
    const me = await request(tc!.app).get("/v1/me").set(learner.auth).expect(200);
    expect(me.body.minutes.allowance_seconds).toBe(300 * 60);
    expect(me.body.plan).toMatchObject({ code: "plus_month_in", provider: "stripe" });
    const changed = await one<{ n: number }>(
      tc!.core.db,
      "select count(*)::int as n from outbox where event = 'subscription.changed'",
    );
    expect(changed!.n).toBe(1);

    await deliver("evt_2", "invoice.paid", {
      id: "in_1",
      object: "invoice",
      amount_paid: 49_900,
      currency: "inr",
      parent: { subscription_details: { subscription: "sub_1" } },
    });
    const pay = await one<{ amount_minor: number; currency: string; status: string; user_id: string }>(
      tc!.core.db,
      "select amount_minor, currency, status, user_id from payments where provider_payment_id = 'in_1'",
    );
    expect(pay).toEqual({ amount_minor: 49_900, currency: "INR", status: "succeeded", user_id: learner.id });

    const plans = await request(tc!.app).get("/v1/billing/plans").set(learner.auth).expect(200);
    expect(plans.body.current).toMatchObject({ plan_code: "plus_month_in", can_manage_on_web: true });
    await request(tc!.app)
      .post("/v1/billing/checkout")
      .set(learner.auth)
      .send({ plan_code: "plus_year_in" })
      .expect(409);
    const portal = await request(tc!.app).post("/v1/billing/portal").set(learner.auth).expect(201);
    expect(portal.body.url).toBe("https://billing.stripe.com/p/session/test_1");
    expect(
      stripe.calls.find((c) => c.url.pathname === "/v1/billing_portal/sessions")!.body!.get("customer"),
    ).toBe("cus_test_1");
  });

  it("waits for the checkout event when an invoice arrives first", async () => {
    const { stripe, learner } = await setup();
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS()));
    await deliver("evt_inv", "invoice.paid", {
      id: "in_early",
      object: "invoice",
      amount_paid: 49_900,
      currency: "inr",
      subscription: "sub_1",
    });
    expect(
      await one(tc!.core.db, "select id from payments where provider_payment_id = 'in_early'"),
    ).toBeNull();
    // Waiting isn't failing: the failing-webhooks gauge doesn't count it.
    const waiting = await readDbSnapshot({ db: tc!.core.db, fxToUsd: async () => ({}) });
    expect(waiting.webhooksFailing).toEqual([]);
    await deliver("evt_sub", "customer.subscription.created", stripeSub("sub_1", learner.id, nowS()));
    tc!.clock.advance(60_000);
    await tc!.queue.drain();
    await tc!.settle();
    expect(
      await one(tc!.core.db, "select id from payments where provider_payment_id = 'in_early'"),
    ).not.toBeNull();
  });

  it("keeps minutes through failed payments and grace, then moves to Free", async () => {
    const { stripe, learner } = await setup();
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS()));
    await deliver("evt_1", "customer.subscription.created", stripeSub("sub_1", learner.id, nowS()));

    tc!.clock.advance(30 * 86_400_000);
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS() - 30 * 86_400, { status: "past_due" }));
    await deliver("evt_2", "invoice.payment_failed", {
      id: "in_2",
      object: "invoice",
      amount_due: 49_900,
      currency: "inr",
      attempt_count: 1,
      subscription: "sub_1",
    });
    expect(await plan(learner.id)).toEqual({ plan_code: "plus_month_in", status: "past_due" });
    expect(tc!.notifier.emails.map((e) => e.subject)).toContain("A problem with your payment");

    tc!.clock.advance(7 * 86_400_000);
    await deliver(
      "evt_3",
      "customer.subscription.deleted",
      stripeSub("sub_1", learner.id, nowS() - 37 * 86_400, {
        status: "canceled",
        cancellation_details: { reason: "payment_failed" },
      }),
    );
    const sub = await one<{ status: string; grace_until: Date }>(
      tc!.core.db,
      "select status, grace_until from subscriptions where provider_sub_id = 'sub_1'",
    );
    expect(sub!.status).toBe("grace");
    expect(sub!.grace_until.getTime()).toBe(tc!.clock.now.getTime() + 3 * 86_400_000);
    expect((await plan(learner.id))!.plan_code).toBe("plus_month_in");

    await tc!.core.billing.expireGrace();
    expect((await plan(learner.id))!.plan_code).toBe("plus_month_in");
    tc!.clock.advance(3 * 86_400_000 + 1000);
    expect(await tc!.core.billing.expireGrace()).toEqual({ expired: 1 });
    expect(await plan(learner.id)).toEqual({ plan_code: "free", status: null });
  });

  it("ignores an older event that arrives after a newer one", async () => {
    const { stripe, learner } = await setup();
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS()));
    await deliver(
      "evt_new",
      "customer.subscription.updated",
      stripeSub("sub_1", learner.id, nowS(), { cancel_at_period_end: true }),
      nowS(),
    );
    await deliver(
      "evt_old",
      "customer.subscription.updated",
      stripeSub("sub_1", learner.id, nowS(), { status: "past_due" }),
      nowS() - 600,
    );
    const sub = await one<{ status: string; cancel_at: Date | null }>(
      tc!.core.db,
      "select status, cancel_at from subscriptions where provider_sub_id = 'sub_1'",
    );
    expect(sub!.status).toBe("active");
    expect(sub!.cancel_at).not.toBeNull();
  });

  it("parks events for plans it doesn't sell and for unknown users, without retrying forever", async () => {
    const { learner } = await setup();
    await deliver(
      "evt_x",
      "customer.subscription.created",
      stripeSub("sub_x", learner.id, nowS(), {}, "price_unknown"),
    );
    await deliver(
      "evt_y",
      "customer.subscription.created",
      stripeSub("sub_y", "0193a000-0000-7000-8000-00000000dead", nowS()),
    );
    const rows = await tc!.core.db.query<{
      provider_event_id: string;
      error: string | null;
      processed_at: Date | null;
    }>("select provider_event_id, error, processed_at from webhook_events order by provider_event_id");
    expect(rows.rows.map((r) => [r.provider_event_id, Boolean(r.error), r.processed_at])).toEqual([
      ["evt_x", true, null],
      ["evt_y", true, null],
    ]);
    expect(rows.rows[0]!.error).toMatch(/no plan sells stripe price_unknown/);
  });

  it("reconciles a subscription that changed without a webhook", async () => {
    const { stripe, learner } = await setup();
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS()));
    await deliver("evt_1", "customer.subscription.created", stripeSub("sub_1", learner.id, nowS()));
    stripe.subs.set(
      "sub_1",
      stripeSub("sub_1", learner.id, nowS(), { status: "canceled", ended_at: nowS() + 60 }),
    );
    const out = await tc!.core.billing.reconcile();
    expect(out.stripe).toEqual({ checked: 1, fixed: 1 });
    expect(await plan(learner.id)).toEqual({ plan_code: "free", status: null });
    // An expired subscription is no longer checked.
    expect((await tc!.core.billing.reconcile()).stripe).toEqual({ checked: 0, fixed: 0 });
  });

  it("cancels the Stripe subscription when the account is deleted", async () => {
    const { stripe, learner } = await setup();
    stripe.subs.set("sub_1", stripeSub("sub_1", learner.id, nowS()));
    await deliver("evt_1", "customer.subscription.created", stripeSub("sub_1", learner.id, nowS()));
    await tc!.core.billing.cancelAllForUser(learner.id);
    expect(
      stripe.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/v1/subscriptions/sub_1"),
    ).toBe(true);
    expect((await plan(learner.id))!.plan_code).toBe("free");
  });
});

describe("Apple In-App Purchase", () => {
  async function setup(env: Record<string, string> = {}, fetchFn?: typeof fetch) {
    tc = await makeCore({ env: { ...APPLE_ENV, ...env }, billing: fetchFn ? { fetch: fetchFn } : {} });
    return adultLearner(tc);
  }

  it("applies a signed notification and records the payment", async () => {
    const learner = await setup();
    const now = tc!.clock.now.getTime();
    const tx = appleTransaction(learner.id, now);
    const body = JSON.stringify({ signedPayload: await appleNotification("SUBSCRIBED", tx, now) });
    await request(tc!.app)
      .post("/webhooks/apple")
      .set("content-type", "application/json")
      .send(body)
      .expect(200);
    await tc!.settle();
    expect(await plan(learner.id)).toEqual({ plan_code: "plus_month_in", status: "active" });
    const pay = await one<{ amount_minor: number; currency: string }>(
      tc!.core.db,
      "select amount_minor, currency from payments where provider = 'apple'",
    );
    expect(pay).toEqual({ amount_minor: 49_900, currency: "INR" });
    const sub = await one<{ country: string }>(
      tc!.core.db,
      "select country from subscriptions where provider = 'apple'",
    );
    expect(sub!.country).toBe("IN");
  });

  it("refuses notifications not signed by the pinned root or for another app", async () => {
    await setup({ APPLE_ROOT_CERTS: join(APPLE_DIR, "other-root.pem") });
    const now = tc!.clock.now.getTime();
    const body = JSON.stringify({
      signedPayload: await appleNotification("SUBSCRIBED", appleTransaction("u", now), now),
    });
    await request(tc!.app)
      .post("/webhooks/apple")
      .set("content-type", "application/json")
      .send(body)
      .expect(400);
    await tc!.cleanup();
    const learner = await setup({ APPLE_BUNDLE_ID: "com.someone.else" });
    const other = JSON.stringify({
      signedPayload: await appleNotification("SUBSCRIBED", appleTransaction(learner.id, now), now),
    });
    const res = await request(tc!.app)
      .post("/webhooks/apple")
      .set("content-type", "application/json")
      .send(other);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("wrong_app");
  });

  it("links a purchase the phone reports, once, to the account that made it", async () => {
    const learner = await setup();
    const now = tc!.clock.now.getTime();
    const signed = await appleJws(appleTransaction(learner.id, now));
    const out = await request(tc!.app)
      .post("/v1/billing/iap")
      .set(learner.auth)
      .send({ provider: "apple", signed_transaction: signed })
      .expect(200);
    expect(out.body.current).toMatchObject({
      plan_code: "plus_month_in",
      provider: "apple",
      can_manage_on_web: false,
    });
    const other = await adultLearner(tc!);
    const res = await request(tc!.app)
      .post("/v1/billing/iap")
      .set(other.auth)
      .send({ provider: "apple", signed_transaction: signed });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("purchase_belongs_to_another_account");
  });

  it("takes the subscription's state from the App Store Server API when its keys are set", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
      type: "pkcs8",
      format: "pem",
    });
    const seen: string[] = [];
    let learnerId = "";
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      seen.push(
        `${url.hostname}${url.pathname} ${String((init?.headers as Record<string, string>)?.authorization).slice(0, 7)}`,
      );
      const now = tc!.clock.now.getTime();
      const tx = await appleJws(appleTransaction(learnerId, now));
      return new Response(
        JSON.stringify({
          data: [
            {
              lastTransactions: [
                { originalTransactionId: "2000000000000000", status: 3, signedTransactionInfo: tx },
              ],
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const learner = await setup(
      {
        APPLE_ISSUER_ID: "issuer",
        APPLE_KEY_ID: "KEY123",
        APPLE_PRIVATE_KEY: key.toString(),
        APPLE_ENVIRONMENT: "sandbox",
      },
      fetchFn,
    );
    learnerId = learner.id;
    const now = tc!.clock.now.getTime();
    const body = JSON.stringify({
      signedPayload: await appleNotification("DID_FAIL_TO_RENEW", appleTransaction(learner.id, now), now),
    });
    await request(tc!.app)
      .post("/webhooks/apple")
      .set("content-type", "application/json")
      .send(body)
      .expect(200);
    await tc!.settle();
    expect(await plan(learner.id)).toEqual({ plan_code: "plus_month_in", status: "past_due" });
    expect(seen[0]).toBe(
      "api.storekit-sandbox.itunes.apple.com/inApps/v1/subscriptions/2000000000000000 Bearer ",
    );
  });
});

describe("Google Play Billing", () => {
  async function setup() {
    const keys = googleKeys();
    const play = fakePlay();
    const jwk = { ...(await exportJWK(keys.signer.publicKey)), kid: "test-kid", alg: "RS256" };
    // The provider is built before the core, so its clock reads the test clock once the core exists.
    const provider = new GooglePlayBilling(
      {
        packageName: PLAY_PACKAGE,
        serviceAccount: keys.serviceAccount,
        pushAudience: PUSH_AUDIENCE,
        pushServiceAccount: PUSH_ACCOUNT,
      },
      play.fetchFn,
      () => tc?.clock.now ?? new Date("2030-01-07T10:00:00Z"),
      createLocalJWKSet({ keys: [jwk] }),
    );
    tc = await makeCore({
      env: { GOOGLE_PLAY_PRODUCTS: "plus_month_in=plus_month_in:monthly" },
      billing: { providers: { google_play: provider } },
    });
    return { keys, play, learner: await adultLearner(tc) };
  }

  it("applies a real-time notification from the Play API's answer and acknowledges the purchase", async () => {
    const { keys, play, learner } = await setup();
    const now = tc!.clock.now.getTime();
    play.purchases.set("token-1", playSubscription(learner.id, now));
    const body = pushBody("msg-1", {
      eventTimeMillis: String(now),
      subscriptionNotification: {
        version: "1.0",
        notificationType: 4,
        purchaseToken: "token-1",
        subscriptionId: "plus_month_in",
      },
    });
    const token = await pushToken(keys.signer.privateKey, { atS: Math.floor(now / 1000) });
    await request(tc!.app)
      .post("/webhooks/google_play")
      .set("authorization", `Bearer ${token}`)
      .set("content-type", "application/json")
      .send(body)
      .expect(200);
    await tc!.settle();
    expect(await plan(learner.id)).toEqual({ plan_code: "plus_month_in", status: "active" });
    expect(play.purchases.get("token-1")!.acknowledgementState).toBe("ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED");
    const pay = await one<{ amount_minor: number; provider_payment_id: string }>(
      tc!.core.db,
      "select amount_minor, provider_payment_id from payments where provider = 'google_play'",
    );
    expect(pay).toEqual({ amount_minor: 49_900, provider_payment_id: "GPA.1234-5678-9012-34567" });

    // Account hold: Google requires access to stop, so the learner is on Free until it recovers.
    play.purchases.set(
      "token-1",
      playSubscription(learner.id, now, { subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" }),
    );
    const hold = pushBody("msg-2", {
      eventTimeMillis: String(now + 1000),
      subscriptionNotification: {
        notificationType: 5,
        purchaseToken: "token-1",
        subscriptionId: "plus_month_in",
      },
    });
    await request(tc!.app)
      .post("/webhooks/google_play")
      .set("authorization", `Bearer ${token}`)
      .set("content-type", "application/json")
      .send(hold)
      .expect(200);
    await tc!.settle();
    expect((await plan(learner.id))!.plan_code).toBe("free");
  });

  it("refuses pushes without Pub/Sub's token or for the wrong audience", async () => {
    const { keys } = await setup();
    const now = tc!.clock.now.getTime();
    const body = pushBody("msg-9", { testNotification: { version: "1.0" } });
    await request(tc!.app)
      .post("/webhooks/google_play")
      .set("content-type", "application/json")
      .send(body)
      .expect(400);
    const wrong = await pushToken(keys.signer.privateKey, {
      atS: Math.floor(now / 1000),
      aud: "https://evil.example",
    });
    await request(tc!.app)
      .post("/webhooks/google_play")
      .set("authorization", `Bearer ${wrong}`)
      .set("content-type", "application/json")
      .send(body)
      .expect(400);
    const good = await pushToken(keys.signer.privateKey, { atS: Math.floor(now / 1000) });
    await request(tc!.app)
      .post("/webhooks/google_play")
      .set("authorization", `Bearer ${good}`)
      .set("content-type", "application/json")
      .send(body)
      .expect(200);
    await tc!.settle();
    const ev = await one<{ processed_at: Date | null; event_type: string }>(
      tc!.core.db,
      "select processed_at, event_type from webhook_events",
    );
    expect(ev!.event_type).toBe("test");
    expect(ev!.processed_at).not.toBeNull();
  });

  it("links a purchase token the phone reports and refuses one bought for another account", async () => {
    const { play, learner } = await setup();
    const now = tc!.clock.now.getTime();
    play.purchases.set("purchase-token-0002", playSubscription(learner.id, now));
    await request(tc!.app)
      .post("/v1/billing/iap")
      .set(learner.auth)
      .send({ provider: "google_play", purchase_token: "purchase-token-0002", product_id: "plus_month_in" })
      .expect(200);
    expect((await plan(learner.id))!.plan_code).toBe("plus_month_in");
    const other = await adultLearner(tc!);
    const res = await request(tc!.app)
      .post("/v1/billing/iap")
      .set(other.auth)
      .send({ provider: "google_play", purchase_token: "purchase-token-0002" });
    expect(res.status).toBe(409);
  });
});
