import type {
  EndReason,
  EventKind,
  LearnerCard,
  LessonPlan,
  Mode,
  PlannedQuestion,
  RuntimeConfig,
} from "../api/types.js";
import { afterReply, allowance, type FlaggedItem, type PolicyState, retrySucceeded } from "./policy.js";
import { aiNotice, cueCardText, isRepeatRequest, SCRIPT } from "./scripts.js";

/**
 * Session state machines (LLD "one engine, one machine per mode"). Code decides what happens next and
 * the LLM only says it: every step is either a fixed line (say), an instruction for the LLM's reply
 * (generate), or silence. Time is the lesson clock in milliseconds, which stops while the learner is
 * disconnected. Every transition is snapshotted so a restarted agent resumes at the same point.
 */

export interface UiState {
  state: string;
  part: 1 | 2 | 3 | null;
  cue: { text: string; points: string[] } | null;
  timer: { name: string; ms: number } | null;
}

export interface StepEvent {
  kind: EventKind;
  data?: Record<string, unknown>;
}

export interface Step {
  say?: string;
  generate?: string;
  silent?: boolean;
  end?: EndReason;
  timers?: { set?: Record<string, number>; clear?: string[] };
  events?: StepEvent[];
  ui?: UiState;
}

export interface AnswerMeta {
  question: PlannedQuestion | null;
  part: 1 | 2 | 3 | null;
  scoreable: boolean;
  /** Part 2 and placement long turns: hold the segment, the whole turn is saved when it ends. */
  collect?: boolean;
}

export interface MachineContext {
  mode: Mode;
  plan: LessonPlan;
  card: LearnerCard;
  cfg: RuntimeConfig;
  firstSession: boolean;
  now: () => number; // lesson clock, ms
}

export type Snapshot = Record<string, unknown>;

const MIN = 60_000;
const short = (q: PlannedQuestion | null) => (q ? q.text : "");

export abstract class Machine {
  state = "intro";
  /** Index of the current question in this machine's list. */
  qi = 0;
  answered = 0;
  partStart = 0;
  policy: PolicyState = { turnsSinceExplicit: 99, awaitingRetry: null };

  constructor(protected readonly c: MachineContext) {}

  abstract start(): Step;
  abstract onAnswer(text: string): { step: Step; meta: AnswerMeta };
  onTimer(_name: string): { step: Step; release?: AnswerMeta } {
    return { step: {} };
  }
  /** Learner started (true) or stopped (false) speaking; only the long turns care. */
  onSpeech(_speaking: boolean): Step | null {
    return null;
  }
  /** The reply finished; flagged items are what the tutor reported with flag_error. */
  afterReply(_flagged: FlaggedItem[]): { violation: string | null } {
    return { violation: null };
  }
  /** Tool calls from the LLM, validated by the agent and decided here. */
  onTool(_name: "next_question" | "start_drill" | "end_session"): string | undefined {
    return undefined;
  }
  abstract currentQuestion(): PlannedQuestion | null;
  abstract questions(): PlannedQuestion[];

  /** Where to pick up after an agent restart: an apology, then the current question again. */
  resume(): Step {
    const q = this.currentQuestion();
    const opening = SCRIPT.resume(q?.topic ?? null);
    if (this.isLongTurn()) return { say: `${opening} Please carry on.`, ui: this.ui() };
    if (this.usesLlm()) {
      return { generate: `${opening} Then ask again, word for word: "${short(q)}"`, ui: this.ui() };
    }
    return { say: q ? `${opening} ${q.text}` : opening, ui: this.ui() };
  }

  isLongTurn(): boolean {
    return this.state === "p2_long_turn" || this.state === "short_long_turn";
  }
  usesLlm(): boolean {
    return this.c.mode !== "ielts_mock" && this.c.mode !== "placement";
  }
  ui(timer: UiState["timer"] = null): UiState {
    return { state: this.state, part: this.part(), cue: null, timer };
  }
  part(): 1 | 2 | 3 | null {
    return null;
  }

