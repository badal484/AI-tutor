import { ApiCallError, SessionClosedError, SupersededError, type TutorApi } from "./client.js";
import type { EventKind, TurnIn } from "./types.js";

export type WriteItem =
  | { kind: "turn"; turn: TurnIn; audio?: { bytes: Uint8Array; contentType: string } }
  | {
      kind: "event";
      event: EventKind;
      fsmSeq: number;
      state: Record<string, unknown>;
      data?: Record<string, unknown>;
    };

export interface WriterHooks {
  /** A higher epoch owns the session, or the API ended it: the agent must stop. */
  onFatal(e: SupersededError | SessionClosedError): void;
  log?(msg: string, extra?: Record<string, unknown>): void;
}

/**
 * Sends turns and FSM events to the API in order, off the reply path (the reply never waits on a save).
 * While the API is down it buffers up to `maxTurns` turns (HLD failure modes: "turn uploads buffer in
 * the agent, up to 50 turns"); past that it drops the oldest tutor turn first, because tutor turns are
 * not scored. Only the newest pending "state" snapshot is kept, since the API ignores older fsm_seq.
 */
export class TurnWriter {
  private readonly queue: WriteItem[] = [];
  private running: Promise<void> | null = null;
  private stopped = false;
  private failures = 0;
  dropped = 0;

  constructor(
    private readonly api: TutorApi,
    private readonly hooks: WriterHooks,
    private readonly opts: {
      maxTurns?: number;
      sleep?: (ms: number) => Promise<void>;
      maxBackoffMs?: number;
    } = {},
  ) {}

  get pending(): number {
    return this.queue.length;
  }

  push(item: WriteItem): void {
    if (this.stopped) return;
    if (item.kind === "event" && item.event === "state") {
      // Never touch the head of the queue while it is being sent: drain() removes it when the send ends.
      const i = this.queue.findIndex(
        (q, at) => (at > 0 || !this.running) && q.kind === "event" && q.event === "state",
      );
      if (i >= 0) this.queue.splice(i, 1);
    }
    this.queue.push(item);
    this.trim();
    this.kick();
  }

  private trim(): void {
    const max = this.opts.maxTurns ?? 50;
    let turns = this.queue.filter((q) => q.kind === "turn").length;
    while (turns > max) {
      let i = this.queue.findIndex((q) => q.kind === "turn" && q.turn.speaker === "tutor");
      if (i < 0) i = this.queue.findIndex((q) => q.kind === "turn");
      this.queue.splice(i, 1);
      this.dropped++;
      turns--;
    }
  }

  private kick(): void {
    if (!this.running) this.running = this.drain().finally(() => (this.running = null));
  }

  /** Waits until everything queued so far is sent, or the deadline passes. */
  async flush(timeoutMs = 10_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.queue.length > 0 && !this.stopped && Date.now() < deadline) {
      this.kick();
      await Promise.race([this.running, new Promise((r) => setTimeout(r, 50))]);
    }
    return this.queue.length === 0;
  }

  stop(): void {
    this.stopped = true;
    this.queue.length = 0;
  }

  private async drain(): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    while (this.queue.length > 0 && !this.stopped) {
      const item = this.queue[0]!;
      try {
        await this.send(item);
        this.queue.shift();
        this.failures = 0;
      } catch (e) {
        if (e instanceof SupersededError || e instanceof SessionClosedError) {
          this.stop();
          this.hooks.onFatal(e);
          return;
        }
        if (e instanceof ApiCallError && !e.retryable) {
          // A 4xx will not get better on retry: drop this one write and go on with the rest.
          this.hooks.log?.("dropping a write the API rejected", { code: e.code, status: e.status });
          this.queue.shift();
          continue;
        }
        this.failures++;
        await sleep(Math.min(this.opts.maxBackoffMs ?? 15_000, 500 * 2 ** Math.min(this.failures, 6)));
      }
    }
  }

  private async send(item: WriteItem): Promise<void> {
    if (item.kind === "event") {
      await this.api.event(item.fsmSeq, item.event, item.state, item.data);
      return;
    }
    const t = item.turn;
    if (item.audio && !t.audio_key) {
      try {
        const up = await this.api.uploadTurnAudio(t.idx, item.audio.bytes, item.audio.contentType);
        t.audio_key = up.audio_key;
        t.audio_file_id = up.audio_file_id;
      } catch (e) {
        if (e instanceof SupersededError || e instanceof SessionClosedError) throw e;
        if (!(e instanceof ApiCallError) || e.retryable) throw e; // API down: retry the whole turn later
        // The API refused the audio (4xx): save the text without audio, so it can't be scored for pronunciation.
        this.hooks.log?.("turn audio upload failed; saving the turn without audio", { idx: t.idx });
        t.scoreable = false;
      }
      delete item.audio;
    }
    await this.api.saveTurn(t);
  }
}
