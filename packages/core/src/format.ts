export const minutes = (seconds: number) => Math.max(0, Math.floor(seconds / 60));
export const formatBand = (b: number | null | undefined) =>
  b === null || b === undefined ? "–" : b.toFixed(1);
export const formatDate = (iso: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
/** An hour of the day in the reader's clock style: 6 PM, or 18 in a 24-hour locale. */
export const formatHour = (hour: number, locale?: string) =>
  new Intl.DateTimeFormat(locale, { hour: "numeric" }).format(new Date(2000, 0, 1, hour));
export const formatDateTime = (iso: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/** A price from minor units (paise, cents), with decimals only when the amount has them: ₹499, $9.99. */
export const formatMoney = (minor: number, currency: string, locale?: string) => {
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const amount = minor / 10 ** digits;
  const whole = Number.isInteger(amount);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  }).format(amount);
};

/** How much a yearly price saves against twelve monthly ones, in whole percent (0 when it doesn't). */
export const yearlySavingPct = (monthlyMinor: number, yearlyMinor: number) =>
  monthlyMinor > 0 ? Math.max(0, Math.round((1 - yearlyMinor / (monthlyMinor * 12)) * 100)) : 0;

/** A plan's name from its code: free → Free, plus_month_in → Plus, plus_year → Plus yearly. */
export const planLabel = (code: string) => {
  const base = code.replace(/_(in|us|eu|gb)$/i, "");
  const m = /^(.+?)_(month|year)$/.exec(base);
  const words = (m?.[1] ?? base).replace(/_/g, " ");
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return m?.[2] === "year" ? `${name} yearly` : name;
};
