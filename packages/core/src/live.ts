/** What the tutor agent publishes as its `tutor.ui` participant attribute. */
export interface TutorUi {
  state: string;
  part: 1 | 2 | 3 | null;
  cue: { text: string; points: string[] } | null;
  timer: { name: string; ms: number } | null;
  timer_ends_at: number | null;
}

export const UI_ATTRIBUTE = "tutor.ui";
/** Text stream topic that LiveKit Agents uses for live captions. */
export const TRANSCRIPTION_TOPIC = "lk.transcription";

export type LiveStatus = "connecting" | "live" | "reconnecting" | "ended";

export interface Caption {
  who: "tutor" | "you";
  text: string;
  final: boolean;
}

export interface LiveHandlers {
  onStatus(s: LiveStatus): void;
  onUi(ui: TutorUi): void;
  onCaption(c: Caption): void;
  onTutorSpeaking(speaking: boolean): void;
}

/** The live lesson's connection, behind an interface so screens can be tested without WebRTC. */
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

export const MAX_CAPTIONS = 30;

/** Interim captions from the same speaker are replaced until the final one arrives; keeps the last 30. */
export function addCaption(list: Caption[], c: Caption): Caption[] {
  const last = list[list.length - 1];
  const next = last && last.who === c.who && !last.final ? [...list.slice(0, -1), c] : [...list, c];
  return next.slice(-MAX_CAPTIONS);
}

/** States in which the timer counts preparation time rather than speaking time. */
export const PREP_STATES = new Set(["p2_prep", "short_prep"]);

export const secondsLeft = (ui: TutorUi | null, now: number): number | null =>
  ui?.timer_ends_at ? Math.max(0, Math.ceil((ui.timer_ends_at - now) / 1000)) : null;

/** Whether a connect error means the learner (or the system) refused the microphone. */
export const isMicDenied = (e: { name?: string; message?: string }) =>
  /permission|notallowed|denied/i.test(`${e.name ?? ""} ${e.message ?? ""}`);
