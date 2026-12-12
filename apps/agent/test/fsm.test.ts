import { describe, expect, it } from "vitest";
import type { Mode } from "../src/api/types.js";
import {
  createMachine,
  IeltsMockMachine,
  starGap,
  type Machine,
  type MachineContext,
} from "../src/core/fsm.js";
import { afterReply, decide, retrySucceeded, type FlaggedItem } from "../src/core/policy.js";
import { isRepeatRequest } from "../src/core/scripts.js";
import { bootstrap, CFG, MOCK_PLAN, plan, q } from "./fixtures.js";

function ctx(mode: Mode, p = MOCK_PLAN, clock = { t: 0 }): MachineContext {
  const b = bootstrap();
  return {
    mode,
    plan: { ...p, mode },
    card: b.learner_card,
    cfg: CFG,
    firstSession: true,
    now: () => clock.t,
  };
}

const item = (over: Partial<FlaggedItem> = {}): FlaggedItem => ({
  kind: "error",
  severity: 2,
  mistake_key: "past_simple_irregular",
  said: "I goed",
  better: "I went",
  targeted: false,
  action: "recast",
  ...over,
});

describe("IELTS mock examiner", () => {
  it("runs the whole test from the script, with the part 2 timers, and ends", () => {
    const clock = { t: 0 };
    const m = createMachine(ctx("ielts_mock", MOCK_PLAN, clock));
    const s0 = m.start();
    expect(s0.say).toContain("I'm an AI tutor, and my voice is computer-generated.");
    expect(s0.say).toContain("recorded and scored");
    expect(s0.say).toContain("Do you live in a house or a flat?");
    expect(s0.generate).toBeUndefined();

    expect(m.onAnswer("A flat.").step.say).toBe("What do you like about your area?");
    expect(m.onAnswer("It is quiet.").step.say).toBe("Now let's talk about food. Do you enjoy cooking?");
    const p2 = m.onAnswer("Yes, a lot.").step;
    expect(p2.say).toContain("Describe a place you like to visit.");
    expect(p2.timers?.set).toEqual({ p2_prep_done: 60_000 });
    expect(p2.ui?.cue?.points).toEqual(["where it is", "how often you go", "why you like it"]);

    // Talking during preparation gets no answer and is not scored.
    expect(m.onAnswer("hmm").meta.scoreable).toBe(false);
    clock.t += 60_000;
    const go = m.onTimer("p2_prep_done").step;
    expect(go.timers?.set).toEqual({ p2_turn_done: 120_000 });
    expect(m.isLongTurn()).toBe(true);

    const seg = m.onAnswer("I like to visit Goa.");
    expect(seg.step.silent).toBe(true);
    expect(seg.meta).toMatchObject({ collect: true, part: 2, scoreable: true });

    clock.t += 120_000;
    const end2 = m.onTimer("p2_turn_done");
    expect(end2.release?.part).toBe(2);
    expect(end2.step.generate).toContain('Say "Thank you."');
    const p3 = m.onAnswer("Every year.").step;
    expect(p3.say).toContain("Why do people like to travel?");
    expect(m.onAnswer("To relax.").step.say).toBe("Will tourism grow in the future?");
    const last = m.onAnswer("Yes.").step;
    expect(last.end).toBe("completed");
    expect(last.say).toContain("That is the end of the speaking test");
  });

  it("ends the long turn after 10 s of silence once a minute has passed", () => {
    const clock = { t: 0 };
    const m = new IeltsMockMachine(ctx("ielts_mock", MOCK_PLAN, clock));
    m.restore({ state: "p2_long_turn", qi: 0, long_elapsed_ms: 20_000 });
    expect(m.onSpeech(false)?.timers?.set).toEqual({ p2_silence: 50_000 });
    expect(m.onSpeech(true)?.timers?.clear).toEqual(["p2_silence"]);
    clock.t += 50_000;
    expect(m.onSpeech(false)?.timers?.set).toEqual({ p2_silence: 10_000 });
    expect(m.onTimer("p2_silence").release).toBeTruthy();
  });

  it("repeats a question without counting it as an answer", () => {
    const m = createMachine(ctx("ielts_mock"));
    m.start();
    expect(isRepeatRequest("Sorry, could you repeat the question?")).toBe(true);
    const r = m.onAnswer("Sorry, can you say that again?");
    expect(r.step.say).toBe("Of course. Do you live in a house or a flat?");
    expect(r.meta.scoreable).toBe(false);
    expect(m.currentQuestion()?.id).toBe("p1a");
  });

  it("moves to part 2 once part 1 has run five minutes", () => {
    const clock = { t: 0 };
    const m = createMachine(ctx("ielts_mock", MOCK_PLAN, clock));
    m.start();
    clock.t = 5 * 60_000;
    expect(m.onAnswer("A flat.").step.timers?.set).toEqual({ p2_prep_done: 60_000 });
  });

  it("never corrects, whatever the tutor reports", () => {
    expect(
      decide(
        [item({ severity: 3 })],
        { turnsSinceExplicit: 99, awaitingRetry: null },
        CFG.correction_policy,
        "ielts_mock",
      ),
    ).toEqual({ kind: "none" });
  });

  it("resumes at the same point after a restart", () => {
    const clock = { t: 0 };
    const c = ctx("ielts_mock", MOCK_PLAN, clock);
    const a = createMachine(c);
    a.start();
    a.onAnswer("A flat.");
    const snap = a.snapshot();
    const b = createMachine(c);
    b.restore(snap);
    expect(b.currentQuestion()?.id).toBe("p1b");
    const r = b.resume();
    expect(r.say).toContain("Sorry, I lost you for a moment");
    expect(r.say).toContain("What do you like about your area?");
  });
});