  snapshot(): Snapshot {
    return {
      v: 1,
      mode: this.c.mode,
      state: this.state,
      qi: this.qi,
      answered: this.answered,
      part_elapsed_ms: Math.max(0, this.c.now() - this.partStart),
      policy: this.policy,
      ...this.extra(),
    };
  }
  protected extra(): Snapshot {
    return {};
  }
  restore(s: Snapshot): void {
    this.state = String(s.state ?? this.state);
    this.qi = Number(s.qi ?? 0);
    this.answered = Number(s.answered ?? 0);
    this.partStart = this.c.now() - Number(s.part_elapsed_ms ?? 0);
    const p = s.policy as PolicyState | undefined;
    if (p && typeof p.turnsSinceExplicit === "number") this.policy = p;
    this.restoreExtra(s);
  }
  protected restoreExtra(_s: Snapshot): void {}

  protected enter(state: string): void {
    this.state = state;
  }
  protected newPart(state: string): void {
    this.state = state;
    this.answered = 0;
    this.partStart = this.c.now();
  }
  protected partMs(): number {
    return this.c.now() - this.partStart;
  }
}

// IELTS mock: the examiner's script. Never corrects, never chats.
export class IeltsMockMachine extends Machine {
  private readonly p1: PlannedQuestion[];
  private readonly p2: PlannedQuestion | null;
  private readonly p3: PlannedQuestion[];
  private followups = 0;
  static readonly P1_CAP_MS = 5 * MIN;
  static readonly P3_CAP_MS = 5 * MIN;
  static readonly PREP_MS = 60_000;
  static readonly LONG_TURN_MS = 120_000;
  static readonly LONG_TURN_MIN_MS = 60_000;
  static readonly SILENCE_MS = 10_000;
  private longStart = 0;

  constructor(c: MachineContext) {
    super(c);
    this.p1 = c.plan.questions.filter((q) => q.part === 1);
    this.p2 = c.plan.questions.find((q) => q.part === 2) ?? null;
    this.p3 = c.plan.questions.filter((q) => q.part === 3);
  }

  questions() {
    return [...this.p1, ...(this.p2 ? [this.p2] : []), ...this.p3];
  }
  override part(): 1 | 2 | 3 | null {
    return this.state.startsWith("p1")
      ? 1
      : this.state.startsWith("p2")
        ? 2
        : this.state.startsWith("p3")
          ? 3
          : null;
  }
  currentQuestion(): PlannedQuestion | null {
    if (this.state === "p1_q") return this.p1[this.qi] ?? null;
    if (this.state.startsWith("p2")) return this.p2;
    if (this.state === "p3_q") return this.p3[this.qi] ?? null;
    return null;
  }

  start(): Step {
    this.newPart("p1_q");
    this.qi = 0;
    const q = this.p1[0];
    if (!q) return this.toPart2(SCRIPT.mockIntro(this.c.card, this.c.firstSession));
    return {
      say: `${SCRIPT.mockIntro(this.c.card, this.c.firstSession)} ${SCRIPT.newTopic(q.topic)} ${q.text}`,
      events: [
        { kind: "part_changed", data: { part: 1 } },
        { kind: "next_question", data: { question_id: q.id } },
      ],
      ui: this.ui(),
    };
  }

  onAnswer(text: string): { step: Step; meta: AnswerMeta } {
    const q = this.currentQuestion();
    switch (this.state) {
      case "p1_q":
      case "p3_q": {
        const meta: AnswerMeta = { question: q, part: this.part(), scoreable: true };
        if (q && isRepeatRequest(text))
          return { step: { say: SCRIPT.repeat(q.text) }, meta: { ...meta, scoreable: false } };
        this.answered++;
        return { step: this.state === "p1_q" ? this.nextP1() : this.nextP3(), meta };
      }
      case "p2_prep":
        return { step: { silent: true }, meta: { question: q, part: 2, scoreable: false } };
      case "p2_long_turn":
        return { step: { silent: true }, meta: { question: q, part: 2, scoreable: true, collect: true } };
      case "p2_followup": {
        const meta: AnswerMeta = { question: q, part: 2, scoreable: true };
        this.followups++;
        if (this.followups < 1) return { step: this.followupStep(), meta };
        return { step: this.toPart3(), meta };
      }
      default:
        return { step: { silent: true }, meta: { question: null, part: null, scoreable: false } };
    }
  }

