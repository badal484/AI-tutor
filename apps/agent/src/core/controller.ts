import { SessionClosedError, SupersededError, type TutorApi } from "../api/client.js";
import type { Bootstrap, EndReason, EventKind, TurnIn } from "../api/types.js";
import type { TurnWriter } from "../api/writer.js";
import { BillableClock } from "./clock.js";
import type { UsageMeter } from "./usage.js";
import {
  createMachine,
  type AnswerMeta,
  type Machine,
  type MachineContext,
  type Step,
  type UiState,
} from "./fsm.js";
import { LatencyTracker } from "./latency.js";
import type { FlaggedItem } from "./policy.js";
import { buildInstructions, summaryPrompt } from "./prompt.js";
import { encodeTurn, type TurnRecorder } from "./recorder.js";
import { SCRIPT } from "./scripts.js";
import { Timers, type Scheduler } from "./timers.js";
import { FlagErrorSchema } from "./tools.js";
import type { TurnTrace } from "../tracing.js";

/** What the controller needs from the voice layer (LiveKit in production, a fake in tests). */
export interface Voice {
  /** Speaks a fixed line (no LLM). Resolves when it has been played or interrupted. */
  say(text: string, opts: { interruptible: boolean }): Promise<void>;
  /** Replaces the LLM's instructions; the next generated reply uses them. */
  setInstructions(text: string): Promise<void>;
  /** Generates a reply now (after a timer or on resume, not after a learner turn, which the pipeline answers). */
  generate(): Promise<void>;
  /** Tells the app what to show: the part, the cue card, a countdown. */
  publishUi(ui: UiState & { timer_ends_at: number | null }): void;
  /** Leaves the room and stops the voice pipeline. */
  close(): Promise<void>;
}

export interface Summarizer {
  summarize(prompt: string): Promise<string>;
}

/** A learner who starts again within this long of stopping had only paused (LLD tutor_turn_cutoff_total). */
export const CUTOFF_GAP_MS = 1500;

export interface ControllerDeps {
  api: TutorApi;
  writer: TurnWriter;
  voice: Voice;
  recorder: TurnRecorder;
  scheduler: Scheduler;
  summarizer?: Summarizer;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
  /** Encode turns as Opus in WebM (needs ffmpeg); WAV otherwise. */
  opus?: boolean;
  heartbeatMs?: number;
  reconnectWindowMs?: number;
  /** The lesson's trace: a span per tutor turn with its hop latencies (optional). */
  trace?: TurnTrace;
  /** What the lesson's provider calls used, sent with heartbeats and the end (optional). */
  usage?: UsageMeter;
}

interface Segment {
  text: string;
  startMs: number;
  endMs: number;
}

export type ReplyKind = "llm" | "none";

/**
 * Runs one live session: the state machine, turn saving, billing heartbeats, reconnects and the end.
 * It knows nothing about LiveKit: the adapter feeds it learner turns, tutor turns, speech starts and
 * stops, and participant events, and gives it a Voice to speak through.
 */
export class SessionController {
  readonly clock: BillableClock;
  private machine!: Machine;
  private ctx!: MachineContext;
  private readonly timers: Timers;
  private readonly latency = new LatencyTracker();
  private nextIdx = 0;
  private fsmSeq = 0;
  private hbSeq = 0;
  private lastSnapshot = "";
  private instructions = "";
  private currentInstruction: string | null = null;
  private summary: string | null = null;
  private studentTurns = 0;
  private recent: { speaker: string; text: string }[] = [];
  private flagged: FlaggedItem[] = [];
  private collected: Segment[] = [];
  private collectedMeta: AnswerMeta | null = null;
  private speechStart: number | null = null;
  private speechEnd: number | null = null;
  /** When the learner last stopped talking, and how long they paused before they last started again. */
  private lastQuietAt: number | null = null;
  private lastResumeGapMs: number | null = null;
  private pendingEnd: EndReason | null = null;
  private notice: string | null = null;
  private warned = false;
  private finished: Promise<void> | null = null;
  private pausedTimers: Record<string, number> = {};
  private startedAtWall = 0;
  private b!: Bootstrap;
  endReason: EndReason | null = null;

  constructor(private readonly d: ControllerDeps) {
    this.timers = new Timers(d.scheduler);
    this.clock = new BillableClock(0, () => d.scheduler.now());
  }

  get state(): string {
    return this.machine?.state ?? "init";
  }
  get done(): boolean {
    return this.finished !== null;
  }

