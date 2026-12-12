import type { Db } from "../../db/db.js";
import { newId } from "../../lib/ids.js";
import { logger } from "../../lib/logger.js";
import { learnerDay, learnerDayEnd, learnerDayStart, localHour, safeZone } from "../memory/day.js";
import type { Notifier } from "./notifier.js";

/**
 * Practice and trial reminders (LLD notifications; Global-readiness 4). Both run hourly and send only in
 * the learner's own daytime: never inside their quiet hours (21:00 to 08:00 by default). A reminder is
 * claimed in notification_log before it is sent, so a retried run never sends it twice.
 */

export interface ReminderDeps {
  db: Db;
  notifier: Notifier;
  now: () => Date;
  appUrl: string;
}

/** True when `hour` falls inside quiet hours that run from `start` to `end`, across midnight or not. */
export function isQuiet(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

/** notification_log is unique on (kind, target_id): the first claim wins and later ones send nothing. */
async function claim(db: Db, kind: string, targetId: string, userId: string, channel: string) {
  const { rowCount } = await db.query(
    `insert into notification_log (id, kind, target_id, user_id, channel) values ($1, $2, $3, $4, $5)
     on conflict (kind, target_id) do nothing`,
    [newId(), kind, targetId, userId, channel],
  );
  return rowCount > 0;
}

async function unclaim(db: Db, kind: string, targetId: string) {
  await db.query("delete from notification_log where kind = $1 and target_id = $2", [kind, targetId]);
}

/**
 * At the hour a learner chose (users.reminder_hour, their local time), one push a learner day, only on
 * a day they haven't practised yet. The text names the mistakes due for review when there are some.
 */
export async function sendPracticeReminders(d: ReminderDeps) {
  const now = d.now();
  const { rows } = await d.db.query<{
    id: string;
    timezone: string | null;
    reminder_hour: number;
    quiet_start: number;
    quiet_end: number;
  }>(
    `select u.id, u.timezone, u.reminder_hour, u.quiet_start, u.quiet_end from users u
      where u.reminder_hour is not null and u.deleted_at is null
        and exists (select 1 from push_tokens p where p.user_id = u.id)`,
  );
  let sent = 0;
  let skipped = 0;
  for (const u of rows) {
    const zone = safeZone(u.timezone);
    const hour = localHour(now, zone);
    if (hour !== u.reminder_hour || isQuiet(hour, u.quiet_start, u.quiet_end)) continue;
    const day = learnerDay(now, zone);
    const dayEnd = learnerDayEnd(now, zone);
    const dayStart = learnerDayStart(now, zone);
    const practised = await d.db.query(
      "select 1 from sessions where user_id = $1 and created_at >= $2 and status <> 'failed' limit 1",
      [u.id, dayStart],
    );
    if (practised.rowCount > 0) {
      skipped++;
      continue;
    }
    if (!(await claim(d.db, "practice_reminder", `${u.id}:${day}`, u.id, "push"))) continue;
    const due = await d.db.query<{ n: number }>(
      `select count(*)::int as n from review_cards c join mistakes m on m.id = c.mistake_id
        where c.user_id = $1 and m.status <> 'fixed' and c.due < $2`,
      [u.id, dayEnd],
    );
    const n = due.rows[0]?.n ?? 0;
    try {
      await d.notifier.push(d.db, u.id, {
        title: "Time for today's practice",
        body:
          n > 0
            ? `${n} ${n === 1 ? "mistake is" : "mistakes are"} ready to review. A short lesson keeps ${n === 1 ? "it" : "them"} fixed.`
            : "A short lesson today keeps your English moving.",
        data: { kind: "practice_reminder", url: `${d.appUrl}/` },
      });
      sent++;
    } catch (err) {
      // Free the claim, so the next hour's run tries again while it is still daytime.
      await unclaim(d.db, "practice_reminder", `${u.id}:${day}`);
      logger.warn({ err: (err as Error).message, userId: u.id }, "practice reminder not sent");
    }
  }
  return { candidates: rows.length, sent, practised: skipped };
}

/** ₹499 or $9.99: decimals only when the price has them, as the apps show it. */
function money(minor: number, currency: string) {
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const amount = minor / 10 ** digits;
  const whole = Number.isInteger(amount);
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  }).format(amount);
}

const STORE: Record<string, string> = {
  stripe: "on the Plans page in the app",
  apple: "in your Apple ID subscriptions on your iPhone",
  google_play: "in Google Play subscriptions on your phone",
};

/**
 * Two days before a free trial ends, one email (and a push where the learner has a device) saying when
 * it ends, what the plan then costs and where to cancel. Sent in the first daytime hour of that window.
 */
export async function sendTrialReminders(d: ReminderDeps) {
  const now = d.now();
  const { rows } = await d.db.query<{
    id: string;
    user_id: string;
    provider: string;
    trial_end: Date;
    email: string | null;
    timezone: string | null;
    quiet_start: number;
    quiet_end: number;
    plan_name: string;
    price_minor: number;
    currency: string;
    interval: string;
  }>(
    `select s.id, s.user_id, s.provider, s.trial_end, u.email, u.timezone, u.quiet_start, u.quiet_end,
            p.name as plan_name, p.price_minor, p.currency, p.interval
       from subscriptions s join users u on u.id = s.user_id join plans p on p.id = s.plan_id
      where s.status = 'trialing' and s.cancel_at is null and u.deleted_at is null
        and s.trial_end > $1 and s.trial_end <= $2`,
    [now, new Date(now.getTime() + 2 * 86_400_000)],
  );
  let sent = 0;
  for (const s of rows) {
    const zone = safeZone(s.timezone);
    if (isQuiet(localHour(now, zone), s.quiet_start, s.quiet_end)) continue;
    if (!(await claim(d.db, "trial_ending", s.id, s.user_id, "email"))) continue;
    const when = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(new Date(s.trial_end));
    const price = money(s.price_minor, s.currency);
    const per = s.interval === "year" ? "a year" : s.interval === "month" ? "a month" : "";
    const where = STORE[s.provider] ?? "on the Plans page in the app";
    const line = `Your free trial of ${s.plan_name} ends on ${when}. After that it renews at ${price}${per ? ` ${per}` : ""} unless you cancel ${where} before then.`;
    try {
      if (s.email) {
        await d.notifier.email({
          to: s.email,
          subject: `Your free trial ends on ${when}`,
          text: `${line}\n\nIf you're enjoying your lessons, there's nothing to do.\n\n${d.appUrl}/plans`,
        });
      }
      await d.notifier.push(d.db, s.user_id, {
        title: "Your free trial ends soon",
        body: line,
        data: { kind: "trial_ending", url: `${d.appUrl}/plans` },
      });
      sent++;
    } catch (err) {
      await unclaim(d.db, "trial_ending", s.id);
      logger.warn({ err: (err as Error).message, subscription: s.id }, "trial reminder not sent");
    }
  }
  return { trials: rows.length, sent };
}
