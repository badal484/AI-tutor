import type { Queryable } from "../../db/db.js";
import { logger } from "../../lib/logger.js";

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Push to the learner's devices (FCM and APNs in the mobile module) and transactional email. */
export interface Notifier {
  push(q: Queryable, userId: string, msg: PushMessage): Promise<number>;
  email(msg: EmailMessage): Promise<void>;
}

/** Keyless stand-in: logs and remembers what would have been sent. */
export class LogNotifier implements Notifier {
  readonly pushes: { userId: string; msg: PushMessage }[] = [];
  readonly emails: EmailMessage[] = [];

  async push(q: Queryable, userId: string, msg: PushMessage): Promise<number> {
    const { rows } = await q.query<{ token: string }>("select token from push_tokens where user_id = $1", [
      userId,
    ]);
    this.pushes.push({ userId, msg });
    logger.info({ userId, devices: rows.length, title: msg.title }, "push (log only)");
    return rows.length;
  }

  async email(msg: EmailMessage): Promise<void> {
    this.emails.push(msg);
    logger.info({ subject: msg.subject }, "email (log only)");
  }
}

/** Resend for transactional email (RESEND_API_KEY, EMAIL_FROM); push stays with the given sender. */
export class ResendNotifier implements Notifier {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly pushSender: Pick<Notifier, "push"> = new LogNotifier(),
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  push(q: Queryable, userId: string, msg: PushMessage): Promise<number> {
    return this.pushSender.push(q, userId, msg);
  }

  async email(msg: EmailMessage): Promise<void> {
    const res = await this.fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to: [msg.to], subject: msg.subject, text: msg.text }),
    });
    if (!res.ok) throw new Error(`resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
