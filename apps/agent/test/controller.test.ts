import { UsageMeter, type UsageBatch } from "../src/core/usage.js";
import { describe, expect, it } from "vitest";
import { SupersededError, type TutorApi } from "../src/api/client.js";
import type { Bootstrap, EndReason, EventKind, TurnIn } from "../src/api/types.js";
import { TurnWriter } from "../src/api/writer.js";
import { SessionController, type Voice } from "../src/core/controller.js";
import { TurnRecorder } from "../src/core/recorder.js";
import { ManualScheduler } from "../src/core/timers.js";
import { bootstrap, plan, q } from "./fixtures.js";
import type { TurnTrace } from "../src/tracing.js";

class FakeApi {
  turns: TurnIn[] = [];
  audio: number[] = [];
  events: { seq: number; kind: EventKind; state: Record<string, unknown>; data?: Record<string, unknown> }[] =
    [];
  beats: { seq: number; billable: number }[] = [];
  ended: { reason: EndReason; billable: number }[] = [];
  beat: (
    seq: number,
    billable: number,
  ) => Promise<{ applied: boolean; continue: boolean; reason?: string; remaining_s: number }> = async () => ({
    applied: true,
    continue: true,
    remaining_s: 3000,
  });
  usageSent: (UsageBatch | undefined)[] = [];
  endUsage: UsageBatch[][] = [];
  async heartbeat(seq: number, billable: number, usage?: UsageBatch) {
    this.beats.push({ seq, billable });
    this.usageSent.push(usage && structuredClone(usage));
    return this.beat(seq, billable);
  }
  async end(reason: EndReason, billable: number, usage?: UsageBatch[]) {
    this.ended.push({ reason, billable });
    this.endUsage.push(usage ?? []);
    return {};
  }
  async event(seq: number, kind: EventKind, state: Record<string, unknown>, data?: Record<string, unknown>) {
    this.events.push({ seq, kind, state, data });
    return { applied: true };
  }
  async saveTurn(t: TurnIn) {
    this.turns.push(structuredClone(t));
    return { created: true };
  }
  signals: Record<string, unknown>[] = [];
  async signal(sig: Record<string, unknown>) {
    this.signals.push(sig);
  }
  async uploadTurnAudio(idx: number) {
    this.audio.push(idx);
    return { audio_key: `a/${idx}`, audio_file_id: null };
  }
}

class FakeVoice implements Voice {
  said: string[] = [];
  instructions: string[] = [];
  generated = 0;
  ui: { state: string; timer_ends_at: number | null }[] = [];
  closed = false;
  async say(text: string) {
    this.said.push(text);
  }
  async setInstructions(text: string) {
    this.instructions.push(text);
  }
  async generate() {
    this.generated++;
  }
  publishUi(ui: { state: string; timer_ends_at: number | null }) {
    this.ui.push(ui);
  }
  async close() {
    this.closed = true;
  }
}

const tick = () => new Promise((r) => setImmediate(r));

async function setup(b: Bootstrap = bootstrap(), trace?: TurnTrace, usage?: UsageMeter) {
  const s = new ManualScheduler();
  const api = new FakeApi();
  const voice = new FakeVoice();
  const recorder = new TurnRecorder();
  const ref: { c?: SessionController } = {};
  const writer = new TurnWriter(
    api as unknown as TutorApi,
    { onFatal: (e) => ref.c?.fatal(e) },
    { sleep: () => new Promise((r) => setImmediate(r)) },
  );
  const c = new SessionController({
    api: api as unknown as TutorApi,
    writer,
    voice,
    recorder,
    scheduler: s,
    trace,
    usage,
  });
  ref.c = c;
  await c.start(b);
  /** The learner speaks for `ms` and the pipeline commits the text. */
  const speak = async (text: string, ms = 3000) => {
    c.onUserSpeech(true, s.now());
    recorder.push(new Int16Array((ms / 1000) * 16_000).fill(100), s.now() + ms);
    s.advance(ms);
    c.onUserSpeech(false, s.now());
    const kind = await c.onStudentTurn(text);
    await tick();
    return kind;
  };
  /** The tutor's last line was spoken. */
  const tutorDone = (text?: string) => c.onTutorTurn(text ?? voice.said.at(-1) ?? "reply", false);
  const settle = async () => {
    await c.settled();
    await writer.flush(1000);
  };
  return { s, api, voice, c, speak, tutorDone, settle, writer };
}

