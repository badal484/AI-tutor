import type { ReactNode } from "react";
import { formatDateTime, formatMoney } from "@ai-tutor/core";

export { Show, useAsync } from "../learner/state.js";

export const money = (minor: number, currency: string) => formatMoney(minor, currency.toUpperCase());
export const when = (iso: string | null | undefined) => (iso ? formatDateTime(iso) : "—");
export const usd = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n < 1 ? 4 : 2,
  }).format(n);
/** A random key so a retried click doesn't grant or refund twice. */
export const newKey = () => crypto.randomUUID();

export function Head({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children}
    </header>
  );
}

export function Status({ value }: { value: string }) {
  const tone = /^(active|succeeded|live|upheld|done|passed)$/.test(value)
    ? "good"
    : /^(past_due|pending|requested|open|canary|shadow|proposed|gating|in_grace|draft)$/.test(value)
      ? "warn"
      : /^(failed|rejected|gate_error|rolled_back|confirmed|canceled|cancelled|expired|refunded)$/.test(value)
        ? "bad"
        : "";
  return <span className={`status ${tone}`}>{value.replace(/_/g, " ")}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty muted">{children}</p>;
}

export function Alert({ error }: { error: string | null }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

export const errText = (e: unknown) => (e as Error).message;
