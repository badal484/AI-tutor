/** What the tutor agent publishes as its `tutor.ui` participant attribute. */
export interface TutorUi {
  state: string;
  part: 1 | 2 | 3 | null;
  cue: { text: string; points: string[] } | null;
  timer: { name: string; ms: number } | null;
  timer_ends_at: number | null;
}

export const UI_ATTRIBUTE = "tutor.ui";

export type LiveStatus = "connecting" | "live" | "reconnecting" | "ended";

export interface LiveHandlers {
  onStatus(s: LiveStatus): void;
  onUi(ui: TutorUi): void;
  onCaption(c: { who: "tutor" | "you"; text: string; final: boolean }): void;
  onTutorSpeaking(speaking: boolean): void;
}

/** The live lesson's connection, behind an interface so the page can be tested without WebRTC. */
export interface LiveTransport {
  connect(url: string, token: string, h: LiveHandlers): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  disconnect(): Promise<void>;
}

export function parseUi(raw: string | undefined): TutorUi | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<TutorUi>;
    if (typeof v.state !== "string") return null;
    return {
      state: v.state,
      part: v.part ?? null,
      cue: v.cue ?? null,
      timer: v.timer ?? null,
      timer_ends_at: typeof v.timer_ends_at === "number" ? v.timer_ends_at : null,
    };
  } catch {
    return null;
  }
}

/** Loads the LiveKit client only when a lesson starts, so the rest of the app stays small. */
export class LazyLiveKitTransport implements LiveTransport {
  private inner: LiveTransport | null = null;
  async connect(url: string, token: string, h: LiveHandlers): Promise<void> {
    const { LiveKitTransport } = await import("./livekit.js");
    this.inner = new LiveKitTransport();
    await this.inner.connect(url, token, h);
  }
  async setMuted(muted: boolean): Promise<void> {
    await this.inner?.setMuted(muted);
  }
  async disconnect(): Promise<void> {
    await this.inner?.disconnect();
  }
}
