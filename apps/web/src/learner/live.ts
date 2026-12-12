import type { LiveHandlers, LiveTransport } from "@ai-tutor/core";

export {
  parseUi,
  UI_ATTRIBUTE,
  type LiveHandlers,
  type LiveStatus,
  type LiveTransport,
  type TutorUi,
} from "@ai-tutor/core";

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
