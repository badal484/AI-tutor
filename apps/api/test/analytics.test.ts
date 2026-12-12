import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { shortHash } from "../src/lib/hash.js";
import {
  PostHogEvents,
  productEventFor,
  type ProductEvent,
  type ProductEvents,
} from "../src/platform/analytics.js";
import { emit, type OutboxRow } from "../src/platform/outbox.js";
import { adultLearner, agentToken, makeCore, type TestCore } from "./core-helpers.js";
import { toneWav } from "./helpers.js";

let tc: TestCore | undefined;
afterEach(async () => {
  await tc?.cleanup();
  tc = undefined;
});

const UID = "018f3c2e-8d1a-7c55-9e3f-2a7b9c1d4e6f";
const SID = "018f3c2e-8d1a-7c55-9e3f-000000000001";
const row = (event: string, payload: Record<string, unknown>): OutboxRow =>
  ({ id: "row-1", event, aggregate_id: null, payload, available_at: new Date(), attempts: 0 }) as OutboxRow;

class Recorder implements ProductEvents {
  events: ProductEvent[] = [];
  deleted: string[] = [];
  capture(e: ProductEvent) {
    this.events.push(e);
  }
  async flush() {}
  async deleteUser(id: string) {
    this.deleted.push(id);
  }
  names() {
    return this.events.map((e) => e.event);
  }
}

describe("which outbox rows become product events", () => {
  it("maps lesson, report, feedback, billing and consent rows to named events", () => {
    const at = (event: string, payload: Record<string, unknown>) =>
      productEventFor(row(event, { user_id: UID, ...payload }));
    expect(at("session.started", { session_id: SID, mode: "ielts_coach", device: "web" })).toEqual({
      uuid: "row-1",
      userId: UID,
      event: "lesson_started",
      props: { session_id: SID, mode: "ielts_coach", release_variant: null, device: "web" },
    });
    expect(at("session.ended", { session_id: SID, reason: "user_left" })!.event).toBe("lesson_abandoned");
    expect(
      at("session.ended", { session_id: SID, reason: "completed", scoreable_turns: 4 })!.props,
    ).toMatchObject({ reason: "completed", scoreable_answers: 4 });
    expect(at("session.ended", { session_id: SID, resweep: true })).toBeNull();
    expect(at("report.partial", { session_id: SID, version: 1 })!.event).toBe("report_partial");
    expect(at("assessment.disputed", { session_id: SID })!.event).toBe("score_disputed");
    expect(at("correction.feedback", { helpful: false, reason: "regional_variety" })!.props).toEqual({
      helpful: false,
      reason: "regional_variety",
    });
    expect(at("subscription.changed", { provider: "stripe", from: null, to: "active" })!.event).toBe(
      "subscription_changed",
    );
    expect(at("consent.changed", { kind: "audio_storage", pass: 1 })!.event).toBe("consent_withdrawn");
    expect(at("consent.changed", { kind: "audio_storage", pass: 2 })).toBeNull();
    expect(at("turn.completed", { session_id: SID })).toBeNull();
    expect(productEventFor(row("session.started", { session_id: SID }))).toBeNull();
  });

  it("never carries what the learner said", () => {
    const ev = productEventFor(
      row("session.ended", { user_id: UID, session_id: SID, reason: "completed", text: "my words" }),
    );
    expect(JSON.stringify(ev)).not.toContain("my words");
  });
});