  private nextP1(): Step {
    const prev = this.p1[this.qi];
    this.qi++;
    const q = this.p1[this.qi];
    if (!q || this.partMs() >= IeltsMockMachine.P1_CAP_MS) return this.toPart2();
    const lead = prev && prev.topic !== q.topic ? `${SCRIPT.newTopic(q.topic)} ` : "";
    return {
      say: `${lead}${q.text}`,
      events: [{ kind: "next_question", data: { question_id: q.id } }],
      ui: this.ui(),
    };
  }

  private toPart2(prefix = ""): Step {
    if (!this.p2) return this.toPart3(prefix);
    this.newPart("p2_prep");
    const cue = { text: this.p2.text, points: this.p2.cue ?? [] };
    return {
      say: `${prefix ? `${prefix} ` : ""}${SCRIPT.p2Intro} ${cueCardText(this.p2)}`,
      timers: { set: { p2_prep_done: IeltsMockMachine.PREP_MS } },
      events: [
        { kind: "part_changed", data: { part: 2 } },
        { kind: "next_question", data: { question_id: this.p2.id } },
      ],
      ui: { ...this.ui({ name: "prep", ms: IeltsMockMachine.PREP_MS }), cue },
    };
  }

  override onTimer(name: string): { step: Step; release?: AnswerMeta } {
    if (name === "p2_prep_done" && this.state === "p2_prep") {
      this.enter("p2_long_turn");
      this.longStart = this.c.now();
      const cue = this.p2 ? { text: this.p2.text, points: this.p2.cue ?? [] } : null;
      return {
        step: {
          say: SCRIPT.p2Start,
          timers: { set: { p2_turn_done: IeltsMockMachine.LONG_TURN_MS } },
          events: [{ kind: "state" }],
          ui: { ...this.ui({ name: "long_turn", ms: IeltsMockMachine.LONG_TURN_MS }), cue },
        },
      };
    }
    if ((name === "p2_turn_done" || name === "p2_silence") && this.state === "p2_long_turn") {
      this.enter("p2_followup");
      this.followups = 0;
      const release: AnswerMeta = { question: this.p2, part: 2, scoreable: true };
      const f = this.followupStep();
      return {
        release,
        step: {
          ...f,
          generate: `Say "${SCRIPT.p2Stop}" and then ${f.generate}`,
          timers: { clear: ["p2_turn_done", "p2_silence"] },
        },
      };
    }
    return { step: {} };
  }

  /** Part 2 ends after the 120 s timer, or after 10 s of silence once 60 s have passed. */
  override onSpeech(speaking: boolean): Step | null {
    if (this.state !== "p2_long_turn") return null;
    if (speaking) return { timers: { clear: ["p2_silence"] } };
    const elapsed = this.c.now() - this.longStart;
    const wait = Math.max(
      IeltsMockMachine.SILENCE_MS,
      IeltsMockMachine.LONG_TURN_MIN_MS + IeltsMockMachine.SILENCE_MS - elapsed,
    );
    return { timers: { set: { p2_silence: wait } } };
  }

  private followupStep(): Step {
    return {
      generate:
        "ask the candidate one short rounding-off question (under 15 words) about what they just said in their talk. " +
        "Give no feedback, opinion or praise, as an IELTS examiner would.",
      ui: this.ui(),
    };
  }

  private toPart3(prefix = ""): Step {
    this.newPart("p3_q");
    this.qi = 0;
    const q = this.p3[0];
    if (!q) return this.closing(prefix);
    const topic = this.p2?.topic ?? q.topic;
    return {
      say: `${prefix ? `${prefix} ` : ""}${SCRIPT.p3Intro(topic)} ${q.text}`,
      events: [
        { kind: "part_changed", data: { part: 3 } },
        { kind: "next_question", data: { question_id: q.id } },
      ],
      ui: this.ui(),
    };
  }

  private nextP3(): Step {
    this.qi++;
    const q = this.p3[this.qi];
    if (!q || this.partMs() >= IeltsMockMachine.P3_CAP_MS) return this.closing();
    return { say: q.text, events: [{ kind: "next_question", data: { question_id: q.id } }], ui: this.ui() };
  }

  private closing(prefix = ""): Step {
    this.enter("done");
    return {
      say: `${prefix ? `${prefix} ` : ""}${SCRIPT.mockClosing}`,
      end: "completed",
      events: [{ kind: "state" }],
      ui: this.ui(),
    };
  }

