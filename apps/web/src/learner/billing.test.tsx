// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BillingPlan, BillingPlans } from "@ai-tutor/core";
import { formatMoney, planLabel, yearlySavingPct } from "@ai-tutor/core";
import { FakeServer, me, renderApp } from "./testkit.js";

afterEach(cleanup);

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
  apple_product_id: null,
  google_product_id: null,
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
  }),
];
const server = (plans: BillingPlans) =>
  new FakeServer().on("GET /v1/me", { body: me() }).on("GET /v1/billing/plans", { body: plans });

describe("money and plan names", () => {
  it("shows whole amounts without decimals and keeps cents when there are some", () => {
    expect(formatMoney(49_900, "INR", "en-IN")).toBe("₹499");
    expect(formatMoney(999, "USD", "en-US")).toBe("$9.99");
    expect(formatMoney(399_900, "INR", "en-IN")).toBe("₹3,999");
  });
  it("works out the yearly saving and names plans from their codes", () => {
    expect(yearlySavingPct(49_900, 399_900)).toBe(33);
    expect(yearlySavingPct(999, 20_000)).toBe(0);
    expect(planLabel("plus_month_in")).toBe("Plus");
    expect(planLabel("plus_year")).toBe("Plus yearly");
    expect(planLabel("free")).toBe("Free");
  });
});

describe("plans page", () => {
  it("opens on yearly with its saving, switches to monthly, and sends the learner to checkout", async () => {
    const s = server({ region: "IN", current: null, plans: PLANS }).on("POST /v1/billing/checkout", {
      status: 201,
      body: { url: "https://checkout.stripe.test/c/1" },
    });
    const goTo = vi.fn();
    renderApp("/plans", { server: s, goTo });
    const yearly = await screen.findByRole("radio", { name: /Yearly/ });
    expect(yearly.getAttribute("aria-checked")).toBe("true");
    expect(yearly.textContent).toContain("Save 33%");
    expect(screen.getByText("₹3,999")).toBeTruthy();
    expect(screen.getByText(/333\.25 a month, billed once a year/)).toBeTruthy();
    // The yearly plan's minutes are the whole year's, to use in any month: never shown as a month's.
    expect(screen.getByText(/3,600 speaking minutes a year/)).toBeTruthy();
    expect(screen.queryByText(/speaking minutes a month/)).toBeNull();
    expect(screen.getByText("Your plan")).toBeTruthy();

    await userEvent.click(screen.getByRole("radio", { name: "Monthly" }));
    expect(screen.getByText("₹499")).toBeTruthy();
    expect(screen.getByText(/300 speaking minutes a month/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Choose Plus" }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith("https://checkout.stripe.test/c/1"));
    const call = s.last("POST", "/v1/billing/checkout")!;
    expect(call.body).toEqual({ plan_code: "plus_month_in" });
    expect(call.headers.get("idempotency-key")).toBeTruthy();
  });

  it("says payments aren't on yet when the server has no Stripe keys", async () => {
    const s = server({ region: "IN", current: null, plans: PLANS }).on("POST /v1/billing/checkout", {
      status: 503,
      body: { error: { code: "billing_not_configured", message: "Payments are not switched on yet" } },
    });
    renderApp("/plans", { server: s, goTo: vi.fn() });
    await userEvent.click(await screen.findByRole("button", { name: "Choose Plus, yearly" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Payments aren't switched on yet");
  });

  it("points a plan bought in a phone store to that store, with no card button", async () => {
    const s = server({
      region: "IN",
      current: {
        plan_code: "plus_month_in",
        provider: "apple",
        status: "active",
        period_end: "2030-02-01T00:00:00Z",
        cancel_at: null,
        can_manage_on_web: false,
      },
      plans: PLANS,
    });
    renderApp("/plans", { server: s });
    expect(await screen.findByText(/You pay through the App Store/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage billing" })).toBeNull();
  });

  it("opens Stripe's portal for a card plan and warns when a payment failed", async () => {
    const s = server({
      region: "IN",
      current: {
        plan_code: "plus_year_in",
        provider: "stripe",
        status: "past_due",
        period_end: "2030-02-01T00:00:00Z",
        cancel_at: null,
        can_manage_on_web: true,
      },
      plans: PLANS,
    }).on("POST /v1/billing/portal", { status: 201, body: { url: "https://billing.stripe.test/p/1" } });
    const goTo = vi.fn();
    renderApp("/plans", { server: s, goTo });
    expect(await screen.findByRole("heading", { name: "Plus yearly" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("didn't go through");
    await userEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith("https://billing.stripe.test/p/1"));
  });

  it("thanks the learner on the way back from checkout and reloads their plan", async () => {
    let paid = false;
    const s = new FakeServer().on("GET /v1/me", () => {
      const body = paid
        ? me({ plan: { code: "plus_month_in", status: "active", provider: "stripe", period_end: null } })
        : me();
      paid = true;
      return { body };
    });
    renderApp("/account?billing=success", { server: s });
    expect((await screen.findByRole("status")).textContent).toContain("Your plan is active");
    const side = document.querySelector(".plan-chip") as HTMLElement;
    await waitFor(() => expect(within(side).getByText("Plus plan")).toBeTruthy());
    expect(within(side).getByRole("link", { name: "Manage billing" }).getAttribute("href")).toBe("/plans");
  });

  it("looks again while Stripe's message about the new plan hasn't reached the server", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let calls = 0;
      const s = new FakeServer().on("GET /v1/me", () => {
        calls++;
        // Still Free for the first sign-in load and two more looks.
        const body =
          calls > 3
            ? me({ plan: { code: "plus_month_in", status: "active", provider: "stripe", period_end: null } })
            : me();
        return { body };
      });
      renderApp("/account?billing=success", { server: s });
      await screen.findByRole("status");
      const side = () => document.querySelector(".plan-chip") as HTMLElement;
      for (let i = 0; i < 4 && !within(side()).queryByText("Plus plan"); i++)
        await act(() => vi.advanceTimersByTimeAsync(2500));
      expect(within(side()).getByText("Plus plan")).toBeTruthy();
      const seen = calls;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(calls).toBe(seen); // stops looking once the plan has changed
    } finally {
      vi.useRealTimers();
    }
  });
});
