import { generateKeyPairSync, createVerify } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { one } from "../src/db/db.js";
import { newId } from "../src/lib/ids.js";
import { localHour } from "../src/modules/memory/day.js";
import { FcmPushSender, parseServiceAccount } from "../src/modules/notifications/fcm.js";
import {
  isQuiet,
  sendPracticeReminders,
  sendTrialReminders,
} from "../src/modules/notifications/reminders.js";
import { enforceAudioRetention } from "../src/workflows/privacy.js";
import { buildWorkflows } from "../src/workflows/index.js";
import { adultLearner, makeCore, type TestCore } from "./core-helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

// The test clock is 2030-01-07 10:00 UTC: 15:30 in Kolkata, 02:00 in Los Angeles.
const deps = (t: TestCore) => ({
  db: t.core.db,
  notifier: t.notifier,
  now: () => t.clock.now,
  appUrl: "https://app.test",
});

async function learner(t: TestCore, o: { tz?: string; hour?: number | null; device?: boolean } = {}) {
  const l = await adultLearner(t);
  await request(t.app)
    .patch("/v1/me/profile")
    .set(l.auth)
    .send({ timezone: o.tz ?? "Asia/Kolkata", reminder_hour: o.hour === undefined ? 15 : o.hour })
    .expect(200);
  if (o.device ?? true) {
    await request(t.app)
      .post("/v1/me/push-tokens")
      .set(l.auth)
      .send({ token: `tok-${l.id}`, platform: "android" })
      .expect(204);
  }
  return l;
}

describe("phone tokens", () => {
  it("moves a token to whoever registers it and forgets it on sign-out", async () => {
    tc = await makeCore();
    const a = await learner(tc);
    const b = await adultLearner(tc);
    await request(tc.app)
      .post("/v1/me/push-tokens")
      .set(b.auth)
      .send({ token: `tok-${a.id}`, platform: "android" })
      .expect(204);
    const row = await one<{ user_id: string }>(
      tc.core.db,
      "select user_id from push_tokens where token = $1",
      [`tok-${a.id}`],
    );
    expect(row?.user_id).toBe(b.id);
    await request(tc.app)
      .delete("/v1/me/push-tokens")
      .set(b.auth)
      .send({ token: `tok-${a.id}` })
      .expect(204);
    const left = await tc.core.db.query("select 1 from push_tokens where token = $1", [`tok-${a.id}`]);
    expect(left.rows).toHaveLength(0);
    await request(tc.app)
      .delete("/v1/me/push-tokens")
      .send({ token: `tok-${a.id}` })
      .expect(401);
  });
});

describe("quiet hours", () => {
  it("covers a window across midnight and one inside a day", () => {
    expect([20, 21, 23, 0, 7, 8].map((h) => isQuiet(h, 21, 8))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
    ]);
    expect([12, 13, 15].map((h) => isQuiet(h, 13, 15))).toEqual([false, true, false]);
    expect(isQuiet(3, 0, 0)).toBe(false);
    expect(localHour(new Date("2030-01-07T10:00:00Z"), "Asia/Kolkata")).toBe(15);
  });
});

describe("practice reminders", () => {
  it("pushes once at the learner's hour on a day they haven't practised", async () => {
    tc = await makeCore();
    const due = await learner(tc);
    await learner(tc, { hour: 16 }); // not their hour yet
    await learner(tc, { hour: null }); // reminders off
    await learner(tc, { device: false }); // no phone to push to
    const practised = await learner(tc);
    await request(tc.app).post("/v1/sessions").set(practised.auth).send({ mode: "ielts_coach" }).expect(201);

    const first = await sendPracticeReminders(deps(tc));
    expect(first).toMatchObject({ sent: 1, practised: 1 });
    expect(tc.notifier.pushes.map((p) => p.userId)).toEqual([due.id]);
    expect(tc.notifier.pushes[0]!.msg).toMatchObject({
      title: "Time for today's practice",
      body: "A short lesson today keeps your English moving.",
    });
    // A retried run in the same hour sends nothing more.
    expect((await sendPracticeReminders(deps(tc))).sent).toBe(0);
    // The next day at the same hour it goes again.
    tc.clock.advance(86_400_000);
    expect((await sendPracticeReminders(deps(tc))).sent).toBeGreaterThanOrEqual(1);
  });

  it("is scheduled with the trial reminders and audio retention", async () => {
    tc = await makeCore();
    const names = buildWorkflows({ db: tc.core.db } as never).map((w) => w.name);
    expect(names).toEqual(
      expect.arrayContaining(["practice_reminders", "trial_reminders", "audio_retention"]),
    );
  });
});