  protected override extra(): Snapshot {
    return {
      followups: this.followups,
      long_elapsed_ms: this.state === "p2_long_turn" ? this.c.now() - this.longStart : 0,
    };
  }
  protected override restoreExtra(s: Snapshot): void {
    this.followups = Number(s.followups ?? 0);
    this.longStart = this.c.now() - Number(s.long_elapsed_ms ?? 0);
  }
}

// Placement: three short questions, then a one-minute long turn. Fixed, no LLM.
export class PlacementMachine extends Machine {
  private readonly shortQs: PlannedQuestion[];
  private readonly longQ: PlannedQuestion | null;
  static readonly PREP_MS = 15_000;
  static readonly LONG_TURN_MS = 60_000;

  constructor(c: MachineContext) {
    super(c);
    this.longQ = c.plan.questions.find((q) => (q.cue?.length ?? 0) > 0) ?? null;
    this.shortQs = c.plan.questions.filter((q) => q !== this.longQ).slice(0, 3);
  }
  questions() {
    return [...this.shortQs, ...(this.longQ ? [this.longQ] : [])];
  }
  currentQuestion(): PlannedQuestion | null {
    return this.state === "p1_q" ? (this.shortQs[this.qi] ?? null) : this.longQ;
  }
  start(): Step {
    this.newPart("p1_q");
    const q = this.shortQs[0];
    const intro = SCRIPT.placementIntro(this.c.card, this.c.firstSession);
    if (!q) return this.toLong(intro);
    return {
      say: `${intro} ${q.text}`,
      events: [{ kind: "next_question", data: { question_id: q.id } }],
      ui: this.ui(),
    };
  }
  onAnswer(text: string): { step: Step; meta: AnswerMeta } {
    const q = this.currentQuestion();
    if (this.state === "p1_q") {
      const meta: AnswerMeta = { question: q, part: null, scoreable: true };
      if (q && isRepeatRequest(text))
        return { step: { say: SCRIPT.repeat(q.text) }, meta: { ...meta, scoreable: false } };
      this.qi++;
      const next = this.shortQs[this.qi];
      if (!next) return { step: this.toLong(), meta };
      return {
        step: {
          say: next.text,
          events: [{ kind: "next_question", data: { question_id: next.id } }],
          ui: this.ui(),
        },
        meta,
      };
    }
    if (this.state === "short_long_turn")
      return { step: { silent: true }, meta: { question: q, part: null, scoreable: true, collect: true } };
    return { step: { silent: true }, meta: { question: q, part: null, scoreable: false } };
  }
  private toLong(prefix = ""): Step {
    if (!this.longQ) return this.done(prefix);
    this.newPart("prep");
    return {
      say: `${prefix ? `${prefix} ` : ""}${SCRIPT.placementLongTurnIntro} ${cueCardText(this.longQ)}`,
      timers: { set: { pl_prep_done: PlacementMachine.PREP_MS } },
      events: [{ kind: "next_question", data: { question_id: this.longQ.id } }],
      ui: {
        ...this.ui({ name: "prep", ms: PlacementMachine.PREP_MS }),
        cue: { text: this.longQ.text, points: this.longQ.cue ?? [] },
      },
    };
  }
  override onTimer(name: string): { step: Step; release?: AnswerMeta } {
    if (name === "pl_prep_done" && this.state === "prep") {
      this.enter("short_long_turn");
      return {
        step: {
          say: SCRIPT.placementLongTurnStart,
          timers: { set: { pl_turn_done: PlacementMachine.LONG_TURN_MS } },
          events: [{ kind: "state" }],
          ui: this.ui({ name: "long_turn", ms: PlacementMachine.LONG_TURN_MS }),
        },
      };
    }
    if (name === "pl_turn_done" && this.state === "short_long_turn") {
      return { release: { question: this.longQ, part: null, scoreable: true }, step: this.done() };
    }
    return { step: {} };
  }
  private done(prefix = ""): Step {
    this.enter("done");
    return {
      say: `${prefix ? `${prefix} ` : ""}${SCRIPT.placementClosing}`,
      end: "completed",
      events: [{ kind: "state" }],
      ui: this.ui(),
    };
  }
}