  /** Lesson time in ms: billable time, which stops while the learner is disconnected. */
  private lessonMs = () => this.clock.billableS() * 1000;

  async start(b: Bootstrap): Promise<void> {
    this.b = b;
    (this as { clock: BillableClock }).clock = new BillableClock(b.billable_s, () => this.d.scheduler.now());
    this.clock.start();
    this.startedAtWall = this.d.scheduler.now() - b.billable_s * 1000;
    this.nextIdx = b.resume_idx;
    this.fsmSeq = b.fsm_seq;
    this.hbSeq = b.hb_seq;
    this.recent = b.recent_turns.map((t) => ({ speaker: t.speaker, text: t.text }));
    this.ctx = {
      mode: b.mode,
      plan: b.plan,
      card: b.learner_card,
      cfg: b.runtime_config,
      firstSession: b.first_session,
      now: this.lessonMs,
    };
    this.machine = createMachine(this.ctx);
    const resuming = typeof b.fsm_state.state === "string" && b.fsm_state.state !== "intro";
    let step: Step;
    if (resuming) {
      this.machine.restore(b.fsm_state);
      this.lastSnapshot = JSON.stringify(this.machine.snapshot());
      step = this.machine.resume();
      const t = (b.fsm_state.timers ?? {}) as Record<string, number>;
      step = { ...step, timers: { set: { ...t, ...(step.timers?.set ?? {}) }, clear: step.timers?.clear } };
    } else {
      step = this.machine.start();
    }
    this.scheduleHeartbeat();
    await this.run(step, { fromPipeline: false });
  }

  // ---- Learner side ------------------------------------------------------------------------------------

  /** VAD/user state: the learner started or stopped speaking (wall-clock ms). */
  onUserSpeech(speaking: boolean, atMs: number): void {
    if (this.done) return;
    if (speaking) {
      if (this.speechStart === null) this.speechStart = atMs;
      if (this.lastQuietAt !== null) this.lastResumeGapMs = atMs - this.lastQuietAt;
    } else {
      this.speechEnd = atMs;
      this.lastQuietAt = atMs;
    }
    const step = this.machine.onSpeech(speaking);
    if (step) void this.run(step, { fromPipeline: false });
  }

  /**
   * An interim transcript: prepare the instruction the reply would get if the turn ended now, so the
   * eager (preemptive) draft is generated with it and survives the end of turn.
   */
  async prepare(partialText: string): Promise<void> {
    if (this.done || !this.machine.usesLlm() || this.machine.isLongTurn()) return;
    const probe = createMachine(this.ctx);
    probe.restore(this.machine.snapshot());
    const { step } = probe.onAnswer(partialText);
    if (step.generate) await this.applyInstruction(this.withNotice(step).generate!);
  }

  /** A committed learner turn. Returns whether the voice pipeline should generate the reply. */
  async onStudentTurn(text: string): Promise<ReplyKind> {
    if (this.done) return "none";
    const startMs = this.speechStart ?? this.d.scheduler.now() - 1000;
    const endMs = this.speechEnd && this.speechEnd >= startMs ? this.speechEnd : this.d.scheduler.now();
    this.speechStart = null;
    this.speechEnd = null;
    this.flagged = [];
    const { step, meta } = this.machine.onAnswer(text);
    if (meta.collect) {
      this.collected.push({ text, startMs, endMs });
      this.collectedMeta = meta;
    } else {
      // Encoding the audio must not delay the reply, so the save runs alongside it.
      this.track(this.saveStudent([{ text, startMs, endMs }], meta));
    }
    this.studentTurns++;
    this.recent.push({ speaker: "student", text });
    this.maybeSummarize();
    return this.run(step, { fromPipeline: true });
  }

  // ---- Tutor side ------------------------------------------------------------------------------------

  /** The LLM reported a language point (flag_error). Invalid calls are dropped, never executed. */
  onFlagError(args: unknown): void {
    const r = FlagErrorSchema.safeParse(args);
    if (!r.success || this.done) return;
    if (this.ctx.mode === "ielts_mock" || this.ctx.mode === "placement") return;
    const q = this.machine.currentQuestion();
    const targeted =
      this.b.learner_card.focus_mistakes.some((m) => m.key === r.data.mistake_key) ||
      this.b.plan.review_items.some((m) => m.mistake_key === r.data.mistake_key);
    const item: FlaggedItem = { ...r.data, severity: r.data.severity as 1 | 2 | 3, targeted };
    this.flagged.push(item);
    this.emit("flag_error", { ...r.data, question_id: q?.id ?? null, turn_idx: this.nextIdx - 1 });
  }