describe("placement check", () => {
  it("asks three short questions, then a one-minute long turn, and ends", () => {
    const p = plan("placement", [
      q("a", null, "What's your name?"),
      q("b", null, "Where are you from?"),
      q("c", null, "What do you do?"),
      q("d", null, "Describe your town.", "town", ["where", "why"]),
    ]);
    const m = createMachine(ctx("placement", p));
    expect(m.start().say).toContain("What's your name?");
    m.onAnswer("Asha.");
    m.onAnswer("Pune.");
    const long = m.onAnswer("I study.").step;
    expect(long.timers?.set).toEqual({ pl_prep_done: 15_000 });
    m.onTimer("pl_prep_done");
    expect(m.onAnswer("My town is small.").meta.collect).toBe(true);
    const end = m.onTimer("pl_turn_done");
    expect(end.release).toBeTruthy();
    expect(end.step.end).toBe("completed");
  });
});

describe("IELTS coach", () => {
  const coachPlan = plan(
    "ielts_coach",
    [
      q("c1", 1, "What do you do?"),
      q("c2", 1, "Do you like music?"),
      q("c3", 1, "What did you do yesterday?"),
    ],
    {
      minutes: 15,
      review_items: [{ mistake_key: "article_missing", prompt: "Last time you said 'I went to market'." }],
    },
  );

  it("gives feedback and the next question, and moves on once the reply has no explicit correction", () => {
    const m = createMachine(ctx("ielts_coach", coachPlan));
    expect(m.start().generate).toContain('"What do you do?"');
    const r = m.onAnswer("I am student.");
    expect(r.step.generate).toContain('"Do you like music?"');
    expect(r.step.generate).toContain("correct it explicitly");
    m.afterReply([item({ action: "recast" })]);
    expect(m.currentQuestion()?.id).toBe("c2");
  });

  it("waits for a retry after an explicit correction, then praises and moves on", () => {
    const m = createMachine(ctx("ielts_coach", coachPlan));
    m.start();
    m.onAnswer("Yesterday I goed to the park.");
    m.afterReply([item({ action: "explicit", severity: 3 })]);
    expect(m.currentQuestion()?.id).toBe("c1");
    expect(m.policy.awaitingRetry?.better).toBe("I went");
    // The next reply may not correct explicitly again so soon.
    const tryAgain = m.onAnswer("Yesterday I goed.");
    expect(tryAgain.step.generate).toContain("try once more");
    const ok = m.onAnswer("Yesterday I went to the park.");
    expect(ok.step.generate).toContain("Praise");
    expect(ok.step.generate).toContain('"Do you like music?"');
    expect(m.currentQuestion()?.id).toBe("c2");
    expect(ok.step.events?.[0]).toMatchObject({
      kind: "retry_result",
      data: { ok: true, said: "I goed", better: "I went" },
    });
  });

  it("reports a failed retry after the second try", () => {
    const m = createMachine(ctx("ielts_coach", coachPlan));
    m.start();
    m.onAnswer("Yesterday I goed to the park.");
    m.afterReply([item({ action: "explicit", severity: 3 })]);
    m.onAnswer("Yesterday I goed.");
    const done = m.onAnswer("Yesterday I goed home.");
    expect(done.step.generate).toContain("Accept it kindly");
    expect(done.step.events?.[0]).toMatchObject({ kind: "retry_result", data: { ok: false } });
  });

  it("judges each review drill from the plan's corrected form", () => {
    const clock = { t: 0 };
    const drillPlan = plan("ielts_coach", [q("c1", 1, "What do you do?")], {
      minutes: 15,
      review_items: [
        {
          mistake_key: "article:missing_the",
          prompt: "Say it right.",
          said: "to market",
          better: "to the market",
        },
        { mistake_key: "tense:irregular_past", prompt: "Again.", said: "I goed", better: "I went" },
      ],
    });
    const m = createMachine(ctx("ielts_coach", drillPlan, clock));
    m.start();
    clock.t = 14 * 60_000;
    m.onAnswer("I am a nurse.");
    m.afterReply([]);
    const first = m.onAnswer("I went to the market.");
    expect(first.step.events).toEqual([
      {
        kind: "drill_result",
        data: { mistake_key: "article:missing_the", ok: true, said: "to market", better: "to the market" },
      },
      { kind: "start_drill", data: { mistake_key: "tense:irregular_past" } },
    ]);
    m.afterReply([]);
    const last = m.onAnswer("I goed home.");
    expect(last.step.end).toBe("completed");
    expect(last.step.events?.[0]).toMatchObject({ kind: "drill_result", data: { ok: false } });
  });

  it("keeps time for the review drill and then closes", () => {
    const clock = { t: 0 };
    const m = createMachine(ctx("ielts_coach", coachPlan, clock));
    m.start();
    clock.t = 14 * 60_000;
    const r = m.onAnswer("I am a nurse.");
    expect(r.step.generate).toContain("review of earlier mistakes");
    expect(r.step.events?.[0]).toMatchObject({
      kind: "start_drill",
      data: { mistake_key: "article_missing" },
    });
    m.afterReply([]);
    const close = m.onAnswer("I went to the market.");
    expect(close.step.end).toBe("completed");
  });
});

