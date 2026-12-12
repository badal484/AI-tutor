import {
  ApiFailure,
  formatDate,
  formatMoney,
  planLabel,
  yearlySavingPct,
  type BillingPlan,
  type BillingPlans,
} from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import type { RootProps } from "../navigation";
import type { PurchaseStore, StoreProduct, StorePurchase } from "../purchases";
import { Show, useApi, useAsync, useMe, useServices } from "../state";
import {
  Button,
  Card,
  colors,
  ErrorText,
  Eyebrow,
  Icon,
  Muted,
  Notice,
  Options,
  P,
  PageHead,
  Screen,
  serif,
  styles,
} from "../ui";

type Interval = "month" | "year";
interface Data {
  billing: BillingPlans;
  /** Store prices by product id, in the learner's own currency. */
  prices: Record<string, string>;
}

const productFor = (p: BillingPlan, store: PurchaseStore | undefined) =>
  store ? (store.provider === "apple" ? p.apple_product_id : p.google_product_id) : null;

/**
 * Plans on the phone. Apple and Google require their own payment for subscriptions sold in the app, so
 * a plan is bought through the store; the server confirms the purchase with the store before any
 * minutes change, and only then is the store told the purchase was delivered.
 */
export function Plans(_props: RootProps<"Plans">) {
  const { t } = useTranslation();
  const api = useApi();
  const { purchases } = useServices();
  const a = useAsync<Data>(async () => {
    const billing = await api.billingPlans();
    const ids = billing.plans.map((p) => productFor(p, purchases)).filter((x): x is string => !!x);
    let products: StoreProduct[] = [];
    try {
      products = purchases && ids.length ? await purchases.products(ids) : [];
    } catch {
      // The store can be unreachable; the plans still show with the server's prices.
    }
    return { billing, prices: Object.fromEntries(products.map((p) => [p.id, p.price])) };
  }, [api, purchases]);
  // Kept here, not in the picker, so the thank-you note survives the reload after a purchase.
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  return (
    <Screen>
      <PageHead title={t("billing.title")} sub={t("billing.intro")} />
      {error && <ErrorText>{error}</ErrorText>}
      {note && <Notice>{note}</Notice>}
      <Show a={a}>{(d) => <Picker data={d} reload={a.reload} setError={setError} setNote={setNote} />}</Show>
    </Screen>
  );
}