/** Shared by the LLM-led modes: the correction allowance written into each turn instruction. */
function correctionLine(m: Machine, c: MachineContext): string {
  return correctionInstruction(m.policy, c.cfg, c.mode);
}

/** The correction line for a policy state; the offline gate builds replies with the same words. */
export function correctionInstruction(policy: PolicyState, cfg: RuntimeConfig, mode: Mode): string {
  const c = { cfg, mode };
  const a = allowance(policy, cfg.correction_policy, mode);
  const styleOk = c.mode === "interview" || c.mode === "ielts_coach";
  const kinds = styleOk ? "a real error, or a style point as a recast" : "a real error";
  if (a === "explicit") {
    return (
      `Corrections: you may correct at most one thing, and only ${kinds}. If it is a real error of severity ` +
      `${c.cfg.correction_policy.explicit_min_severity} or more, correct it explicitly in one short sentence` +
      // Only the coach waits for a retry; interviews and conversation keep flowing after the correction.
      (c.mode === "ielts_coach"
        ? " and ask them to say that sentence again, then stop and wait."
        : ", then carry on.") +
      " Otherwise recast it naturally in your reply. Never correct a form that is standard in a major variety of English."
    );
  }
  if (a === "recast") {
    return `Corrections: at most one, and only ${kinds}, as a natural recast inside your reply; no explicit correction this turn. Never correct a form that is standard in a major variety of English.`;
  }
  return "Corrections: none this turn.";
}

/** Review drills from the plan, then a short warm closing generated by the LLM. */
abstract class LlmMachine extends Machine {
  drill = 0;
  retries = 0;
  /** Lesson time reserved for the review drill at the end. */
  protected drillReserveMs(): number {
    return this.c.plan.review_items.length > 0 ? 90_000 : 0;
  }
  protected budgetLeftMs(): number {
    return this.c.plan.minutes * MIN - this.c.now();
  }
  protected toDrillOrClose(lead: string): Step {
    const item = this.c.plan.review_items[0];
    if (item) {
      this.enter("review_drill");
      this.drill = 0;
      return {
        generate: `${lead} Then move to a quick review of earlier mistakes: ${item.prompt} Ask them to say it correctly.`,
        events: [{ kind: "start_drill", data: { mistake_key: item.mistake_key } }],
        ui: this.ui(),
      };
    }
    return this.closing(lead);
  }
  /**
   * Judges the answer to the current review item when the plan carries its corrected form,
   * so the server can rate the spaced-review card from what was actually said.
   */
  protected drillResult(text: string): StepEvent[] {
    const done = this.c.plan.review_items[this.drill];
    if (!done?.better) return [];
    const ok = retrySucceeded(text, { said: done.said ?? "", better: done.better });
    return [
      {
        kind: "drill_result",
        data: { mistake_key: done.mistake_key, ok, said: done.said ?? "", better: done.better },
      },
    ];
  }
  protected drillAnswer(text: string): Step {
    const result = this.drillResult(text);
    this.drill++;
    const item = this.c.plan.review_items[this.drill];
    if (item) {
      return {
        generate: `Say in one sentence whether they got the review item right, modelling it if not. Then the next review item: ${item.prompt}`,
        events: [...result, { kind: "start_drill", data: { mistake_key: item.mistake_key } }],
        ui: this.ui(),
      };
    }
    const step = this.closing("Say in one sentence whether they got the last review item right.");
    return { ...step, events: [...result, ...(step.events ?? [])] };
  }
  protected closing(lead = ""): Step {
    this.enter("closing");
    return {
      generate:
        `${lead} Then close the session warmly in two short sentences: one thing they did well today and one thing to practise. ` +
        "Say goodbye. Ask no question.",
      end: "completed",
      events: [{ kind: "state" }],
      ui: this.ui(),
    };
  }
  override onTool(name: "next_question" | "start_drill" | "end_session"): string | undefined {
    if (name === "end_session" && this.state !== "closing") {
      // The learner asked to stop: the tutor's goodbye was this reply; the agent ends after it.
      this.enter("closing");
      return undefined;
    }
    return undefined;
  }
  protected override extra(): Snapshot {
    return { drill: this.drill, retries: this.retries };
  }
  protected override restoreExtra(s: Snapshot): void {
    this.drill = Number(s.drill ?? 0);
    this.retries = Number(s.retries ?? 0);
  }
}