describe("PostHog", () => {
  const sent: { url: string; init: RequestInit }[] = [];
  const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 });
  const fake = (respond: (url: string) => Response | Promise<Response>) =>
    (async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), init: init ?? {} });
      return respond(String(url));
    }) as typeof fetch;
  const ev = (n: number): ProductEvent => ({
    uuid: `u${n}`,
    userId: UID,
    event: "lesson_started",
    props: { mode: "ielts_coach" },
    at: new Date("2030-01-07T10:00:00Z"),
  });
  afterEach(() => void sent.splice(0));

  it("batches events under the learner's hash with GeoIP off", async () => {
    const ph = new PostHogEvents(
      { apiKey: "phc_test", host: "https://eu.i.posthog.com/" },
      fake(() => ok()),
    );
    ph.capture(ev(1));
    ph.capture(ev(2));
    expect(sent).toHaveLength(0);
    await ph.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://eu.i.posthog.com/batch/");
    const body = JSON.parse(String(sent[0]!.init.body));
    expect(body.api_key).toBe("phc_test");
    expect(body.batch).toHaveLength(2);
    expect(body.batch[0]).toMatchObject({
      uuid: "u1",
      event: "lesson_started",
      distinct_id: shortHash(UID),
      timestamp: "2030-01-07T10:00:00.000Z",
      properties: { mode: "ielts_coach", $geoip_disable: true },
    });
    expect(String(sent[0]!.init.body)).not.toContain(UID);
  });

  it("sends at once when 100 events are waiting", async () => {
    const ph = new PostHogEvents(
      { apiKey: "k", host: "https://us.i.posthog.com" },
      fake(() => ok()),
    );
    for (let i = 0; i < 100; i++) ph.capture(ev(i));
    await ph.flush();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0]!.init.body)).batch).toHaveLength(100);
  });

  it("drops a batch it cannot send, without throwing", async () => {
    const ph = new PostHogEvents(
      { apiKey: "k", host: "https://us.i.posthog.com" },
      fake(() => Promise.reject(new Error("offline"))),
    );
    ph.capture(ev(1));
    await expect(ph.flush()).resolves.toBeUndefined();
    ph.capture(ev(2));
    await ph.flush();
    expect(sent).toHaveLength(2);
  });

  it("deletes the learner's person and events with the personal key", async () => {
    const ph = new PostHogEvents(
      { apiKey: "k", host: "https://eu.i.posthog.com", personalApiKey: "phx_p", projectId: "42" },
      fake((url) => (url.includes("distinct_id") ? ok({ results: [{ id: "p-9" }] }) : ok())),
    );
    await ph.deleteUser(UID);
    expect(sent.map((s) => [s.init.method ?? "GET", s.url])).toEqual([
      ["GET", `https://eu.posthog.com/api/projects/42/persons/?distinct_id=${shortHash(UID)}`],
      ["DELETE", "https://eu.posthog.com/api/projects/42/persons/p-9/?delete_events=true"],
    ]);
    expect((sent[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer phx_p");
  });

  it("drops the learner's waiting events before deleting the person, and any that come later", async () => {
    const ph = new PostHogEvents(
      { apiKey: "k", host: "https://eu.i.posthog.com", personalApiKey: "phx_p", projectId: "42" },
      fake((url) => (url.includes("distinct_id") ? ok({ results: [] }) : ok())),
    );
    ph.capture(ev(1));
    await ph.deleteUser(UID);
    ph.capture(ev(2));
    await ph.flush();
    expect(sent.map((s) => s.url)).toEqual([
      `https://eu.posthog.com/api/projects/42/persons/?distinct_id=${shortHash(UID)}`,
    ]);
  });

  it("leaves the person when no personal key is set, and fails loudly when PostHog refuses", async () => {
    const quiet = new PostHogEvents(
      { apiKey: "k", host: "https://us.i.posthog.com" },
      fake(() => ok()),
    );
    await quiet.deleteUser(UID);
    expect(sent).toHaveLength(0);
    const refused = new PostHogEvents(
      { apiKey: "k", host: "https://us.i.posthog.com", personalApiKey: "p", projectId: "1" },
      fake(() => new Response("no", { status: 401 })),
    );
    await expect(refused.deleteUser(UID)).rejects.toThrow("401");
  });
});

describe("events from a real lesson", () => {
  it("records the lesson's start, end, report and correction feedback, and deletes them with the account", async () => {
    const rec = new Recorder();
    tc = await makeCore({ events: rec });
    const learner = await adultLearner(tc);
    const created = await request(tc.app)
      .post("/v1/sessions")
      .set(learner.auth)
      .send({ mode: "ielts_coach" })
      .expect(201);
    const sid = created.body.session.id as string;
    await tc.settle();
    expect(rec.names()).toEqual(["lesson_started"]);
    expect(rec.events[0]).toMatchObject({
      userId: learner.id,
      props: { session_id: sid, mode: "ielts_coach" },
    });

    const boot = await request(tc.app)
      .get(`/internal/sessions/${sid}/bootstrap`)
      .set({ authorization: `Bearer ${agentToken(sid, null)}` })
      .expect(200);
    const auth = { authorization: `Bearer ${agentToken(sid, boot.body.epoch as number)}` };
    const up = await request(tc.app)
      .post(`/internal/sessions/${sid}/turns/0/audio`)
      .set(auth)
      .set("content-type", "audio/wav")
      .send(toneWav(30))
      .expect(201);
    tc.clock.advance(40_000);
    const turn = await request(tc.app)
      .post(`/internal/sessions/${sid}/turns`)
      .set(auth)
      .send({
        idx: 0,
        speaker: "student",
        text: "My favourite teacher influenced me a lot because she always encouraged us to read",
        audio_key: up.body.audio_key,
        start_ms: 0,
        end_ms: 30_000,
        question_text: "Describe a person who has influenced you.",
        part: 2,
        scoreable: true,
      })
      .expect(201);
    await request(tc.app)
      .post(`/internal/sessions/${sid}/end`)
      .set(auth)
      .send({ reason: "user_left", billable_s: 40 })
      .expect(200);
    await tc.settle();
    await request(tc.app)
      .post(`/v1/turns/${turn.body.turn_id}/corrections/0/feedback`)
      .set(learner.auth)
      .send({ helpful: false, reason: "regional_variety" })
      .expect(200);
    await tc.settle();
    const names = rec.names();
    expect(names).toContain("lesson_abandoned");
    expect(names.some((n) => n === "report_ready" || n === "report_partial")).toBe(true);
    expect(rec.events.find((e) => e.event === "correction_feedback")!.props).toEqual({
      session_id: sid,
      helpful: false,
      reason: "regional_variety",
    });
    expect(new Set(rec.events.map((e) => e.uuid)).size).toBe(rec.events.length);
    expect(JSON.stringify(rec.events)).not.toContain("favourite teacher");

    await request(tc.app).delete("/v1/me").set(learner.auth).send({ confirm: "DELETE" }).expect(202);
    await tc.settle();
    expect(rec.deleted).toEqual([learner.id]);
    // A late event for the deleted learner is not sent, so it can't bring the PostHog person back.
    const before = rec.events.length;
    await emit(tc.core.db, "session.started", null, {
      user_id: learner.id,
      session_id: sid,
      mode: "everyday",
    });
    await tc.settle();
    expect(rec.events).toHaveLength(before);
    // Fifteen minutes on, PostHog is erased again for anything another worker sent just before.
    tc.clock.advance(15 * 60_000);
    await tc.queue.drain();
    await tc.settle();
    expect(rec.deleted).toEqual([learner.id, learner.id]);
  });
});