describe("SessionController: IELTS mock", () => {
  it("speaks the script, saves each answer with its audio, and writes ordered events", async () => {
    const t = await setup();
    expect(t.voice.said[0]).toContain("I'm an AI tutor");
    t.tutorDone();
    expect(await t.speak("I live in a flat.")).toBe("none");
    expect(t.voice.said.at(-1)).toBe("What do you like about your area?");
    t.tutorDone();
    await t.settle();
    const student = t.api.turns.filter((x) => x.speaker === "student");
    expect(student).toHaveLength(1);
    expect(student[0]).toMatchObject({
      idx: 1,
      question_id: "p1a",
      part: 1,
      scoreable: true,
      audio_key: "a/1",
    });
    expect(student[0]!.end_ms - student[0]!.start_ms).toBe(3000);
    expect(t.api.turns.map((x) => x.idx)).toEqual([0, 1, 2]);
    const seqs = t.api.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(t.api.events.some((e) => e.kind === "next_question" && e.data?.question_id === "p1b")).toBe(true);
  });

  it("runs part 2 on timers and saves the whole long turn as one answer", async () => {
    const t = await setup();
    for (const a of ["A flat.", "It is quiet.", "Yes."]) {
      t.tutorDone();
      await t.speak(a);
    }
    expect(t.c.state).toBe("p2_prep");
    expect(t.voice.ui.at(-1)?.timer_ends_at).toBe(t.s.now() + 60_000);
    t.s.advance(60_000);
    await tick();
    expect(t.c.state).toBe("p2_long_turn");
    expect(t.voice.said.at(-1)).toContain("Can you start speaking now");
    await t.speak("I like to visit Goa.", 40_000);
    await t.speak("It has beaches.", 40_000);
    t.s.advance(40_000);
    await tick();
    await tick();
    expect(t.c.state).toBe("p2_followup");
    expect(t.voice.generated).toBe(1);
    expect(t.voice.instructions.at(-1)).toContain('Say "Thank you."');
    await t.settle();
    const p2 = t.api.turns.filter((x) => x.part === 2);
    expect(p2).toHaveLength(1);
    expect(p2[0]!.text).toBe("I like to visit Goa. It has beaches.");
    expect(p2[0]!.scoreable).toBe(true);
  });

  it("ends after the closing line and reports billable time", async () => {
    const short = plan("ielts_mock", [q("x", 1, "Do you work or study?")]);
    const t = await setup(bootstrap({ plan: short }));
    t.tutorDone();
    t.s.advance(5000);
    await t.speak("I study.");
    expect(t.voice.said.at(-1)).toContain("That is the end of the speaking test");
    t.tutorDone();
    await t.c.finish("completed");
    expect(t.api.ended).toEqual([{ reason: "completed", billable: 8 }]);
    expect(t.voice.closed).toBe(true);
    expect(t.c.endReason).toBe("completed");
  });
});

