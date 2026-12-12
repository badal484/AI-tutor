import type { BillingPlan, BillingPlans } from "@ai-tutor/core";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { pickOffer, splitPlayId } from "./play";
import { FakeServer, FakeStore, me, renderApp } from "./testkit";

const plan = (over: Partial<BillingPlan>): BillingPlan => ({
  code: "plus_month_in",
  name: "Plus",
  price_minor: 49_900,
  currency: "INR",
  interval: "month",
  voice_minutes: 300,
  mock_tests: 8,
  features: {},
  stripe: true,
  apple_product_id: "com.aitutor.plus.month",
  google_product_id: "plus_month",
  ...over,
});
const PLANS = [
  plan({}),
  plan({
    code: "plus_year_in",
    name: "Plus, yearly",
    price_minor: 399_900,
    interval: "year",
    voice_minutes: 3600,
    mock_tests: 96,
    apple_product_id: "com.aitutor.plus.year",
    google_product_id: "plus_year",
  }),
];
const home = { me: me(), last_report: null, streak_days: 0, due_reviews: 0, now: "2030-01-07T10:00:00Z" };

function server(billing: () => BillingPlans) {
  let paid = false;
  const s = new FakeServer()
    .on("GET /v1/me", () => ({
      body: paid
        ? me({ plan: { code: "plus_year_in", status: "active", provider: "apple", period_end: null } })
        : me(),
    }))
    .on("GET /v1/home", { body: home })
    .on("GET /v1/billing/plans", () => ({ body: billing() }))
    .on("POST /v1/billing/iap", () => {
      paid = true;
      return { body: { ok: true } };
    });
  return s;
}

async function openPlans(s: FakeServer, store?: FakeStore) {
  const r = await renderApp({ server: s, ...(store ? { purchases: store } : {}) });
  await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
  await fireEvent.press(await screen.findByRole("button", { name: "See plans" }));
  return r;
}

describe("plans on the phone", () => {
  it("buys through the store, has the server confirm it, and only then finishes the purchase", async () => {
    const s = server(() => ({ region: "IN", current: null, plans: PLANS }));
    const store = new FakeStore([
      { id: "com.aitutor.plus.year", price: "₹3,900.00" },
      { id: "com.aitutor.plus.month", price: "₹499.00" },
    ]);
    await openPlans(s, store);
    // The store's own price is shown, yearly first with its saving.
    expect(await screen.findByText("₹3,900.00")).toBeOnTheScreen();
    expect(screen.getByRole("radio", { name: "Yearly · Save 33%" })).toBeChecked();
    expect(screen.getByText(/renews by itself unless you cancel/)).toBeOnTheScreen();

    store.next = "cancel";
    await fireEvent.press(screen.getByRole("button", { name: "Choose Plus, yearly" }));
    await waitFor(() => expect(store.bought).toHaveLength(1));
    expect(s.last("POST", "/v1/billing/iap")).toBeUndefined();

    store.next = "buy";
    await fireEvent.press(screen.getByRole("button", { name: "Choose Plus, yearly" }));
    expect(await screen.findByText("Thank you. Your plan is active.")).toBeOnTheScreen();
    expect(store.bought[1]).toEqual({ productId: "com.aitutor.plus.year", accountId: "u1" });
    expect(s.last("POST", "/v1/billing/iap")?.body).toEqual({
      provider: "apple",
      signed_transaction: "jws.com.aitutor.plus.year.signed-by-apple",
    });
    expect(store.finished).toEqual(["com.aitutor.plus.year"]);
  });

  it("leaves the purchase open when the server can't confirm it, and restores it later", async () => {
    let fail = true;
    const s = server(() => ({ region: "IN", current: null, plans: PLANS })).on("POST /v1/billing/iap", () =>
      fail
        ? { status: 503, body: { error: { code: "billing_not_configured", message: "not on" } } }
        : { body: { ok: true } },
    );
    const store = new FakeStore([{ id: "com.aitutor.plus.month", price: "₹499.00" }]);
    await openPlans(s, store);
    await fireEvent.press(await screen.findByRole("radio", { name: "Monthly" }));
    await fireEvent.press(screen.getByRole("button", { name: "Choose Plus" }));
    expect(
      await screen.findByText("Payments aren't switched on yet. You can keep using the free plan."),
    ).toBeOnTheScreen();
    expect(store.finished).toEqual([]);

    fail = false;
    await fireEvent.press(screen.getByRole("button", { name: "Restore purchases" }));
    expect(await screen.findByText("Your purchases are restored.")).toBeOnTheScreen();
    expect(store.finished).toEqual(["com.aitutor.plus.month"]);
  });

  const subscribed = (provider: string) =>
    server(() => ({
      region: "IN",
      current: {
        plan_code: "plus_month_in",
        provider,
        status: "active",
        period_end: "2030-02-01T00:00:00Z",
        cancel_at: null,
        can_manage_on_web: provider === "stripe",
      },
      plans: PLANS,
    })).on("GET /v1/me", {
      body: me({ plan: { code: "plus_month_in", status: "active", provider, period_end: null } }),
    });
  const openManage = async (s: FakeServer, store: FakeStore) => {
    await renderApp({ server: s, purchases: store });
    await fireEvent.press(await screen.findByLabelText(/^Account, tab/));
    await fireEvent.press(await screen.findByRole("button", { name: "Manage billing" }));
  };

  it("sends a store subscriber to the store's own subscriptions page", async () => {
    const store = new FakeStore();
    await openManage(subscribed("apple"), store);
    await fireEvent.press(await screen.findByRole("button", { name: "Manage in App Store" }));
    expect(store.managed).toBe(1);
  });

  it("tells a card subscriber to manage the plan on the web", async () => {
    await openManage(subscribed("stripe"), new FakeStore());
    expect(await screen.findByText(/You pay by card/)).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Manage in App Store" })).toBeNull();
  });

  it("doesn't offer a purchase when this phone has no store", async () => {
    await openPlans(server(() => ({ region: "IN", current: null, plans: PLANS })));
    expect(await screen.findByText("₹3,999")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: /^Choose/ })).toBeNull();
    expect(screen.getByText("This plan isn't on sale in the app yet.")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Restore purchases" })).toBeNull();
  });
});

describe("Google Play base plans", () => {
  const offers = [
    { id: "intro", basePlanIdAndroid: "monthly", offerTokenAndroid: "tok-intro", displayPrice: "₹99" },
    { id: "monthly", basePlanIdAndroid: "monthly", offerTokenAndroid: "tok-month", displayPrice: "₹499" },
    { id: "yearly", basePlanIdAndroid: "yearly", offerTokenAndroid: "tok-year", displayPrice: "₹3,999" },
  ];
  it("splits the server's product:basePlan id", () => {
    expect(splitPlayId("pro:yearly")).toEqual({ productId: "pro", basePlanId: "yearly" });
    expect(splitPlayId("pro")).toEqual({ productId: "pro", basePlanId: null });
  });
  it("buys the base plan's own offer, not an introductory one", () => {
    expect(pickOffer(offers, "monthly")?.offerTokenAndroid).toBe("tok-month");
    expect(pickOffer(offers, "yearly")?.displayPrice).toBe("₹3,999");
    expect(pickOffer(offers, "weekly")).toBeNull();
    expect(pickOffer(offers, null)?.offerTokenAndroid).toBe("tok-intro");
    expect(pickOffer([{ id: "x", basePlanIdAndroid: "monthly", displayPrice: "₹1" }], "monthly")).toBeNull();
  });
});