describe("trial reminders", () => {
  async function trial(t: TestCore, userId: string, endsInH: number) {
    const plan = await one<{ id: string }>(t.core.db, "select id from plans where code = 'plus_month_in'");
    const id = newId();
    await t.core.db.query(
      `insert into subscriptions (id, user_id, plan_id, provider, provider_sub_id, status, trial_end, last_event_at)
       values ($1, $2, $3, 'stripe', $4, 'trialing', $5, now())`,
      [id, userId, plan!.id, `sub_${id}`, new Date(t.clock.now.getTime() + endsInH * 3_600_000)],
    );
    return id;
  }

  it("emails two days ahead, in the learner's daytime, once", async () => {
    tc = await makeCore();
    const soon = await learner(tc);
    const later = await learner(tc);
    const asleep = await learner(tc, { tz: "America/Los_Angeles" });
    await trial(tc, soon.id, 30);
    await trial(tc, later.id, 72);
    await trial(tc, asleep.id, 30);

    expect(await sendTrialReminders(deps(tc))).toMatchObject({ trials: 2, sent: 1 });
    expect(tc.notifier.emails).toHaveLength(1);
    const mail = tc.notifier.emails[0]!;
    expect(mail.to).toBe(`${soon.id}@example.com`);
    expect(mail.subject).toBe("Your free trial ends on Tuesday 8 January");
    expect(mail.text).toContain("renews at ₹499 a month unless you cancel on the Plans page in the app");
    expect(tc.notifier.pushes.map((p) => p.userId)).toEqual([soon.id]);
    expect((await sendTrialReminders(deps(tc))).sent).toBe(0);

    // Morning in Los Angeles: that learner hears now.
    tc.clock.advance(7 * 3_600_000);
    expect((await sendTrialReminders(deps(tc))).sent).toBe(1);
    expect(tc.notifier.emails.at(-1)!.to).toBe(`${asleep.id}@example.com`);
  });
});

describe("audio retention", () => {
  it("deletes recordings past 90 days unless they are graded with consent, and stray temporary ones", async () => {
    tc = await makeCore();
    const l = await adultLearner(tc);
    const storage = tc.c.storage;
    const now = tc.clock.now.getTime();
    const turn = async (key: string, ageDays: number) => {
      const id = newId();
      await storage.put(key, Buffer.from("RIFF"), "audio/wav");
      const at = new Date(now - ageDays * 86_400_000);
      await tc!.core.db.query(
        `insert into turns (id, session_id, session_created_at, user_id, idx, speaker, text, audio_key, start_ms, end_ms, created_at)
         values ($1, $2, $3, $4, 0, 'student', 'hello', $5, 0, 1000, $3)`,
        [id, newId(), at, l.id, key],
      );
      return id;
    };
    const old = await turn("audio/old.wav", 91);
    const fresh = await turn("audio/fresh.wav", 30);
    const graded = await turn("audio/graded.wav", 120);
    const stray = await turn("tmp/stray.wav", 2);
    await tc.core.db.query(
      "insert into eval_items (id, kind, source, user_id, turn_id, payload) values ($1, 'answer', 'audit', $2, $3, '{}')",
      [newId(), l.id, graded],
    );
    await request(tc.app)
      .post("/v1/me/consents")
      .set(l.auth)
      .send({ kind: "model_improvement", granted: true, policy_version: "2026-12" })
      .expect(201);

    expect(await enforceAudioRetention({ db: tc.core.db, storage, now: () => tc!.clock.now })).toEqual({
      expired: 1,
      temporary: 1,
      failed: 0,
    });
    const keys = await tc.core.db.query<{ id: string; audio_key: string | null }>(
      "select id, audio_key from turns where id = any($1::uuid[])",
      [[old, fresh, graded, stray]],
    );
    const byId = new Map(keys.rows.map((r) => [r.id, r.audio_key]));
    expect([byId.get(old), byId.get(stray)]).toEqual([null, null]);
    expect([byId.get(fresh), byId.get(graded)]).toEqual(["audio/fresh.wav", "audio/graded.wav"]);
    await expect(storage.get({ key: "audio/old.wav" })).rejects.toThrow();
    expect((await storage.get({ key: "audio/graded.wav" })).length).toBe(4);

    // Withdrawing model-improvement consent ends the exception.
    await request(tc.app)
      .post("/v1/me/consents")
      .set(l.auth)
      .send({ kind: "model_improvement", granted: false, policy_version: "2026-12" })
      .expect(201);
    expect((await enforceAudioRetention({ db: tc.core.db, storage, now: () => tc!.clock.now })).expired).toBe(
      1,
    );
  });
});