describe("SessionController: billing and limits", () => {
  it("sends heartbeats every 15 s and warns once when two minutes are left", async () => {
    const t = await setup();
    t.api.beat = async () => ({ applied: true, continue: true, remaining_s: 110 });
    t.s.advance(15_000);
    await tick();
    expect(t.api.beats).toEqual([{ seq: 1, billable: 15 }]);
    t.tutorDone();
    await t.speak("A flat.");
    expect(t.voice.said.at(-1)).toBe(
      "Just so you know, you have about two minutes left today. What do you like about your area?",
    );
    t.tutorDone();
    await t.speak("Quiet.");
    expect(t.voice.said.at(-1)).not.toContain("two minutes");
  });

  it("sends the lesson's provider usage with heartbeats, again after a lost answer, and the rest at the end", async () => {
    const meter = new UsageMeter();
    const t = await setup(bootstrap(), undefined, meter);
    meter.add("llm_in_tok", "Google", "gemini-2.5-flash", 900);
    meter.add("stt_s", "deepgram", "flux-general-en", 4.6);
    let fail = true;
    t.api.beat = async () => {
      if (fail) throw new Error("network");
      return { applied: true, continue: true, remaining_s: 3000 };
    };
    t.s.advance(15_000);
    await tick();
    const first = t.api.usageSent[0]!;
    expect(first.batch).toBe(1);
    expect(first.items).toEqual([
      { kind: "llm_in_tok", provider: "google", model: "gemini-2.5-flash", quantity: 900 },
      { kind: "stt_s", provider: "deepgram", model: "flux-general-en", quantity: 4 },
    ]);
    meter.add("llm_in_tok", "Google", "gemini-2.5-flash", 100);
    fail = false;
    t.s.advance(15_000);
    await tick();
    expect(t.api.usageSent[1]).toEqual(first); // the same batch, sent again
    t.s.advance(15_000);
    await tick();
    expect(t.api.usageSent[2]).toEqual({
      batch: 2,
      items: [{ kind: "llm_in_tok", provider: "google", model: "gemini-2.5-flash", quantity: 100 }],
    });
    await t.c.finish("completed");
    expect(t.api.endUsage[0]).toEqual([
      { batch: 3, items: [{ kind: "stt_s", provider: "deepgram", model: "flux-general-en", quantity: 1 }] },
    ]);
  });

  it("says the closing line and ends when the minutes run out", async () => {
    const t = await setup();
    t.api.beat = async () => ({
      applied: true,
      continue: false,
      reason: "minutes_exhausted",
      remaining_s: 0,
    });
    t.s.advance(15_000);
    await tick();
    await tick();
    await t.c.finish("completed"); // idempotent: returns the finish already running
    expect(t.voice.said.at(-1)).toContain("That's all your practice time");
    expect(t.api.ended[0]?.reason).toBe("minutes_exhausted");
    expect(t.api.ended).toHaveLength(1);
  });

  it("stops silently, without ending the session, when another agent took over", async () => {
    const t = await setup();
    t.api.beat = async () => {
      throw new SupersededError();
    };
    t.s.advance(15_000);
    await tick();
    await tick();
    expect(t.c.done).toBe(true);
    expect(t.c.endReason).toBe("replaced");
    expect(t.api.ended).toEqual([]);
    expect(t.voice.closed).toBe(true);
  });

  it("stops at the session's maximum length even if the API is unreachable", async () => {
    const t = await setup(
      bootstrap({ runtime_config: { ...bootstrap().runtime_config, max_session_s: 30 } }),
    );
    t.api.beat = async () => {
      throw new Error("network down");
    };
    t.s.advance(15_000);
    await tick();
    expect(t.c.done).toBe(false);
    t.s.advance(15_000);
    await tick();
    await tick();
    expect(t.voice.said.at(-1)).toContain("end of our time");
    expect(t.api.ended[0]?.reason).toBe("max_duration");
  });
});

describe("SessionController: reconnects and restarts", () => {
  it("pauses the lesson and billing while the learner is away, and carries on when they return", async () => {
    const t = await setup();
    for (const a of ["A flat.", "It is quiet.", "Yes."]) {
      t.tutorDone();
      await t.speak(a);
    }
    t.s.advance(20_000); // 40 s of preparation left
    t.c.onParticipantLeft();
    const before = t.c.clock.billableS();
    t.s.advance(45_000);
    expect(t.c.clock.billableS()).toBe(before);
    expect(t.c.state).toBe("p2_prep"); // the preparation timer did not fire while they were away
    t.c.onParticipantBack();
    expect(t.voice.said.at(-1)).toContain("Welcome back.");
    t.s.advance(39_000);
    expect(t.c.state).toBe("p2_prep");
    t.s.advance(1_000);
    await tick();
    expect(t.c.state).toBe("p2_long_turn");
  });

  it("ends the session as user_left after 60 s away", async () => {
    const t = await setup();
    t.s.advance(10_000);
    t.c.onParticipantLeft();
    t.s.advance(60_000);
    await tick();
    await tick();
    expect(t.api.ended).toEqual([{ reason: "user_left", billable: 10 }]);
  });

  it("resumes from the saved state with an apology and the saved timers", async () => {
    const t = await setup(
      bootstrap({
        fsm_state: {
          v: 1,
          mode: "ielts_mock",
          state: "p2_prep",
          qi: 0,
          answered: 0,
          part_elapsed_ms: 30_000,
          timers: { p2_prep_done: 25_000 },
        },
        fsm_seq: 7,
        hb_seq: 3,
        resume_idx: 9,
        billable_s: 300,
      }),
    );
    expect(t.voice.said[0]).toContain("Sorry, I lost you for a moment");
    t.s.advance(25_000);
    await tick();
    expect(t.c.state).toBe("p2_long_turn");
    t.s.advance(5_000); // past the first heartbeat, 15 s after the restart
    await tick();
    expect(t.api.beats[0]?.seq).toBe(4);
    expect(t.c.clock.billableS()).toBeGreaterThanOrEqual(300);
    t.tutorDone();
    await t.settle();
    expect(t.api.events[0]!.seq).toBeGreaterThan(7);
    expect(t.api.turns[0]!.idx).toBe(9);
  });
});