  /** The LLM's end_session tool: the learner asked to stop; end once this reply has been spoken. */
  onEndRequested(): void {
    if (this.done) return;
    this.machine.onTool("end_session");
    this.pendingEnd = "completed";
    this.timers.set("end_fallback", 20_000, () => void this.finish("completed"));
  }

  /** The tutor finished (or was interrupted in) a turn, generated or fixed. */
  onTutorTurn(text: string, interrupted: boolean): void {
    if (this.done) return;
    // A cut-off: the tutor took the turn, and the learner, who had only paused, talked over it.
    if (interrupted && this.lastResumeGapMs !== null && this.lastResumeGapMs <= CUTOFF_GAP_MS) {
      const cefr = this.b.learner_card.cefr;
      void this.d.api.signal({ kind: "turn_cutoff", ...(cefr ? { cefr } : {}) });
    }
    this.lastResumeGapMs = null;
    const now = this.d.scheduler.now();
    if (text.trim()) {
      const idx = this.nextIdx++;
      const latency = this.latency.take();
      this.d.writer.push({
        kind: "turn",
        turn: this.turn({ idx, speaker: "tutor", text, startMs: now, endMs: now, interrupted, latency }),
      });
      this.d.trace?.turn(idx, { latency, interrupted, endMs: Date.now() });
      this.recent.push({ speaker: "tutor", text });
    }
    const { violation } = this.machine.afterReply(this.flagged);
    if (violation) this.d.log?.("correction policy violation", { violation });
    this.flagged = [];
    this.snapshotIfChanged();
    if (this.pendingEnd) void this.finish(this.pendingEnd);
  }

  metrics(kind: "eou" | "llm" | "tts", ms: number, extraMs?: number): void {
    if (kind === "eou") this.latency.eot(ms, extraMs);
    else if (kind === "llm") this.latency.llm(ms);
    else this.latency.tts(ms);
  }

  // ---- Room ------------------------------------------------------------------------------------------

  /** The learner's connection dropped: pause the lesson and billing, wait up to 60 s for them. */
  onParticipantLeft(): void {
    if (this.done || this.clock.paused) return;
    this.clock.pause();
    const remaining = this.timers.remaining();
    delete remaining.heartbeat;
    delete remaining.reconnect;
    for (const name of Object.keys(remaining)) this.timers.clear(name);
    this.pausedTimers = remaining;
    this.timers.set(
      "reconnect",
      this.d.reconnectWindowMs ?? 60_000,
      () => void this.finish("user_left", { silent: true }),
    );
  }

  onParticipantBack(): void {
    if (this.done || !this.clock.paused) return;
    this.timers.clear("reconnect");
    this.clock.resume();
    for (const [name, ms] of Object.entries(this.pausedTimers)) this.setTimer(name, ms);
    this.pausedTimers = {};
    if (this.machine.isLongTurn()) {
      void this.d.voice.say("Welcome back. Please carry on.", { interruptible: true });
      return;
    }
    const q = this.machine.currentQuestion();
    void this.d.voice.say(q ? `${SCRIPT.welcomeBack} ${q.text}` : SCRIPT.welcomeBack, {
      interruptible: true,
    });
  }

  /** The room closed under us (deleted by a takeover, the app ended it, or LiveKit shut the job down). */
  async onRoomClosed(): Promise<void> {
    await this.finish("user_left", { silent: true });
  }

  // ---- Running steps ---------------------------------------------------------------------------------

  private withNotice(step: Step): Step {
    if (!this.notice) return step;
    if (step.say) return { ...step, say: `${this.notice} ${step.say}` };
    if (step.generate) return { ...step, generate: `First say: "${this.notice}" ${step.generate}` };
    return step;
  }

  private async applyInstruction(instruction: string): Promise<void> {
    const full = buildInstructions({
      promptName: this.ctx.cfg.prompt_name,
      promptVersion: this.ctx.cfg.prompt_version,
      mode: this.ctx.mode,
      card: this.ctx.card,
      plan: this.ctx.plan,
      summary: this.summary,
      instruction,
    });
    if (full === this.instructions) return;
    this.instructions = full;
    this.currentInstruction = instruction;
    await this.d.voice.setInstructions(full);
  }