// IELTS coach: ask, answer, short feedback with at most one correction, optional retry, next question.
export class CoachMachine extends LlmMachine {
  private pendingAdvance = false;
  questions() {
    return this.c.plan.questions;
  }
  currentQuestion(): PlannedQuestion | null {
    return this.c.plan.questions[this.qi] ?? null;
  }
  start(): Step {
    this.newPart("ask");
    const q = this.currentQuestion();
    return {
      generate:
        `Greet the learner${this.c.card.name ? ` by name (${this.c.card.name})` : ""} and say: "${aiNotice(this.c.firstSession)}" ` +
        `Then say today's plan in one sentence: "${this.c.plan.intro_line}" Then ask, word for word: "${q ? this.askText(q) : ""}"`,
      events: q ? [{ kind: "next_question", data: { question_id: q.id } }] : [],
      ui: this.ui(),
    };
  }
  private askText(q: PlannedQuestion): string {
    return q.part === 2 ? `${cueCardText(q)} Take a moment to think, then talk for about a minute.` : q.text;
  }
  onAnswer(text: string): { step: Step; meta: AnswerMeta } {
    const q = this.currentQuestion();
    const meta: AnswerMeta = { question: q, part: q?.part ?? null, scoreable: true };
    if (this.state === "review_drill")
      return { step: this.drillAnswer(text), meta: { ...meta, question: null, scoreable: false } };
    if (this.state === "closing") return { step: { silent: true }, meta: { ...meta, scoreable: false } };
    if (q && isRepeatRequest(text)) {
      return {
        step: { generate: `Repeat the question, word for word: "${this.askText(q)}"` },
        meta: { ...meta, scoreable: false },
      };
    }
    const fb = correctionLine(this, this.c);
    if (this.policy.awaitingRetry) {
      const retry = this.policy.awaitingRetry;
      const ok = retrySucceeded(text, retry);
      this.retries++;
      if (!ok && this.retries < 2) {
        return {
          step: {
            generate: `They tried again but still said it the old way. Model "${retry.better}" once more, kindly, and ask them to try once more. Then stop and wait.`,
          },
          meta: { ...meta, scoreable: false },
        };
      }
      const praise = ok ? "Praise the corrected sentence in a few words." : "Accept it kindly and move on.";
      this.policy = { ...this.policy, awaitingRetry: null };
      this.retries = 0;
      this.pendingAdvance = false;
      const step = this.advance(praise);
      const result: StepEvent = {
        kind: "retry_result",
        data: { mistake_key: retry.mistake_key, ok, said: retry.said, better: retry.better },
      };
      return {
        step: { ...step, events: [result, ...(step.events ?? [])] },
        meta: { ...meta, scoreable: false },
      };
    }
    // The reply gives feedback and either asks for a retry (explicit correction) or the next question;
    // afterReply() learns which from the tutor's flag_error report and moves on accordingly.
    this.pendingAdvance = true;
    const next = this.c.plan.questions[this.qi + 1];
    const out = this.budgetLeftMs() - this.drillReserveMs() < 45_000 || !next;
    if (out) {
      this.pendingAdvance = false;
      this.qi++;
      return {
        step: this.toDrillOrClose(`Give one short sentence of feedback on their answer. ${fb}`),
        meta,
      };
    }
    return {
      step: {
        generate: `Give one or two short sentences of feedback on their answer (content first, then language). ${fb} If you did not ask for a retry, ask the next question, word for word: "${this.askText(next)}"`,
        ui: this.ui(),
      },
      meta,
    };
  }
  override afterReply(flagged: FlaggedItem[]): { violation: string | null } {
    const r = afterReply(flagged, this.policy, this.c.cfg.correction_policy, this.c.mode);
    this.policy = r.state;
    if (this.pendingAdvance && !r.explicit) this.qi++;
    if (r.explicit) this.retries = 0;
    this.pendingAdvance = false;
    return { violation: r.violation };
  }
  private advance(lead: string): Step {
    this.qi++;
    const q = this.currentQuestion();
    if (!q || this.budgetLeftMs() - this.drillReserveMs() < 45_000) return this.toDrillOrClose(lead);
    return {
      generate: `${lead} Then ask the next question, word for word: "${this.askText(q)}"`,
      events: [{ kind: "next_question", data: { question_id: q.id } }],
      ui: this.ui(),
    };
  }
  protected override extra(): Snapshot {
    return { ...super.extra(), pending_advance: this.pendingAdvance };
  }
  protected override restoreExtra(s: Snapshot): void {
    super.restoreExtra(s);
    this.pendingAdvance = Boolean(s.pending_advance);
  }
}

