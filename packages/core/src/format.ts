export const minutes = (seconds: number) => Math.max(0, Math.floor(seconds / 60));
export const formatBand = (b: number | null | undefined) =>
  b === null || b === undefined ? "–" : b.toFixed(1);
export const formatDate = (iso: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
export const formatDateTime = (iso: string, locale?: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