describe("FCM push", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sa = parseServiceAccount(
    Buffer.from(
      JSON.stringify({
        project_id: "tutor-test",
        client_email: "push@tutor-test.iam.gserviceaccount.com",
        private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      }),
    ).toString("base64"),
  );

  it("signs in with the service account, sends to each device and drops tokens FCM says are gone", async () => {
    tc = await makeCore();
    const user = newId();
    await tc.core.db.query("insert into users (id, email) values ($1, $2)", [user, "p@example.com"]);
    for (const token of ["live-1", "gone-1"])
      await tc.core.db.query(
        "insert into push_tokens (token, user_id, platform) values ($1, $2, 'android')",
        [token, user],
      );
    const calls: { url: string; body: string; auth?: string }[] = [];
    const fake = (async (url: string | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      calls.push({ url: String(url), body, auth: (init?.headers as Record<string, string>)?.authorization });
      if (String(url).includes("oauth2")) {
        const jwt = new URLSearchParams(body).get("assertion")!;
        const [h, c, sig] = jwt.split(".");
        const ok = createVerify("RSA-SHA256")
          .update(`${h}.${c}`)
          .verify(publicKey, Buffer.from(sig!, "base64url"));
        if (!ok) return new Response("bad signature", { status: 400 });
        const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
        expect(claims).toMatchObject({
          iss: sa.client_email,
          scope: "https://www.googleapis.com/auth/firebase.messaging",
        });
        return Response.json({ access_token: "at-1", expires_in: 3600 });
      }
      const token = JSON.parse(body).message.token as string;
      return token.startsWith("gone")
        ? new Response(
            JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }),
            {
              status: 404,
            },
          )
        : Response.json({ name: "projects/tutor-test/messages/1" });
    }) as typeof fetch;
    const sender = new FcmPushSender(sa, fake, () => tc!.clock.now.getTime());

    expect(await sender.push(tc.core.db, user, { title: "Hi", body: "There", data: { kind: "x" } })).toBe(1);
    const sends = calls.filter((c) => c.url.includes("fcm.googleapis.com"));
    expect(sends[0]!.url).toBe("https://fcm.googleapis.com/v1/projects/tutor-test/messages:send");
    expect(sends[0]!.auth).toBe("Bearer at-1");
    expect(JSON.parse(sends[0]!.body).message).toMatchObject({
      notification: { title: "Hi", body: "There" },
      data: { kind: "x" },
    });
    const left = await tc.core.db.query("select token from push_tokens where user_id = $1", [user]);
    expect(left.rows).toEqual([{ token: "live-1" }]);

    // The access token is reused until it nears expiry.
    await sender.push(tc.core.db, user, { title: "Again", body: "." });
    expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
  });
});
