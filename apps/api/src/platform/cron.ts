/**
 * A small 5-field cron matcher (minute hour day-of-month month day-of-week, UTC) for the inline runner,
 * which has no Hatchet scheduler. Supports *, n, a-b, lists and steps (* /n, a-b/n).
 */
function fieldMatches(field: string, value: number, min: number, max: number): boolean {
  return field.split(",").some((part) => {
    const [range, stepS] = part.split("/") as [string, string | undefined];
    const step = stepS ? Number(stepS) : 1;
    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = min;
      hi = max;
    } else if (range.includes("-")) {
      const [a, b] = range.split("-").map(Number) as [number, number];
      lo = a;
      hi = b;
    } else {
      lo = Number(range);
      hi = stepS ? max : lo;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(step) || step <= 0) {
      throw new Error(`bad cron field: ${field}`);
    }
    return value >= lo && value <= hi && (value - lo) % step === 0;
  });
}

export function cronMatches(expr: string, d: Date): boolean {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`cron needs 5 fields: ${expr}`);
  const [mi, h, dom, mo, dow] = f as [string, string, string, string, string];
  return (
    fieldMatches(mi, d.getUTCMinutes(), 0, 59) &&
    fieldMatches(h, d.getUTCHours(), 0, 23) &&
    fieldMatches(dom, d.getUTCDate(), 1, 31) &&
    fieldMatches(mo, d.getUTCMonth() + 1, 1, 12) &&
    fieldMatches(dow, d.getUTCDay(), 0, 6)
  );
}

/**
 * Fires each workflow's crons from inside the process (JOB_RUNNER=inline). Checks once a minute;
 * Hatchet does this itself in production.
 */
export function startCrons(
  defs: { name: string; crons?: string[] }[],
  enqueue: (workflow: string) => Promise<void>,
  now: () => Date = () => new Date(),
): () => void {
  let last = "";
  const tick = (): void => {
    const t = now();
    const minute = t.toISOString().slice(0, 16);
    if (minute === last) return;
    last = minute;
    for (const d of defs) {
      if (d.crons?.some((c) => cronMatches(c, t))) void enqueue(d.name).catch(() => undefined);
    }
  };
  const timer = setInterval(tick, 15_000);
  timer.unref();
  return () => clearInterval(timer);
}
