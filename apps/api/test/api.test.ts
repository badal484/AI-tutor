import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config/env.js";
import { buildContainer, type Container } from "../src/container.js";
import { PILOT_CONSENT_VERSION } from "../src/modules/pilot/types.js";
import { LocalStorage } from "../src/modules/storage/local.js";
import { fakeDeps, tempDir, toneWav } from "./helpers.js";

const ADMIN = "admin-token-0123456789";
const RECORDER = "recorder-token-0123456789";
const TA = "trainer-a-token-0123456789";
const TB = "trainer-b-token-0123456789";

let c: Container;
let app: ReturnType<typeof createApp>;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  const t = await tempDir();
  cleanup = t.cleanup;
  const env = loadEnv({
    DATA_DIR: t.dir,
    ADMIN_TOKEN: ADMIN,
    RECORDER_TOKEN: RECORDER,
    GRADER_TOKENS: `trainer_a:${TA},trainer_b:${TB}`,
  });
  c = buildContainer(env, {
    storage: new LocalStorage(`${t.dir}/audio`),
    pipeline: async () => fakeDeps({ steps: c.store }),
  });
  app = createApp(c);
});
afterEach(async () => cleanup());

const fields = {
  speakerCode: "SA-001",
  firstLanguage: "Tamil",
  accentGroup: "south_asian",
  part: "2",
  question: "Describe a teacher who influenced you.",
  selfReportedBand: "6.5",
  consentAudio: "true",
  consentResearch: "true",
  consentVersion: PILOT_CONSENT_VERSION,
  source: "recorded",
};

function upload(seconds = 8, over: Record<string, string> = {}, token = RECORDER) {
  let r = request(app).post("/v1/pilot/items").set("x-recorder-token", token);
  for (const [k, v] of Object.entries({ ...fields, ...over })) r = r.field(k, v);
  return r.attach("audio", toneWav(seconds), { filename: "answer.wav", contentType: "audio/wav" });
}

