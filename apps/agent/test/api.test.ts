import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ApiCallError, SessionClosedError, SupersededError, TutorApi } from "../src/api/client.js";
import { signServiceToken } from "../src/api/token.js";
import { TurnWriter, type WriteItem } from "../src/api/writer.js";
import type { TurnIn } from "../src/api/types.js";
import { bootstrap } from "./fixtures.js";

const SECRET = "test-secret-at-least-16";

type Handler = (req: { method: string; path: string; body: unknown; auth: string }) => {
  status: number;
  json?: unknown;
};

function fakeFetch(handler: Handler) {
  const calls: { method: string; path: string; body: unknown; auth: string }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as unknown)
        : init?.body instanceof Uint8Array
          ? init.body
          : undefined;
    const req = {
      method: init?.method ?? "GET",
      path: u.pathname.replace("/internal/sessions/s1", ""),
      body,
      auth: String((init?.headers as Record<string, string>)?.authorization ?? ""),
    };
    calls.push(req);
    const r = handler(req);
    return new Response(r.json === undefined ? "" : JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  return { f, calls };
}

function api(handler: Handler) {
  const { f, calls } = fakeFetch(handler);
  const sleeps: number[] = [];
  const a = new TutorApi({
    baseUrl: "http://api.test/",
    secret: SECRET,
    sessionId: "s1",
    fetch: f,
    sleep: async (ms) => void sleeps.push(ms),
  });
  return { a, calls, sleeps };
}

function decode(auth: string) {
  const [body, sig] = auth.replace("Bearer ", "").split(".");
  const expected = createHmac("sha256", SECRET).update(body!).digest("base64url");
  return {
    claims: JSON.parse(Buffer.from(body!, "base64url").toString()) as Record<string, unknown>,
    valid: expected === sig,
  };
}

const turn = (idx: number, speaker: "student" | "tutor" = "student"): TurnIn => ({
  idx,
  speaker,
  text: "hello there",
  audio_key: null,
  audio_file_id: null,
  start_ms: 0,
  end_ms: 1000,
  words: [],
  question_id: null,
  question_text: null,
  part: null,
  scoreable: true,
  interrupted: false,
  latency: null,
});

describe("service token", () => {
  it("is signed with the shared secret and expires in five minutes", () => {
    const t = signServiceToken(SECRET, { sid: "s1", epoch: 3 });
    const d = decode(`Bearer ${t}`);
    expect(d.valid).toBe(true);
    expect(d.claims).toMatchObject({ sid: "s1", epoch: 3 });
    expect(Number(d.claims.exp) - Date.now() / 1000).toBeGreaterThan(290);
  });
});

describe("TutorApi", () => {
  it("bootstraps with no epoch, then signs every call with the epoch it was given", async () => {
    const { a, calls } = api((r) =>
      r.path === "/bootstrap"
        ? { status: 200, json: { ...bootstrap({ epoch: 4 }), first_session: undefined } }
        : { status: 200, json: { applied: true, continue: true, remaining_s: 100 } },
    );
    const b = await a.bootstrap();
    expect(b.epoch).toBe(4);
    expect(b.first_session).toBe(false); // an older API that does not send it
    await a.heartbeat(1, 15);
    expect(decode(calls[0]!.auth).claims.epoch).toBeNull();
    expect(decode(calls[1]!.auth).claims.epoch).toBe(4);
    expect(calls[1]!.body).toEqual({ hb_seq: 1, billable_s: 15 });
  });

  it("maps 409s to superseded and closed, and never retries a 4xx", async () => {
    const codes = ["stale_agent", "session_closed", "bad_request"];
    let n = 0;
    const { a, calls } = api(() => {
      const code = codes[n++ % 3]!;
      return {
        status: code === "bad_request" ? 400 : 409,
        json: { error: { code, details: { reason: "replaced" } } },
      };
    });
    await expect(a.end("completed", 10)).rejects.toBeInstanceOf(SupersededError);
    const closed = await a.end("completed", 10).catch((e: unknown) => e);
    expect(closed).toBeInstanceOf(SessionClosedError);
    expect((closed as SessionClosedError).reason).toBe("replaced");
    await expect(a.end("completed", 10)).rejects.toMatchObject({ status: 400, retryable: false });
    expect(calls).toHaveLength(3);
  });

  it("retries 5xx and network errors with exponential backoff", async () => {
    let n = 0;
    const { a, sleeps } = api(() =>
      n++ < 2 ? { status: 503, json: { error: { code: "down" } } } : { status: 200, json: { ok: 1 } },
    );
    await a.end("completed", 61.7);
    expect(sleeps).toEqual([500, 1000]);
    expect(new ApiCallError(0, "network", "x").retryable).toBe(true);
    expect(new ApiCallError(429, "slow", "x").retryable).toBe(true);
    expect(new ApiCallError(404, "nope", "x").retryable).toBe(false);
  });
});