/** A cheap STAR completeness check: does a behavioural answer say what happened and how it ended? */
export function starGap(text: string): "detail" | "action" | "result" | null {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (words < 25) return "detail";
  const t = text.toLowerCase();
  const action =
    /\b(i (decided|did|made|built|talked|spoke|asked|organi[sz]ed|led|created|took|started|worked|set up|wrote|called|helped)|my approach|so i)\b/.test(
      t,
    );
  const result =
    /\b(result|in the end|finally|eventually|outcome|we (managed|delivered|finished|won|saved|improved)|it (worked|helped)|learn(ed|t)|achieved|increase|reduc|percent|%)\b/.test(
      t,
    );
  if (!action) return "action";
  if (!result) return "result";
  return null;
}

// Interview practice: warm-up, questions with at most one probe each, the candidate's questions, summary.
export class InterviewMachine extends LlmMachine {
  private probed = false;
  questions() {
    return this.c.plan.questions;
  }
  currentQuestion(): PlannedQuestion | null {
    return this.c.plan.questions[this.qi] ?? null;
  }
  start(): Step {
    this.newPart("warmup");
    return {
      generate: `Greet the learner as a friendly interviewer. Say: "${aiNotice(this.c.firstSession)}" Explain in one sentence that this is a practice job interview. Then ask one easy warm-up question, such as how their day is going.`,
      ui: this.ui(),
    };
  }
  onAnswer(text: string): { step: Step; meta: AnswerMeta } {
    const q = this.currentQuestion();
    const fb = correctionLine(this, this.c);
    switch (this.state) {
      case "warmup": {
        this.newPart("question");
        this.qi = 0;
        const first = this.currentQuestion();
        if (!first)
          return { step: this.toCandidate(), meta: { question: null, part: null, scoreable: false } };
        return {
          step: {
            generate: `Reply briefly to what they said, then start the interview with, word for word: "${first.text}"`,
            events: [{ kind: "next_question", data: { question_id: first.id } }],
            ui: this.ui(),
          },
          meta: { question: null, part: null, scoreable: false },
        };
      }
      case "question": {
        const meta: AnswerMeta = { question: q, part: null, scoreable: true };
        if (q && isRepeatRequest(text))
          return {
            step: { generate: `Repeat the question, word for word: "${q.text}"` },
            meta: { ...meta, scoreable: false },
          };
        const gap = starGap(text);
        if (gap && !this.probed) {
          this.probed = true;
          const ask =
            gap === "detail"
              ? "ask for a specific example with more detail"
              : gap === "action"
                ? "ask what they personally did"
                : "ask how it turned out and what they learned";
          return {
            step: {
              generate: `Acknowledge their answer in a few words without judging it. ${fb} Then ${ask}, in one short question.`,
              ui: this.ui(),
            },
            meta,
          };
        }
        this.probed = false;
        this.qi++;
        const next = this.currentQuestion();
        if (!next || this.budgetLeftMs() < 3 * MIN)
          return { step: this.toCandidate(`Acknowledge their answer in a few words. ${fb}`), meta };
        return {
          step: {
            generate: `Acknowledge their answer in a few words, as an interviewer would. ${fb} Then ask, word for word: "${next.text}"`,
            events: [{ kind: "next_question", data: { question_id: next.id } }],
            ui: this.ui(),
          },
          meta,
        };
      }
      case "candidate_questions":
        this.enter("feedback_summary");
        return {
          step: {
            generate:
              "Answer their question briefly and plausibly as the interviewer, or thank them if they had none. Then step out of the interviewer role and give feedback in three short sentences: what worked, one thing to improve in how they structure answers, and one language point. Say goodbye.",
            end: "completed",
            events: [{ kind: "state" }],
            ui: this.ui(),
          },
          meta: { question: null, part: null, scoreable: false },
        };
      default:
        return { step: { silent: true }, meta: { question: null, part: null, scoreable: false } };
    }
  }
  private toCandidate(lead = ""): Step {
    this.enter("candidate_questions");
    return {
      generate: `${lead} Then ask whether they have any questions for you about the role or the company.`,
      events: [{ kind: "state" }],
      ui: this.ui(),
    };
  }
  override afterReply(flagged: FlaggedItem[]): { violation: string | null } {
    const r = afterReply(flagged, this.policy, this.c.cfg.correction_policy, this.c.mode);
    this.policy = { ...r.state, awaitingRetry: null }; // interviews never stop for a retry
    return { violation: r.violation };
  }
  protected override extra(): Snapshot {
    return { ...super.extra(), probed: this.probed };
  }
  protected override restoreExtra(s: Snapshot): void {
    super.restoreExtra(s);
    this.probed = Boolean(s.probed);
  }
}