describe("SessionController: LLM-led modes", () => {
  const coach = bootstrap({
    mode: "ielts_coach",
    plan: plan("ielts_coach", [q("c1", 1, "What do you do?"), q("c2", 1, "Do you like music?")], {
      minutes: 15,
      intro_line: "Today we practise part 1.",
    }),
  });

  it("lets the pipeline reply with the turn instruction, and records validated language points", async () => {
    const t = await setup(coach);
    expect(t.voice.generated).toBe(1); // the greeting is generated
    expect(t.voice.instructions[0]).toContain("Today we practise part 1.");
    t.tutorDone("Hello! What do you do?");
    expect(await t.speak("I am student.")).toBe("llm");
    expect(t.voice.instructions.at(-1)).toContain('"Do you like music?"');
    t.c.onFlagError({
      kind: "error",
      severity: 2,
      mistake_key: "article_missing",
      said: "I am student",
      better: "I am a student",
      action: "recast",
    });
    t.c.onFlagError({ kind: "nonsense" });
    t.tutorDone("Nice. You're a student. Do you like music?");
    await t.settle();
    const flags = t.api.events.filter((e) => e.kind === "flag_error");
    expect(flags).toHaveLength(1);
    expect(flags[0]!.data).toMatchObject({ mistake_key: "article_missing", question_id: "c1" }); // the answer it was in
    const tutor = t.api.turns.filter((x) => x.speaker === "tutor");
    expect(tutor.at(-1)?.text).toContain("Do you like music?");
  });

  it("signals a cut-off when the learner had only paused and talks over the tutor, and not otherwise", async () => {
    const t = await setup(coach);
    t.tutorDone("Hello! What do you do?");
    expect(await t.speak("I am a teacher")).toBe("llm");
    // The tutor starts after a short pause; the learner carries on 800 ms after they stopped.
    t.s.advance(800);
    t.c.onUserSpeech(true, t.s.now());
    t.c.onTutorTurn("Nice. Do you", true);
    expect(t.api.signals).toEqual([{ kind: "turn_cutoff", cefr: "B1" }]);
    t.s.advance(2000);
    t.c.onUserSpeech(false, t.s.now());
    await t.c.onStudentTurn("at a primary school");
    // A learner who interrupts after a long silence is answering, not being cut off.
    t.s.advance(4000);
    t.c.onUserSpeech(true, t.s.now());
    t.c.onTutorTurn("That sounds rewarding.", true);
    // A tutor turn that nobody talked over is never a cut-off.
    t.tutorDone("Do you like music?");
    expect(t.api.signals).toHaveLength(1);
  });

  it("writes a trace span per saved tutor turn with its hops, and ends the trace with the reason", async () => {
    const turns: { idx: number; latency: Record<string, number> | null; interrupted: boolean }[] = [];
    const ends: string[] = [];
    const trace: TurnTrace = {
      turn: (idx, t) => turns.push({ idx, latency: t.latency, interrupted: t.interrupted }),
      end: (r) => ends.push(r),
    };
    const t = await setup(coach, trace);
    t.tutorDone("Hello! What do you do?");
    t.c.metrics("eou", 400, 120);
    t.c.metrics("llm", 300);
    t.c.metrics("tts", 150);
    await t.speak("I am a teacher");
    t.tutorDone("Nice. What do you teach?");
    t.c.onTutorTurn("", false); // nothing said: no turn, no span
    await t.c.finish("completed");
    await t.c.finish("completed");
    expect(turns.map((x) => x.idx)).toEqual([0, 2]);
    expect(turns[1]!.latency).toMatchObject({ eot_ms: 400, llm_ttft_ms: 300, tts_ttfb_ms: 150, e2e_ms: 850 });
    expect(ends).toEqual(["completed"]);
  });

  it("prepares the instruction from the interim transcript so the eager draft can be kept", async () => {
    const t = await setup(coach);
    t.tutorDone();
    await t.c.prepare("I am a nurse in");
    const prepared = t.voice.instructions.length;
    await t.speak("I am a nurse in Delhi.");
    expect(t.voice.instructions.length).toBe(prepared); // unchanged, so not set again
    expect(t.c.state).toBe("ask");
  });

  it("ends after the goodbye when the learner asks to stop", async () => {
    const t = await setup(coach);
    t.tutorDone();
    await t.speak("I want to stop now please.");
    t.c.onEndRequested();
    t.tutorDone("Of course. Goodbye!");
    await tick();
    await t.c.finish("completed");
    expect(t.api.ended[0]?.reason).toBe("completed");
  });
});
