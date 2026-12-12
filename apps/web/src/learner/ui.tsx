import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CRITERIA, type Criterion, type Mode } from "@ai-tutor/core";
import { formatBand } from "./state.js";
import type { IconName } from "./icons.js";

/** The icon that stands for each kind of lesson. */
export const MODE_ICON: Record<Mode, IconName> = {
  ielts_coach: "book",
  ielts_mock: "stopwatch",
  interview: "briefcase",
  everyday: "chat",
  placement: "compass",
};

/** A page title with an optional line under it and actions on the right. */
export function PageHead({
  title,
  sub,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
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

/** A horizontal bar showing `value` of `max`. */
export function Bar({ value, max, light }: { value: number; max: number; light?: boolean }) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div className={light ? "bar light" : "bar"} aria-hidden="true">
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** One bar per IELTS criterion, each on the 9-band scale and in its own colour. */
export function CriteriaBars({ bands }: { bands: Partial<Record<Criterion, number | null | undefined>> }) {
  const { t } = useTranslation();
  const present = CRITERIA.filter((c) => typeof bands[c] === "number");
  if (present.length === 0) return null;
  return (
    <div className="crit-bars">
      {present.map((c) => (
        <div key={c} className={`crit ${c}`}>
          <span>{t(`report.criteria.${c}`)}</span>
          <b>{formatBand(bands[c]!)}</b>
          <Bar value={bands[c]!} max={9} />
        </div>
      ))}
    </div>
  );
}

/** A first letter in a coloured circle. */
export function Avatar({ name, large }: { name: string | null | undefined; large?: boolean }) {
  const letter = (name?.trim()[0] ?? "?").toUpperCase();
  return (
    <span className={large ? "avatar lg" : "avatar"} aria-hidden="true">
      {letter}
    </span>
  );
}

/** "free" -> "Free", "pro_monthly" -> "Pro monthly". */
export const planLabel = (code: string) => {
  const s = code.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
