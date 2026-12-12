import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import {
  ApiFailure,
  formatDate,
  formatMoney,
  minutes,
  yearlySavingPct,
  type BillingPlan,
  type BillingPlans,
} from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { Show, useApi, useAsync, useMe, useServices } from "../state.js";
import { PageHead, planLabel } from "../ui.js";

type Interval = "month" | "year";

/**
 * Plans and billing. Card payments go to Stripe Checkout and come back to /account; a plan bought in a
 * phone store is managed in that store, so the page says where instead of offering a button.
 */
export function Plans() {
  const { t } = useTranslation();
  const api = useApi();
  const a = useAsync(() => api.billingPlans(), [api]);
  return (
    <>
      <PageHead title={t("billing.title")} sub={t("billing.intro")} />
      <Show a={a}>{(p) => <PlanPicker data={p} />}</Show>
    </>
  );
}

function PlanPicker({ data }: { data: BillingPlans }) {
  const { t } = useTranslation();
  const { me } = useMe();
  const intervals = useMemo(
    () => (["month", "year"] as const).filter((i) => data.plans.some((p) => p.interval === i)),
    [data.plans],
  );
  const [interval, setInterval] = useState<Interval>(intervals.includes("year") ? "year" : "month");
  const monthly = data.plans.find((p) => p.interval === "month");
  const yearly = data.plans.find((p) => p.interval === "year");
  const saving = monthly && yearly ? yearlySavingPct(monthly.price_minor, yearly.price_minor) : 0;
  const shown = data.plans.filter((p) => p.interval === interval);
  const current = data.current;

  return (
    <div className="plans">
      {current && <CurrentPlan current={current} />}
      {!current && (
        <>
          {intervals.length > 1 && (
            <div className="segmented" role="radiogroup" aria-label={t("billing.title")}>
              {intervals.map((i) => (
                <button
                  key={i}
                  type="button"
                  role="radio"
                  aria-checked={interval === i}
                  onClick={() => setInterval(i)}
                >
                  {t(i === "month" ? "billing.monthly" : "billing.yearly")}
                  {i === "year" && saving > 0 && (
                    <span className="save-tag">{t("billing.save", { pct: saving })}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          <div className="tier-grid">
            {me.plan.code === "free" && (
              <article className="tier">
                <header>
                  <h2>{t("billing.free")}</h2>
                  <p className="price">
                    {formatMoney(0, shown[0]?.currency ?? "INR")}
                    <span>{t("billing.perMonth")}</span>
                  </p>
                </header>
                <p className="muted">
                  {t("billing.freeText", { minutes: minutes(me.minutes.allowance_seconds) })}
                </p>
                <p className="plan-current">
                  <Icon name="check" size={16} /> {t("billing.yourPlan")}
                </p>
              </article>
            )}
            {shown.map((p) => (
              <PlanCard key={p.code} plan={p} />
            ))}
          </div>
          <p className="fine center">
            <Icon name="lock" size={14} /> {t("billing.secure")}
          </p>
        </>
      )}
    </div>
  );
}

function PlanCard({ plan }: { plan: BillingPlan }) {
  const { t } = useTranslation();
  const api = useApi();
  const { goTo } = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const perMonth = plan.interval === "year" ? Math.round(plan.price_minor / 12) : plan.price_minor;
  // A yearly plan's minutes and mock tests are for the whole year, to use in any month, so they are shown
  // as a year's worth, not as a monthly allowance the plan doesn't have.
  const yearly = plan.interval === "year";

  const choose = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.checkout(plan.code, crypto.randomUUID());
      (goTo ?? ((u: string) => window.location.assign(u)))(url);
    } catch (e) {
      setBusy(false);
      setError(
        e instanceof ApiFailure && e.code === "billing_not_configured"
          ? t("billing.notConfigured")
          : (e as Error).message,
      );
    }
  };

  return (
    <article className="tier featured">
      <header>
        <h2>{plan.name}</h2>
        <p className="price">
          {formatMoney(plan.price_minor, plan.currency)}
          <span>{t(plan.interval === "year" ? "billing.perYear" : "billing.perMonth")}</span>
        </p>
        {plan.interval === "year" && (
          <p className="muted small">
            {t("billing.billedYearly", { price: formatMoney(perMonth, plan.currency) })}
          </p>
        )}
      </header>
      <ul className="ticks">
        <li>
          <Icon name="check" size={16} />{" "}
          {t(yearly ? "billing.minutesYear" : "billing.minutes", {
            minutes: plan.voice_minutes.toLocaleString("en"),
          })}
        </li>
        {plan.mock_tests > 0 && (
          <li>
            <Icon name="check" size={16} />{" "}
            {t(yearly ? "billing.mocksYear" : "billing.mocks", { count: plan.mock_tests })}
          </li>
        )}
        <li>
          <Icon name="check" size={16} /> {t("billing.feedback")}
        </li>
        <li>
          <Icon name="check" size={16} /> {t("billing.memory")}
        </li>
      </ul>
      {plan.stripe ? (
        <button type="button" className="accent lg block" disabled={busy} onClick={() => void choose()}>
          {busy ? t("billing.opening") : t("billing.choose", { name: plan.name })}
        </button>
      ) : (
        <p className="muted small center">
          {plan.apple_product_id || plan.google_product_id
            ? t("billing.phoneOnly")
            : t("billing.notConfigured")}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function CurrentPlan({ current }: { current: NonNullable<BillingPlans["current"]> }) {
  const { t } = useTranslation();
  const api = useApi();
  const { goTo } = useServices();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const store = current.provider === "apple" || current.provider === "google_play" ? current.provider : null;

  const manage = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.billingPortal();
      (goTo ?? ((u: string) => window.location.assign(u)))(url);
    } catch (e) {
      setBusy(false);
      setError((e as Error).message);
    }
  };

  return (
    <section className="card current-plan">
      <div className="card-head">
        <div>
          <p className="eyebrow">{t("billing.yourPlan")}</p>
          <h2>{planLabel(current.plan_code ?? "plus")}</h2>
        </div>
        <span className="tile">
          <Icon name="sparkle" size={20} />
        </span>
      </div>
      {current.status === "past_due" && (
        <p className="error" role="alert">
          {t("billing.pastDue")}
        </p>
      )}
      {current.cancel_at ? (
        <p className="muted">{t("billing.ends", { date: formatDate(current.cancel_at) })}</p>
      ) : (
        current.period_end && (
          <p className="muted">{t("billing.renews", { date: formatDate(current.period_end) })}</p>
        )
      )}
      {store ? (
        <p>{t("billing.managePhone", { store: t(`billing.stores.${store}`) })}</p>
      ) : (
        current.can_manage_on_web && (
          <>
            <p className="muted small">{t("billing.manageText")}</p>
            <div className="actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => void manage()}>
                {t("billing.manage")}
              </button>
            </div>
          </>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const PLAN_LOOKS = 6;
const PLAN_LOOK_MS = 2500;

/** The note Stripe's return link leaves on /account: ?billing=success or ?billing=cancelled. */
export function BillingReturnNote() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const { me, refresh } = useMe();
  const v = params.get("billing");
  const plan = useRef(me.plan.code);
  plan.current = me.plan.code;
  // Stripe usually tells the server before it sends the learner back, but its message can come a few
  // seconds later: while the plan still reads Free, look again, a few times.
  useEffect(() => {
    if (v !== "success") return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (tries > 0 && plan.current !== "free") return;
      tries++;
      void refresh()
        .catch(() => undefined)
        .then(() => {
          if (tries < PLAN_LOOKS) timer = setTimeout(look, PLAN_LOOK_MS);
        });
    };
    look();
    return () => clearTimeout(timer);
  }, [v, refresh]);
  if (v !== "success" && v !== "cancelled") return null;
  return (
    <p className={v === "success" ? "notice success" : "notice"} role="status">
      <Icon name={v === "success" ? "check" : "x"} size={18} />
      {t(v === "success" ? "billing.success" : "billing.cancelled")}
    </p>
  );
}