  private async run(raw: Step, o: { fromPipeline: boolean }): Promise<ReplyKind> {
    if (this.done) return "none";
    const consumesNotice = Boolean(raw.say || raw.generate);
    const step = this.withNotice(raw);
    if (consumesNotice) this.notice = null;
    for (const name of step.timers?.clear ?? []) this.timers.clear(name);
    for (const [name, ms] of Object.entries(step.timers?.set ?? {})) this.setTimer(name, ms);
    for (const e of step.events ?? []) this.emit(e.kind, e.data);
    this.snapshotIfChanged();
    if (step.ui) {
      this.d.voice.publishUi({
        ...step.ui,
        timer_ends_at: step.ui.timer ? this.d.scheduler.now() + step.ui.timer.ms : null,
      });
    }
    if (step.end) {
      this.pendingEnd = step.end;
      this.timers.set("end_fallback", 30_000, () => void this.finish(step.end!));
    }
    if (step.generate) {
      await this.applyInstruction(step.generate);
      if (o.fromPipeline) return "llm";
      await this.d.voice.generate();
      return "none";
    }
    if (step.say) {
      const said = this.d.voice.say(step.say, { interruptible: !this.machine.isLongTurn() });
      if (!o.fromPipeline) await said;
      return "none";
    }
    if (step.end && !step.say && !step.generate) await this.finish(step.end);
    return "none";
  }

  private setTimer(name: string, ms: number): void {
    this.timers.set(name, ms, () => {
      if (this.done) return;
      const { step, release } = this.machine.onTimer(name);
      void (async () => {
        if (release) await this.releaseCollected(release);
        await this.run(step, { fromPipeline: false });
      })();
    });
  }

  private readonly saves = new Set<Promise<void>>();
  private track(p: Promise<void>): void {
    const q = p
      .catch((e: unknown) => this.d.log?.("saving a turn failed", { error: String(e) }))
      .finally(() => this.saves.delete(q));
    this.saves.add(q);
  }
  /** Resolves once every learner turn handed over so far is queued for the API. */
  async settled(): Promise<void> {
    await Promise.all([...this.saves]);
  }

  private async releaseCollected(meta: AnswerMeta): Promise<void> {
    const segs = this.collected;
    this.collected = [];
    this.collectedMeta = null;
    if (segs.length === 0) return;
    await this.saveStudent(segs, meta);
  }

  private turn(t: {
    idx: number;
    speaker: "student" | "tutor";
    text: string;
    startMs: number;
    endMs: number;
    meta?: AnswerMeta;
    interrupted?: boolean;
    latency?: Record<string, number> | null;
    scoreable?: boolean;
  }): TurnIn {
    const rel = (ms: number) => Math.max(0, Math.round(ms - this.startedAtWall));
    return {
      idx: t.idx,
      speaker: t.speaker,
      text: t.text.slice(0, 8000),
      audio_key: null,
      audio_file_id: null,
      start_ms: rel(t.startMs),
      end_ms: Math.max(rel(t.startMs), rel(t.endMs)),
      words: [],
      question_id: t.meta?.question?.id ?? null,
      question_text: t.meta?.question ? t.meta.question.text.slice(0, 1000) : null,
      part: t.meta?.part ?? null,
      scoreable: t.scoreable ?? false,
      interrupted: t.interrupted ?? false,
      latency: t.latency ?? null,
    };
  }

  private async saveStudent(segs: Segment[], meta: AnswerMeta): Promise<void> {
    const text = segs
      .map((s) => s.text.trim())
      .filter(Boolean)
      .join(" ");
    const startMs = segs[0]!.startMs;
    const endMs = segs[segs.length - 1]!.endMs;
    const idx = this.nextIdx++;
    const pcm = this.d.recorder.cut(startMs, endMs);
    const hasWords = text.split(/\s+/).filter(Boolean).length >= 2;
    const scoreable = meta.scoreable && hasWords && pcm !== null;
    const turn = this.turn({ idx, speaker: "student", text, startMs, endMs, meta, scoreable });
    const audio =
      pcm && meta.scoreable
        ? await encodeTurn(pcm, this.d.recorder.sampleRate, this.d.opus ?? false)
        : undefined;
    this.d.writer.push(audio ? { kind: "turn", turn, audio } : { kind: "turn", turn });
  }

  private emit(kind: EventKind, data?: Record<string, unknown>): void {
    const state = this.fullSnapshot();
    this.lastSnapshot = JSON.stringify(this.machine.snapshot());
    this.d.writer.push({ kind: "event", event: kind, fsmSeq: ++this.fsmSeq, state, data });
  }