function Picker({
  data,
  reload,
  setError,
  setNote,
}: {
  data: Data;
  reload: () => void;
  setError: (e: string | null) => void;
  setNote: (n: string | null) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { me, refresh } = useMe();
  const { purchases } = useServices();
  const plans = data.billing.plans;
  const intervals = (["year", "month"] as const).filter((i) => plans.some((p) => p.interval === i));
  const [interval, setInterval] = useState<Interval>(intervals[0] ?? "month");
  const [busy, setBusy] = useState<string | null>(null);

  const monthly = plans.find((p) => p.interval === "month");
  const yearly = plans.find((p) => p.interval === "year");
  const saving = monthly && yearly ? yearlySavingPct(monthly.price_minor, yearly.price_minor) : 0;
  const store = purchases ? t(`billing.storeNames.${purchases.provider}`) : "";
  const current = data.billing.current;

  /** Server first, store second: a purchase the server didn't take stays open for "Restore purchases". */
  const deliver = async (p: StorePurchase) => {
    await api.linkPurchase(p.receipt);
    await purchases!.finish(p);
  };
  const run = async (key: string, f: () => Promise<string | null>) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      const done = await f();
      if (done) {
        setNote(done);
        await refresh();
        reload();
      }
    } catch (e) {
      setError(
        e instanceof ApiFailure && e.code === "billing_not_configured"
          ? t("billing.notConfigured")
          : (e as Error).message,
      );
    } finally {
      setBusy(null);
    }
  };
  const buy = (plan: BillingPlan, productId: string) =>
    run(plan.code, async () => {
      const p = await purchases!.buy(productId, me.id);
      if (!p) return null;
      await deliver(p);
      return t("billing.activated");
    });
  const restore = () =>
    run("restore", async () => {
      const owned = await purchases!.owned();
      if (!owned.length) return t("billing.nothingToRestore");
      for (const p of owned) await deliver(p);
      return t("billing.restored");
    });

  if (current) {
    const here = purchases && current.provider === purchases.provider;
    return (
      <View style={styles.gap}>
        <Card>
          <Eyebrow>{t("billing.yourPlan")}</Eyebrow>
          <Text style={[styles.h2, { fontFamily: serif }]}>{planLabel(current.plan_code ?? "plus")}</Text>
          {current.status === "past_due" && <ErrorText>{t("billing.pastDue")}</ErrorText>}
          {current.cancel_at ? (
            <Muted>{t("billing.ends", { date: formatDate(current.cancel_at) })}</Muted>
          ) : (
            current.period_end && (
              <Muted>{t("billing.renews", { date: formatDate(current.period_end) })}</Muted>
            )
          )}
          {here ? (
            <Button
              kind="secondary"
              title={t("billing.manageStore", { store })}
              onPress={() => void purchases.manage()}
            />
          ) : current.provider === "stripe" ? (
            <P>{t("billing.manageOnWeb")}</P>
          ) : (
            <P>
              {t("billing.managePhone", {
                store: t(`billing.stores.${current.provider === "apple" ? "apple" : "google_play"}`),
              })}
            </P>
          )}
        </Card>
      </View>
    );
  }

  const shown = plans.filter((p) => p.interval === interval);
  const sellable = purchases && plans.some((p) => productFor(p, purchases));
  return (
    <View style={styles.gap}>
      {intervals.length > 1 && (
        <Options
          label={t("billing.title")}
          options={intervals}
          value={interval}
          onChange={setInterval}
          render={(i) =>
            i === "year"
              ? `${t("billing.yearly")}${saving > 0 ? ` · ${t("billing.save", { pct: saving })}` : ""}`
              : t("billing.monthly")
          }
        />
      )}
      {shown.map((p) => {
        const productId = productFor(p, purchases);
        const each = (n: number) => (p.interval === "year" ? Math.round(n / 12) : n);
        return (
          <Card key={p.code} style={{ borderColor: colors.text, borderWidth: 1.5 }}>
            <Text style={[styles.h2, { fontFamily: serif }]}>{p.name}</Text>
            <View style={[styles.row, { alignItems: "baseline", gap: 6 }]}>
              <Text style={{ fontFamily: serif, fontSize: 36, fontWeight: "600", color: colors.text }}>
                {(productId && data.prices[productId]) || formatMoney(p.price_minor, p.currency)}
              </Text>
              <Muted>{t(p.interval === "year" ? "billing.perYear" : "billing.perMonth")}</Muted>
            </View>
            {p.interval === "year" && !(productId && data.prices[productId]) && (
              <Muted>
                {t("billing.billedYearly", { price: formatMoney(each(p.price_minor), p.currency) })}
              </Muted>
            )}
            <View style={{ gap: 8 }}>
              {[
                // A yearly plan's allowance is for the whole year, to use in any month.
                t(p.interval === "year" ? "billing.minutesYear" : "billing.minutes", {
                  minutes: p.voice_minutes.toLocaleString("en"),
                }),
                ...(p.mock_tests > 0
                  ? [
                      t(p.interval === "year" ? "billing.mocksYear" : "billing.mocks", {
                        count: p.mock_tests,
                      }),
                    ]
                  : []),
                t("billing.feedback"),
                t("billing.memory"),
              ].map((line) => (
                <View key={line} style={[styles.row, { gap: 8, alignItems: "flex-start" }]}>
                  <Icon name="check" size={16} color={colors.success} strokeWidth={2.4} />
                  <Text style={[styles.p, styles.grow]}>{line}</Text>
                </View>
              ))}
            </View>
            {productId ? (
              <Button
                kind="accent"
                large
                title={t("billing.choose", { name: p.name })}
                disabled={busy !== null}
                onPress={() => void buy(p, productId)}
              />
            ) : (
              <Muted>{t("billing.buyOnWeb")}</Muted>
            )}
          </Card>
        );
      })}
      {sellable && (
        <>
          <Muted>{t("billing.storeTerms", { store })}</Muted>
          <Button
            kind="link"
            title={t("billing.restore")}
            disabled={busy !== null}
            onPress={() => void restore()}
          />
        </>
      )}
    </View>
  );
}
