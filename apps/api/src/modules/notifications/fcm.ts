import { createSign } from "node:crypto";
import type { Queryable } from "../../db/db.js";
import { logger } from "../../lib/logger.js";
import type { Notifier, PushMessage } from "./notifier.js";

/** The parts of a Firebase service account key file that sending needs. */
export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const sa = JSON.parse(text) as Partial<ServiceAccount>;
  if (!sa.project_id || !sa.client_email || !sa.private_key) {
    throw new Error("FCM_SERVICE_ACCOUNT_JSON needs project_id, client_email and private_key");
  }
  return sa as ServiceAccount;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/**
 * Push through Firebase Cloud Messaging's HTTP v1 API, to Android, iOS (FCM relays to APNs with the
 * key uploaded in the Firebase console) and the web. A token FCM says is gone is deleted, so a learner
 * who removed the app stops costing a request.
 */
export class FcmPushSender implements Pick<Notifier, "push"> {
  private token: { value: string; until: number } | null = null;

  constructor(
    private readonly sa: ServiceAccount,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly nowMs: () => number = Date.now,
  ) {}

  /** An OAuth access token from a self-signed JWT (RFC 7523), reused until a minute before it expires. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > this.nowMs()) return this.token.value;
    const iat = Math.floor(this.nowMs() / 1000);
    const aud = this.sa.token_uri ?? "https://oauth2.googleapis.com/token";
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(
      JSON.stringify({ iss: this.sa.client_email, scope: SCOPE, aud, iat, exp: iat + 3600 }),
    );
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${claims}`);
    const jwt = `${head}.${claims}.${b64url(signer.sign(this.sa.private_key))}`;
    const res = await this.fetchFn(aud, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
    });
    if (!res.ok) throw new Error(`fcm auth ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    this.token = { value: body.access_token, until: this.nowMs() + ((body.expires_in ?? 3600) - 60) * 1000 };
    return body.access_token;
  }

  async push(q: Queryable, userId: string, msg: PushMessage): Promise<number> {
    const { rows } = await q.query<{ token: string }>("select token from push_tokens where user_id = $1", [
      userId,
    ]);
    if (rows.length === 0) return 0;
    const auth = await this.accessToken();
    let sent = 0;
    for (const { token } of rows) {
      const res = await this.fetchFn(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.sa.project_id)}/messages:send`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: msg.title, body: msg.body },
              ...(msg.data ? { data: msg.data } : {}),
              android: { priority: "high" },
              apns: { payload: { aps: { sound: "default" } } },
            },
          }),
        },
      );
      if (res.ok) {
        sent++;
        continue;
      }
      const text = await res.text();
      // UNREGISTERED (404) and a malformed token (400 INVALID_ARGUMENT) never succeed again.
      if (res.status === 404 || (res.status === 400 && /registration token|INVALID_ARGUMENT/i.test(text))) {
        await q.query("delete from push_tokens where token = $1", [token]);
        logger.info({ userId }, "push token gone; removed");
        continue;
      }
      throw new Error(`fcm send ${res.status}: ${text.slice(0, 200)}`);
    }
    return sent;
  }
}

/** Push from one sender and email from another, so FCM works with or without Resend. */
export class CombinedNotifier implements Notifier {
  constructor(
    private readonly pusher: Pick<Notifier, "push">,
    private readonly mailer: Pick<Notifier, "email">,
  ) {}
  push(q: Queryable, userId: string, msg: PushMessage) {
    return this.pusher.push(q, userId, msg);
  }
  email(msg: Parameters<Notifier["email"]>[0]) {
    return this.mailer.email(msg);
  }
}
