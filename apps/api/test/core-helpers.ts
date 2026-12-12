import type { FactCurator } from "../src/modules/memory/facts.js";
import type { BillingOverrides } from "../src/modules/billing/index.js";
import { SignJWT } from "jose";
import request from "supertest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { buildContainer, type Container } from "../src/container.js";
import { buildCore, type Core } from "../src/core.js";
import { PgliteDb } from "../src/db/pglite.js";
import { signServiceToken } from "../src/http/serviceToken.js";
import { newId } from "../src/lib/ids.js";
import { LogNotifier } from "../src/modules/notifications/notifier.js";
import { FakeLiveKit } from "../src/modules/sessions/livekit.js";
import { LocalStorage } from "../src/modules/storage/local.js";
import { InlineQueue } from "../src/platform/jobs.js";
import { fakeDeps, tempDir } from "./helpers.js";
import type { TraceStore } from "../src/platform/langfuse.js";
import type { ProductEvents } from "../src/platform/analytics.js";

export const JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
export const SERVICE_SECRET = "test-service-secret-0123456789abcdef";

export interface TestCore {
  c: Container;
  core: Core;
  app: ReturnType<typeof createApp>;
  livekit: FakeLiveKit;
  notifier: LogNotifier;
  queue: InlineQueue;
  clock: { now: Date; advance(ms: number): void };
  deps: ReturnType<typeof fakeDeps>;
  /** Dispatch the outbox and run what it starts, until both are empty. */
  settle(rounds?: number): Promise<void>;
  cleanup(): Promise<void>;
}

export async function makeCore(
  opts: {
    curator?: FactCurator;
    env?: Record<string, string>;
    billing?: BillingOverrides;
    traces?: TraceStore;
    events?: ProductEvents;
  } = {},
): Promise<TestCore> {
  const t = await tempDir();
  const clock = {
    // Far in the future, so rows that use the wall clock (outbox available_at)
    // are always due by the test clock.
    now: new Date("2030-01-07T10:00:00Z"),
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const now = () => clock.now;
  const env = loadEnv({
    NODE_ENV: "test",
    DATA_DIR: t.dir,
    DATABASE_URL: "pglite://memory",
    SUPABASE_JWT_SECRET: JWT_SECRET,
    INTERNAL_SERVICE_SECRET: SERVICE_SECRET,
    CALIBRATION_DIR: `${t.dir}/calibration`,
    LOG_LEVEL: "silent",
    ...opts.env,
  });
  const c = buildContainer(env, { storage: new LocalStorage(`${t.dir}/files`) });
  const livekit = new FakeLiveKit();
  const notifier = new LogNotifier();
  const deps = fakeDeps({ now });
  let queue!: InlineQueue;
  const core = await buildCore(env, c, {
    db: await PgliteDb.open(),
    livekit,
    notifier,
    now,
    curator: opts.curator,
    billing: opts.billing,
    traces: opts.traces,
    events: opts.events,
    pipeline: async () => {
      const { steps: _s, ...rest } = deps;
      return rest;
    },
    queue: (db, defs) =>
      (queue = new InlineQueue(db, defs, { mode: "deferred", now, sleep: async () => undefined })),
  });
  const app = createApp(c, core);
  return {
    c,
    core,
    app,
    livekit,
    notifier,
    queue,
    clock,
    deps,
    async settle(rounds = 20) {
      for (let i = 0; i < rounds; i++) {
        const dispatched = await core.dispatcher.tick(500);
        const ran = await queue.drain();
        if (dispatched === 0 && ran === 0) return;
      }
    },
    async cleanup() {
      await core.close();
      await t.cleanup();
    },
  };
}

export async function userToken(
  sub: string,
  opts: { email?: string; aal?: string; role?: string; mfaAt?: number } = {},
): Promise<string> {
  return new SignJWT({
    email: opts.email ?? `${sub}@example.com`,
    aal: opts.aal ?? "aal1",
    role: "authenticated",
    ...(opts.mfaAt !== undefined ? { amr: [{ method: "totp", timestamp: opts.mfaAt }] } : {}),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(JWT_SECRET));
}

export const agentToken = (sid: string, epoch: number | null) =>
  signServiceToken(SERVICE_SECRET, { sid, epoch });

/** A signed-in adult learner with terms and audio consent, ready to start sessions. */
export async function adultLearner(tc: TestCore, opts: { audioConsent?: boolean } = {}) {
  const id = newId();
  const token = await userToken(id);
  const auth = { authorization: `Bearer ${token}` };
  await request(tc.app)
    .patch("/v1/me/profile")
    .set(auth)
    .send({ birth_year: 1995, timezone: "Asia/Kolkata", country: "IN" })
    .expect(200);
  await request(tc.app)
    .post("/v1/me/consents")
    .set(auth)
    .send({ kind: "terms", granted: true, policy_version: "2026-12" })
    .expect(201);
  await request(tc.app)
    .post("/v1/me/consents")
    .set(auth)
    .send({ kind: "audio_storage", granted: opts.audioConsent ?? true, policy_version: "2026-12" })
    .expect(201);
  return { id, token, auth };
}