  private fullSnapshot(): Record<string, unknown> {
    const timers = this.clock.paused ? this.pausedTimers : this.timers.remaining();
    const keep = Object.fromEntries(
      Object.entries(timers).filter(
        ([n]) => !["heartbeat", "reconnect", "end_fallback", "summary"].includes(n),
      ),
    );
    return { ...this.machine.snapshot(), timers: keep };
  }

  private snapshotIfChanged(): void {
    const s = JSON.stringify(this.machine.snapshot());
    if (s !== this.lastSnapshot) this.emit("state");
  }

  private maybeSummarize(): void {
    const every = this.ctx.cfg.rolling_summary_every_n_turns;
    if (!this.d.summarizer || this.studentTurns % every !== 0) return;
    const turns = this.recent.slice(-2 * every);
    void this.d.summarizer
      .summarize(summaryPrompt(this.summary, turns))
      .then((s) => {
        if (s.trim()) this.summary = s.trim().slice(0, 600);
      })
      .catch((e: unknown) => this.d.log?.("rolling summary failed", { error: String(e) }));
  }

  // ---- Billing and the end ---------------------------------------------------------------------------

  private scheduleHeartbeat(): void {
    this.timers.set("heartbeat", this.d.heartbeatMs ?? 15_000, () => {
      void this.heartbeat().finally(() => {
        if (!this.done) this.scheduleHeartbeat();
      });
    });
  }

  async heartbeat(): Promise<void> {
    if (this.done) return;
    const billable = this.clock.billableS();
    // A local hard stop protects the learner's minutes if the API can't be reached.
    if (billable >= this.ctx.cfg.max_session_s) return this.closeWith("max_duration");
    try {
      const usage = this.d.usage?.next();
      const r = await this.d.api.heartbeat(++this.hbSeq, Math.floor(billable), usage);
      if (usage) this.d.usage?.ack(usage.batch);
      if (!r.continue) {
        const reason = r.reason ?? "completed";
        if (reason === "minutes_exhausted" || reason === "max_duration") return this.closeWith(reason);
        return this.finish(reason === "replaced" ? "replaced" : "completed", { silent: true, skipEnd: true });
      }
      if (!this.warned && r.remaining_s <= 120 && r.remaining_s > 0) {
        this.warned = true;
        this.notice = SCRIPT.lowMinutes;
      }
    } catch (e) {
      if (e instanceof SupersededError) return this.finish("replaced", { silent: true, skipEnd: true });
      if (e instanceof SessionClosedError) return this.finish("completed", { silent: true, skipEnd: true });
      this.d.log?.("heartbeat failed", { error: String(e) });
    }
  }

  /** Says the mode's closing line for the reason, waits for it to finish, then ends. */
  private async closeWith(reason: EndReason): Promise<void> {
    if (this.done) return;
    const line = SCRIPT.closing[reason];
    if (this.collectedMeta) await this.releaseCollected(this.collectedMeta);
    if (line) {
      try {
        await this.d.voice.say(line, { interruptible: false });
      } catch {
        // the room may already be gone
      }
    }
    await this.finish(reason);
  }

  /** Superseded or fatal writer errors call this too. Idempotent. */
  fatal(e: SupersededError | SessionClosedError): void {
    void this.finish(e instanceof SupersededError ? "replaced" : "completed", {
      silent: true,
      skipEnd: true,
    });
  }

  finish(reason: EndReason, o: { silent?: boolean; skipEnd?: boolean } = {}): Promise<void> {
    if (this.finished) return this.finished;
    this.endReason = reason;
    this.d.trace?.end(reason);
    this.finished = (async () => {
      this.timers.clearAll();
      if (this.collectedMeta && !o.skipEnd) await this.releaseCollected(this.collectedMeta);
      const billable = this.clock.billableS();
      if (!o.skipEnd) {
        await this.settled();
        await this.d.writer.flush(15_000);
        try {
          await this.d.api.end(reason, billable, this.d.usage?.final());
        } catch (e) {
          // The sweeper and LiveKit's room_finished webhook end the session if this call is lost.
          this.d.log?.("end call failed", { error: String(e) });
        }
      } else {
        this.d.writer.stop();
      }
      void o.silent;
      await this.d.voice.close();
    })();
    return this.finished;
  }

  /** For tests and logs. */
  get instructionNow(): string | null {
    return this.currentInstruction;
  }
}
