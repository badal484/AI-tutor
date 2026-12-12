import { ConnectionState, Room, RoomEvent, Track, type Participant, type RemoteTrack } from "livekit-client";
import { parseUi, UI_ATTRIBUTE, type LiveHandlers, type LiveTransport } from "./live.js";

export class LiveKitTransport implements LiveTransport {
  private room: Room | null = null;
  private audio: HTMLMediaElement[] = [];

  async connect(url: string, token: string, h: LiveHandlers): Promise<void> {
    const room = new Room({ adaptiveStream: true, dynacast: true });
    this.room = room;
    const isAgent = (p: Participant) => p.identity !== room.localParticipant.identity;
    room
      .on(RoomEvent.ConnectionStateChanged, (s) => {
        if (s === ConnectionState.Connected) h.onStatus("live");
        else if (s === ConnectionState.Reconnecting || s === ConnectionState.SignalReconnecting)
          h.onStatus("reconnecting");
        else if (s === ConnectionState.Disconnected) h.onStatus("ended");
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.style.display = "none";
          document.body.appendChild(el);
          this.audio.push(el);
        }
      })
      .on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
        if (!isAgent(p) || !(UI_ATTRIBUTE in changed)) return;
        const ui = parseUi(changed[UI_ATTRIBUTE]);
        if (ui) h.onUi(ui);
      })
      // The agent leaves the room when the lesson is over.
      .on(RoomEvent.ParticipantDisconnected, (p) => {
        if (isAgent(p)) h.onStatus("ended");
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => h.onTutorSpeaking(speakers.some(isAgent)));
    // Live captions: LiveKit Agents send transcriptions as text streams on this topic.
    room.registerTextStreamHandler("lk.transcription", async (reader, from) => {
      const who = from.identity === room.localParticipant.identity ? "you" : "tutor";
      const final = reader.info.attributes?.["lk.transcription_final"] === "true";
      h.onCaption({ who, text: await reader.readAll(), final });
    });
    h.onStatus("connecting");
    await room.connect(url, token);
    await room.localParticipant.setMicrophoneEnabled(true, {
      echoCancellation: true,
      noiseSuppression: true,
    });
    for (const p of room.remoteParticipants.values()) {
      const ui = parseUi(p.attributes[UI_ATTRIBUTE]);
      if (ui) h.onUi(ui);
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    await this.room?.localParticipant.setMicrophoneEnabled(!muted);
  }

  async disconnect(): Promise<void> {
    for (const el of this.audio) el.remove();
    this.audio = [];
    await this.room?.disconnect();
    this.room = null;
  }
}
