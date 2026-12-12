/**
 * Per-hop latency for each tutor turn (LLD: eot_ms, llm_ttft_ms, tts_ttfb_ms, e2e_ms), collected from the
 * agent's metrics events and sent with the tutor turn so the p95 can be split by hop.
 */
export interface TurnLatency {
  eot_ms?: number;
  transcription_ms?: number;
  llm_ttft_ms?: number;
  tts_ttfb_ms?: number;
  e2e_ms?: number;
}

export class LatencyTracker {
  private pending: TurnLatency = {};

  eot(endOfUtteranceMs: number, transcriptionMs?: number): void {
    this.pending = { eot_ms: Math.round(endOfUtteranceMs) };
    if (transcriptionMs !== undefined) this.pending.transcription_ms = Math.round(transcriptionMs);
  }
  llm(ttftMs: number): void {
    if (this.pending.llm_ttft_ms === undefined && ttftMs >= 0) this.pending.llm_ttft_ms = Math.round(ttftMs);
  }
  tts(ttfbMs: number): void {
    if (this.pending.tts_ttfb_ms === undefined && ttfbMs >= 0) this.pending.tts_ttfb_ms = Math.round(ttfbMs);
  }

  /** Called when the tutor's turn is saved; returns the hops measured since the learner's last turn. */
  take(): Record<string, number> | null {
    const p = this.pending;
    this.pending = {};
    const server = (p.eot_ms ?? 0) + (p.llm_ttft_ms ?? 0) + (p.tts_ttfb_ms ?? 0);
    if (p.eot_ms !== undefined && p.tts_ttfb_ms !== undefined) p.e2e_ms = server;
    const out = Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === "number")) as Record<
      string,
      number
    >;
    return Object.keys(out).length ? out : null;
  }
}
