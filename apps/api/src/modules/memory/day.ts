/**
 * The learner day (Global-readiness review 4): it runs from 04:00 to 04:00 in the learner's own time zone,
 * so a session at 1 a.m. counts for the evening before. "Due today", daily goals and the one-step-a-day
 * rule use it; FSRS due times stay UTC instants.
 */
export const ROLLOVER_HOUR = 4;

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(at: Date, tz: string): { y: number; m: number; d: number; h: number; min: number } {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    y: Number(p.year),
    m: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour),
    min: Number(p.minute),
  };
}

/** An unknown or missing zone falls back to UTC rather than failing a learner's request. */
export function safeZone(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** The hour (0 to 23) on the clock in `tz` at `at`. */
export function localHour(at: Date, tz: string | null | undefined): number {
  return parts(at, safeZone(tz)).h;
}

/** YYYY-MM-DD of the learner day that contains `at`. */
export function learnerDay(at: Date, tz: string | null | undefined): string {
  const p = parts(new Date(at.getTime() - ROLLOVER_HOUR * 3600_000), safeZone(tz));
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** The UTC instant of a local wall-clock time in `tz` (two passes cover DST changes). */
function zonedToUtc(y: number, m: number, d: number, h: number, tz: string): Date {
  let guess = Date.UTC(y, m - 1, d, h);
  for (let i = 0; i < 2; i++) {
    const p = parts(new Date(guess), tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    guess += Date.UTC(y, m - 1, d, h) - shown;
  }
  return new Date(guess);
}

/** When the learner day containing `at` ends: the next 04:00 in their zone. */
export function learnerDayEnd(at: Date, tz: string | null | undefined): Date {
  const zone = safeZone(tz);
  const [y, m, d] = learnerDay(at, zone).split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return zonedToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), ROLLOVER_HOUR, zone);
}

/** When the learner day containing `at` began: that day's 04:00 in their zone, which is 23 or 25 hours
 * before its end on a day the clocks change. */
export function learnerDayStart(at: Date, tz: string | null | undefined): Date {
  const zone = safeZone(tz);
  const [y, m, d] = learnerDay(at, zone).split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, ROLLOVER_HOUR, zone);
}