// Everyday conversation: free chat around the plan's topics, then review drills and a closing.
export class EverydayMachine extends LlmMachine {
  turns = 0;
  static readonly TURNS_PER_TOPIC = 4;
  questions() {
    return this.c.plan.questions;
  }
  currentQuestion(): PlannedQuestion | null {
    return this.c.plan.questions[this.qi] ?? null;
  }
  start(): Step {
    this.newPart("chat");
    const q = this.currentQuestion();
    return {
      generate: `Greet the learner warmly. Say: "${aiNotice(this.c.firstSession)}" Then say: "${this.c.plan.intro_line}" Then start chatting with: "${short(q)}"`,
      events: q ? [{ kind: "next_question", data: { question_id: q.id } }] : [],
      ui: this.ui(),
    };
  }
  onAnswer(text: string): { step: Step; meta: AnswerMeta } {
    const q = this.currentQuestion();
    const meta: AnswerMeta = { question: q, part: null, scoreable: true };
    if (this.state === "review_drill")
      return { step: this.drillAnswer(text), meta: { ...meta, question: null, scoreable: false } };
    if (this.state !== "chat") return { step: { silent: true }, meta: { ...meta, scoreable: false } };
    this.turns++;
    const fb = correctionLine(this, this.c);
    if (this.budgetLeftMs() - this.drillReserveMs() < 45_000)
      return { step: this.toDrillOrClose(`Reply naturally in one sentence. ${fb}`), meta };
    if (this.turns % EverydayMachine.TURNS_PER_TOPIC === 0 && this.c.plan.questions[this.qi + 1]) {
      this.qi++;
      const next = this.currentQuestion()!;
      return {
        step: {
          generate: `Reply naturally in one sentence. ${fb} Then move the conversation on with: "${next.text}"`,
          events: [{ kind: "next_question", data: { question_id: next.id } }],
          ui: this.ui(),
        },
        meta,
      };
    }
    const objectives = this.c.plan.objectives.length
      ? ` Keep today's goals in mind: ${this.c.plan.objectives.join("; ")}.`
      : "";
    return {
      step: {
        generate: `Reply naturally and briefly, as a friendly conversation partner, then ask one open follow-up question. ${fb}${objectives}`,
        ui: this.ui(),
      },
      meta,
    };
  }
  override afterReply(flagged: FlaggedItem[]): { violation: string | null } {
    const r = afterReply(flagged, this.policy, this.c.cfg.correction_policy, this.c.mode);
    this.policy = { ...r.state, awaitingRetry: null };
    return { violation: r.violation };
  }
  protected override extra(): Snapshot {
    return { ...super.extra(), turns: this.turns };
  }
  protected override restoreExtra(s: Snapshot): void {
    super.restoreExtra(s);
    this.turns = Number(s.turns ?? 0);
  }
}

export function createMachine(c: MachineContext): Machine {
  switch (c.mode) {
    case "ielts_mock":
      return new IeltsMockMachine(c);
    case "placement":
      return new PlacementMachine(c);
    case "ielts_coach":
      return new CoachMachine(c);
    case "interview":
      return new InterviewMachine(c);
    case "everyday":
      return new EverydayMachine(c);
  }
}