describe("pilot API", () => {
  it("serves health and the recording page's config", async () => {
    expect((await request(app).get("/healthz")).body).toEqual({ ok: true });
    const cfg = await request(app).get("/v1/pilot/config");
    expect(cfg.body.consentVersion).toBe(PILOT_CONSENT_VERSION);
    expect(cfg.body.questions.length).toBeGreaterThanOrEqual(6);
    expect(cfg.headers["x-request-id"]).toBeTruthy();
  });

  it("records an answer with consent and metadata", async () => {
    const res = await upload();
    expect(res.status).toBe(201);
    expect(res.body.durationMs).toBe(8000);
    const item = await c.store.getItem(res.body.id);
    expect(item).toMatchObject({
      speakerCode: "SA-001",
      accentGroup: "south_asian",
      part: 2,
      selfReportedBand: 6.5,
      source: "recorded",
    });
    expect(item!.consent).toMatchObject({ audio: true, research: true, version: PILOT_CONSENT_VERSION });
  });

  it("refuses an upload without consent, with a wrong token, or too short", async () => {
    expect((await upload(8, { consentResearch: "false" })).status).toBe(422);
    expect((await upload(8, { consentVersion: "old" })).status).toBe(422);
    expect((await upload(8, {}, "wrong-token-0123456789")).status).toBe(401);
    const short = await upload(3);
    expect(short.status).toBe(422);
    expect(short.body.error.code).toBe("audio_too_short");
    expect((await upload(8, { speakerCode: "Priya Sharma" })).status).toBe(422); // a code, not a name
  });

  it("replays an upload with the same Idempotency-Key instead of storing it twice", async () => {
    const a = await upload().set("idempotency-key", "k1");
    const b = await upload().set("idempotency-key", "k1");
    expect(b.body.id).toBe(a.body.id);
    expect((await c.store.listItems()).length).toBe(1);
  });

  it("keeps grading blind: no AI scores, accent or first language, and only the grader's own queue", async () => {
    const { body } = await upload();
    await request(app)
      .post(`/v1/pilot/items/${body.id}/score`)
      .set("authorization", `Bearer ${ADMIN}`)
      .expect(200);
    const q = await request(app).get("/v1/pilot/queue").set("x-grader-token", TA).expect(200);
    expect(q.body.graderId).toBe("trainer_a");
    expect(q.body.items).toHaveLength(1);
    const text = JSON.stringify(q.body);
    for (const leak of ["south_asian", "Tamil", "SA-001", "criteria", "band"])
      expect(text).not.toContain(leak);

    const audio = await request(app)
      .get(`/v1/pilot/items/${body.id}/audio`)
      .set("x-grader-token", TA)
      .expect(200);
    expect(audio.headers["cache-control"]).toBe("no-store");
    expect(audio.headers["content-type"]).toContain("audio/wav");

    await request(app)
      .post(`/v1/pilot/items/${body.id}/labels`)
      .set("x-grader-token", TA)
      .send({ fc: 6, lr: 6.5, gra: 6, pron: 7, note: "clear" })
      .expect(201);
    expect((await request(app).get("/v1/pilot/queue").set("x-grader-token", TA)).body.items).toHaveLength(0);
    expect((await request(app).get("/v1/pilot/queue").set("x-grader-token", TB)).body.items).toHaveLength(1);
    const labels = await c.store.labelsFor(body.id);
    expect(labels[0]).toMatchObject({
      graderId: "trainer_a",
      blind: true,
      bands: { fc: 6, lr: 6.5, gra: 6, pron: 7 },
    });
  });

  it("validates grades as half bands", async () => {
    const { body } = await upload();
    const bad = await request(app)
      .post(`/v1/pilot/items/${body.id}/labels`)
      .set("x-grader-token", TA)
      .send({ fc: 6.3, lr: 6, gra: 6, pron: 6 });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: "invalid_label", retryable: false });
  });

  it("lets only the admin list, score and delete", async () => {
    const { body } = await upload();
    await request(app).get("/v1/pilot/items").set("x-grader-token", TA).expect(401);
    const list = await request(app)
      .get("/v1/pilot/items")
      .set("authorization", `Bearer ${ADMIN}`)
      .expect(200);
    expect(list.body.items[0].id).toBe(body.id);
    const s = await request(app)
      .post(`/v1/pilot/items/${body.id}/score`)
      .set("authorization", `Bearer ${ADMIN}`)
      .expect(200);
    expect(s.body.criteria.fc.band).toBe(6.5);
    expect(await c.store.scoresFor(s.body.engineVersion)).toHaveProperty("size", 1);

    await request(app)
      .delete(`/v1/pilot/items/${body.id}`)
      .set("authorization", `Bearer ${ADMIN}`)
      .expect(204);
    expect(await c.store.getItem(body.id)).toBeNull();
    expect((await c.store.scoresFor(s.body.engineVersion)).size).toBe(0);
    await request(app)
      .delete(`/v1/pilot/items/${body.id}`)
      .set("authorization", `Bearer ${ADMIN}`)
      .expect(404);
  });

  it("returns 502 with the failed step when scoring fails", async () => {
    const { body } = await upload();
    const deps = fakeDeps({ steps: c.store });
    deps.stt.failTimes = 99;
    const c2 = buildContainer(c.env, { storage: c.storage, pipeline: async () => deps });
    const res = await request(createApp(c2))
      .post(`/v1/pilot/items/${body.id}/score`)
      .set("authorization", `Bearer ${ADMIN}`);
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ status: "failed", failure: { step: "transcribe" } });
  });

  it("keeps endpoints closed until their token is set", async () => {
    const t = await tempDir();
    try {
      const bare = createApp(buildContainer(loadEnv({ DATA_DIR: t.dir })));
      const res = await request(bare).get("/v1/pilot/queue").set("x-grader-token", TA);
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("not_configured");
    } finally {
      await t.cleanup();
    }
  });

  it("uses one error envelope, also for unknown routes and bad JSON", async () => {
    const r404 = await request(app).get("/nope");
    expect(r404.status).toBe(404);
    expect(r404.body.error).toMatchObject({ code: "not_found", request_id: expect.any(String) });
    const bad = await request(app)
      .post("/v1/pilot/items/x/labels")
      .set("x-grader-token", TA)
      .set("content-type", "application/json")
      .send("{oops");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_json");
  });

  it("answers CORS only for the configured origin", async () => {
    const ok = await request(app).options("/v1/pilot/queue").set("origin", "http://localhost:5173");
    expect(ok.status).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const other = await request(app).get("/healthz").set("origin", "https://evil.example");
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("audio playback from a storage provider with signed URLs", () => {
  it("gives pages the signed URL as JSON and redirects other clients", async () => {
    const { body } = await upload();
    const item = (await c.store.getItem(body.id))!;
    const signing = {
      ...c.storage,
      id: c.storage.id,
      archiveFormat: c.storage.archiveFormat,
      put: c.storage.put.bind(c.storage),
      get: c.storage.get.bind(c.storage),
      delete: c.storage.delete.bind(c.storage),
      signedUrl: async () => `https://ik.example/${item.audio.key}?ik-s=sig`,
    };
    const signedApp = createApp(buildContainer(c.env, { storage: signing }));
    const json = await request(signedApp)
      .get(`/v1/pilot/items/${body.id}/audio`)
      .set("x-grader-token", TA)
      .set("accept", "application/json")
      .expect(200);
    expect(json.body.url).toMatch(/^https:\/\/ik\.example\/.+\?ik-s=sig$/);
    const redirect = await request(signedApp)
      .get(`/v1/pilot/items/${body.id}/audio`)
      .set("x-grader-token", TA)
      .expect(302);
    expect(redirect.headers.location).toBe(json.body.url);
  });
});