describe("interview practice", () => {
  it("probes a thin answer once, then moves on, then asks for their questions and ends with feedback", () => {
    const p = plan(
      "interview",
      [q("i1", null, "Tell me about a challenge you faced."), q("i2", null, "Why this role?")],
      { minutes: 20 },
    );
    const m = createMachine(ctx("interview", p));
    m.start();
    expect(m.onAnswer("Fine, thanks.").step.generate).toContain("Tell me about a challenge");
    expect(m.onAnswer("It was hard.").step.generate).toContain("specific example");
    expect(m.onAnswer("Still hard.").step.generate).toContain('"Why this role?"');
    expect(m.onAnswer("I like it.").step.generate).toContain("specific example"); // one probe for each question
    expect(m.onAnswer("I like the team.").step.generate).toContain("any questions for you");
    const end = m.onAnswer("No questions.").step;
    expect(end.end).toBe("completed");
  });

  it("checks behavioural answers for a STAR gap", () => {
    expect(starGap("Too short.")).toBe("detail");
    const long =
      "There was a project at my old job where the deadline moved and everyone was worried about the client and the budget and the plan";
    expect(starGap(long)).toBe("action");
    expect(starGap(`${long} so I talked to the client`)).toBe("result");
    expect(starGap(`${long} so I talked to the client and in the end we delivered on time`)).toBeNull();
  });

  it("never asks for a retry", () => {
    const p = plan("interview", [q("i1", null, "Why this role?")], { minutes: 20 });
    const m = createMachine(ctx("interview", p));
    m.start();
    expect(m.onAnswer("Hi.").step.generate).not.toContain("say that sentence again");
    m.afterReply([item({ action: "explicit", severity: 3 })]);
    expect(m.policy.awaitingRetry).toBeNull();
  });
});

