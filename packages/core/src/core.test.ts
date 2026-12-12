import { describe, expect, it } from "vitest";
import {
  addCaption,
  ApiFailure,
  gate,
  LearnerCoreApi,
  modeForGoal,
  overallLabel,
  parseUi,
  randomId,
  retentionKey,
  secondsLeft,
  type Caption,
  type Me,
} from "./index";

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function api(respond: (c: Call) => Response, token: string | null = "tok") {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const c: Call = {
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(c);
    return respond(c);
  }) as typeof fetch;
  const client = new LearnerCoreApi({
    token: async () => token,
    base: "https://api.test/",
    device: "android",
    fetcher,
    newId: () => "id-1",
  });
  return { client, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("LearnerCoreApi", () => {
  it("sends the bearer token and the device, and uses the idempotency key", async () => {
    const { client, calls } = api(() => json({ session: { id: "s1" } }, 201));
    await client.startSession("everyday", { idempotencyKey: "k1" });
    const c = calls[0]!;
    expect(c.url).toBe("https://api.test/v1/sessions");
    expect(c.method).toBe("POST");
    expect(c.headers.get("authorization")).toBe("Bearer tok");
    expect(c.headers.get("idempotency-key")).toBe("k1");
    expect(c.headers.get("content-type")).toBe("application/json");
    expect(c.body).toEqual({ mode: "everyday", takeover: false, device: "android" });
  });

  it("turns API errors into ApiFailure with the API's code", async () => {
    const { client } = api(() => json({ error: { code: "minutes_exhausted", message: "No minutes" } }, 402));
    const err = await client.nextLesson("ielts_coach").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiFailure);
    expect(err).toMatchObject({ status: 402, code: "minutes_exhausted", message: "No minutes" });
  });

  it("refuses to call without a token", async () => {
    const { client, calls } = api(() => json({}), null);
    await expect(client.me()).rejects.toMatchObject({ code: "signed_out" });
    expect(calls).toHaveLength(0);
  });

  it("marks a report that is still being written as pending", async () => {
    const { client } = api(() => json({ status: "pending", report: null }, 202));
    expect(await client.report("s1")).toMatchObject({ pending: true, report: null });
  });

  it("returns a recording as a link or as bytes", async () => {
    const link = api(() => json({ url: "https://cdn.test/a.webm" }));
    expect(await link.client.turnAudioSource("s1", 0)).toEqual({
      kind: "url",
      url: "https://cdn.test/a.webm",
    });
    const bytes = api(
      () => new Response(new Uint8Array([1, 2]), { headers: { "content-type": "audio/webm" } }),
    );
    const a = await bytes.client.turnAudioSource("s1", 1);
    expect(a.kind).toBe("bytes");
  });

  it("asks for an export with a fresh idempotency key and reports when it is ready", async () => {
    const { client, calls } = api((c) =>
      c.method === "POST" ? json({ job_id: "j1" }, 202) : new Response(null, { status: 202 }),
    );
    expect(await client.requestExport()).toEqual({ job_id: "j1" });
    expect(calls[0]!.headers.get("idempotency-key")).toBe("id-1");
    expect(await client.exportFile("j1")).toEqual({ ready: false });
  });
});

describe("live lesson helpers", () => {
  it("parses the tutor's UI attribute and ignores bad input", () => {
    expect(parseUi(undefined)).toBeNull();
    expect(parseUi("{nope")).toBeNull();
    expect(parseUi(JSON.stringify({ part: 2 }))).toBeNull();
    expect(parseUi(JSON.stringify({ state: "p2_prep", part: 2, timer_ends_at: 5000 }))).toEqual({
      state: "p2_prep",
      part: 2,
      cue: null,
      timer: null,
      timer_ends_at: 5000,
    });
  });

  it("replaces interim captions and keeps the last 30", () => {
    let list: Caption[] = [];
    list = addCaption(list, { who: "you", text: "I go", final: false });
    list = addCaption(list, { who: "you", text: "I went", final: true });
    list = addCaption(list, { who: "tutor", text: "Nice", final: true });
    expect(list.map((c) => c.text)).toEqual(["I went", "Nice"]);
    for (let i = 0; i < 40; i++) list = addCaption(list, { who: "tutor", text: String(i), final: true });
    expect(list).toHaveLength(30);
    expect(list[29]!.text).toBe("39");
  });

  it("counts the timer down in whole seconds and never below zero", () => {
    const ui = { state: "p2_speak", part: 2 as const, cue: null, timer: null, timer_ends_at: 10_000 };
    expect(secondsLeft(ui, 8_200)).toBe(2);
    expect(secondsLeft(ui, 12_000)).toBe(0);
    expect(secondsLeft(null, 0)).toBeNull();
  });
});

describe("app logic", () => {
  const me = (over: Partial<Me> = {}, profile: Partial<Me["profile"]> = {}) =>
    ({
      adult_confirmed: true,
      consents: { terms: true, audio_storage: false, model_improvement: false, marketing: false },
      ...over,
      profile: { onboarding_done: true, ...profile },
    }) as Me;

  it("sends learners to the age check and consents, then onboarding", () => {
    expect(gate(me({ adult_confirmed: false }))).toBe("welcome");
    expect(gate(me({}, { onboarding_done: false }))).toBe("onboarding");
    expect(gate(me())).toBeNull();
  });

  it("suggests a lesson for each goal", () => {
    expect(modeForGoal("interview")).toBe("interview");
    expect(modeForGoal("everyday")).toBe("everyday");
    expect(modeForGoal(null)).toBe("ielts_coach");
  });

  it("labels a band, a range or nothing", () => {
    const f = (b: number) => b.toFixed(1);
    expect(overallLabel({ band: 6.5, range: null }, f)).toEqual({ kind: "band", text: "6.5" });
    expect(overallLabel({ band: null, range: [5, 6] }, f)).toEqual({
      kind: "range",
      low: "5.0",
      high: "6.0",
    });
    expect(overallLabel(null, f)).toBeNull();
  });

  it("makes ids and retention keys", () => {
    expect(randomId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(retentionKey(0.85)).toBe("memory.retentionLevels.r85");
  });
});

describe("the sample world", () => {
  it("keeps a lesson's thumbs up or down and returns it with the report", async () => {
    const { createSampleWorld } = await import("./sample.js");
    const world = createSampleWorld();
    const api = new LearnerCoreApi({
      base: "http://api.test",
      token: async () => "tok",
      device: "web",
      fetcher: world.fetcher,
    });
    expect((await api.report("s1")).rating).toBeNull();
    await api.rateLesson("s1", false);
    expect((await api.report("s1")).rating).toBe(false);
  });

  it("shows the lesson just finished on Home, not the oldest sample one", async () => {
    const { createSampleWorld } = await import("./sample.js");
    const world = createSampleWorld();
    const api = new LearnerCoreApi({
      base: "http://api.test",
      token: async () => "tok",
      device: "web",
      fetcher: world.fetcher,
    });
    expect((await api.home()).last_report?.session_id).toBe("s1");
    const started = await api.startSession("everyday", { idempotencyKey: "k1" });
    await api.endSession(started.session.id);
    const home = await api.home();
    expect(home.last_report?.session_id).toBe(started.session.id);
    expect(home.last_report?.status).toBe("pending");
  });
});