describe("health signals", () => {
  it("posts a signal once and swallows a failure, because it only feeds a counter", async () => {
    const ok = api(() => ({ status: 202, json: { ok: true } }));
    await ok.a.signal({ kind: "fallback", adapter: "stt", provider: "deepgram.STT" });
    expect(ok.calls).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/signals",
        body: { kind: "fallback", adapter: "stt", provider: "deepgram.STT" },
      }),
    ]);
    const down = api(() => ({ status: 503, json: { error: { code: "unavailable", retryable: true } } }));
    await expect(down.a.signal({ kind: "turn_cutoff" })).resolves.toBeUndefined();
    expect(down.calls).toHaveLength(1);
    expect(down.sleeps).toEqual([]);
  });
});

describe("TurnWriter", () => {
  function setup(handler: Handler, maxTurns?: number) {
    const { a, calls } = api(handler);
    const fatal: unknown[] = [];
    const w = new TurnWriter(
      a,
      { onFatal: (e) => fatal.push(e) },
      { sleep: () => new Promise((r) => setImmediate(r)), maxTurns },
    );
    return { w, calls, fatal };
  }

  it("sends in order, uploads audio first and keeps its key on the turn", async () => {
    const { w, calls } = setup((r) =>
      r.path.endsWith("/audio")
        ? { status: 201, json: { audio_key: "k1", audio_file_id: "f1" } }
        : { status: 201, json: {} },
    );
    w.push({
      kind: "turn",
      turn: turn(0),
      audio: { bytes: new Uint8Array([1, 2]), contentType: "audio/webm" },
    });
    w.push({ kind: "event", event: "next_question", fsmSeq: 1, state: { s: 1 } });
    expect(await w.flush(1000)).toBe(true);
    expect(calls.map((c) => c.path)).toEqual(["/turns/0/audio", "/turns", "/events"]);
    expect(calls[1]!.body).toMatchObject({ idx: 0, audio_key: "k1", audio_file_id: "f1", scoreable: true });
  });

  it("saves a turn without audio, unscoreable, when the API refuses the audio", async () => {
    const { w, calls } = setup((r) =>
      r.path.endsWith("/audio")
        ? { status: 413, json: { error: { code: "too_large" } } }
        : { status: 201, json: {} },
    );
    w.push({ kind: "turn", turn: turn(0), audio: { bytes: new Uint8Array([1]), contentType: "audio/webm" } });
    await w.flush(1000);
    expect(calls[1]!.body).toMatchObject({ audio_key: null, scoreable: false });
  });

  it("retries while the API is down, and buffers at most 50 turns, dropping tutor turns first", async () => {
    let down = true;
    const { w, calls } = setup(
      () => (down ? { status: 503, json: { error: { code: "down" } } } : { status: 201, json: {} }),
      3,
    );
    w.push({ kind: "turn", turn: turn(0) });
    w.push({ kind: "turn", turn: turn(1, "tutor") });
    w.push({ kind: "turn", turn: turn(2) });
    w.push({ kind: "turn", turn: turn(3) });
    expect(w.dropped).toBe(1);
    await new Promise((r) => setTimeout(r, 5));
    down = false;
    await w.flush(1000);
    const saved = calls.filter((c) => c.path === "/turns" && c.body && (c.body as TurnIn).idx !== undefined);
    expect([...new Set(saved.map((c) => (c.body as TurnIn).idx))]).toEqual([0, 2, 3]);
  });

  it("keeps only the newest pending state snapshot", async () => {
    const { w, calls } = setup(() => ({ status: 200, json: { applied: true } }));
    const ev = (n: number): WriteItem => ({ kind: "event", event: "state", fsmSeq: n, state: { n } });
    w.push(ev(1));
    w.push(ev(2));
    w.push(ev(3));
    await w.flush(1000);
    const seqs = calls.map((c) => (c.body as { fsm_seq: number }).fsm_seq);
    expect(seqs[0]).toBe(1); // already being sent
    expect(seqs.at(-1)).toBe(3);
    expect(seqs).not.toContain(2);
  });

  it("stops and reports when another agent took over", async () => {
    const { w, calls, fatal } = setup(() => ({ status: 409, json: { error: { code: "stale_agent" } } }));
    w.push({ kind: "turn", turn: turn(0) });
    w.push({ kind: "turn", turn: turn(1) });
    await w.flush(1000);
    expect(fatal[0]).toBeInstanceOf(SupersededError);
    expect(calls).toHaveLength(1);
    w.push({ kind: "turn", turn: turn(2) });
    expect(w.pending).toBe(0);
  });
});