describe("everyday conversation", () => {
  it("changes topic every four turns", () => {
    const p = plan(
      "everyday",
      [q("e1", null, "How was your weekend?"), q("e2", null, "Do you like films?")],
      { minutes: 15 },
    );
    const m: Machine = createMachine(ctx("everyday", p));
    m.start();
    for (let i = 0; i < 3; i++) expect(m.onAnswer("ok").step.generate).toContain("follow-up question");
    expect(m.onAnswer("ok").step.generate).toContain('"Do you like films?"');
  });
});

describe("correction policy", () => {
  const cfg = CFG.correction_policy;
  const fresh = { turnsSinceExplicit: 99, awaitingRetry: null };

  it("corrects explicitly only real errors at the minimum severity, and recasts the rest", () => {
    expect(decide([item({ severity: 2 })], fresh, cfg, "ielts_coach").kind).toBe("explicit");
    expect(decide([item({ severity: 1 })], fresh, cfg, "ielts_coach").kind).toBe("recast");
    expect(decide([item()], { ...fresh, turnsSinceExplicit: 1 }, cfg, "ielts_coach").kind).toBe("recast");
    expect(decide([item()], fresh, { ...cfg, strictness: 0 }, "ielts_coach").kind).toBe("recast");
  });

  it("never corrects a standard variety form, and recasts style only in interview and IELTS coaching", () => {
    expect(decide([item({ kind: "variety" })], fresh, cfg, "everyday").kind).toBe("none");
    expect(decide([item({ kind: "style" })], fresh, cfg, "everyday").kind).toBe("none");
    expect(decide([item({ kind: "style" })], fresh, cfg, "interview").kind).toBe("recast");
  });

  it("prefers the targeted mistake", () => {
    const a = decide(
      [item({ severity: 3 }), item({ mistake_key: "article_missing", targeted: true, severity: 2 })],
      fresh,
      cfg,
      "everyday",
    );
    expect(a.kind !== "none" && a.item.mistake_key).toBe("article_missing");
  });

  it("reports what the reply did that the policy does not allow", () => {
    expect(afterReply([item({ kind: "variety", action: "recast" })], fresh, cfg, "everyday").violation).toBe(
      "corrected_variety",
    );
    expect(
      afterReply([item({ action: "explicit" })], { ...fresh, turnsSinceExplicit: 0 }, cfg, "everyday")
        .violation,
    ).toBe("explicit_not_allowed");
    expect(afterReply([item(), item()], fresh, cfg, "everyday").violation).toBe("more_than_one_correction");
    expect(afterReply([item({ action: "recast" })], fresh, cfg, "everyday").violation).toBeNull();
  });

  it("checks a retry loosely", () => {
    expect(retrySucceeded("Yesterday I went to the park", { said: "I goed", better: "I went" })).toBe(true);
    expect(retrySucceeded("I goed, I mean I went", { said: "I goed", better: "I went" })).toBe(false);
  });
});
