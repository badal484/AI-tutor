import {
  parseUi,
  TRANSCRIPTION_TOPIC,
  UI_ATTRIBUTE,
  type LiveHandlers,
  type LiveTransport,
} from "@ai-tutor/core";
import { AudioSession } from "@livekit/react-native";
import { ConnectionState, Room, RoomEvent, type Participant } from "livekit-client";
import { PermissionsAndroid, Platform } from "react-native";

/** Thrown when the learner (or the system) refuses the microphone. */
export class MicDenied extends Error {
  override name = "NotAllowedError";
  constructor() {
    super("Microphone permission denied");
  }
}

async function askForMic(): Promise<void> {
  if (Platform.OS !== "android") return; // iOS asks when the microphone first turns on.
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (r !== PermissionsAndroid.RESULTS.GRANTED) throw new MicDenied();
}

/** The live lesson on a phone: LiveKit over native WebRTC, with the phone's call audio session. */
export class NativeLiveKitTransport implements LiveTransport {
  private room: Room | null = null;

  async connect(url: string, token: string, h: LiveHandlers): Promise<void> {
    await askForMic();
    await AudioSession.startAudioSession();
    const room = new Room({ adaptiveStream: false, dynacast: false });
    this.room = room;
    const isAgent = (p: Participant) => p.identity !== room.localParticipant.identity;
    room.on(RoomEvent.ConnectionStateChanged, (s) => {
      if (s === ConnectionState.Connected) h.onStatus("live");
      else if (s === ConnectionState.Reconnecting || s === ConnectionState.SignalReconnecting)
        h.onStatus("reconnecting");
      else if (s === ConnectionState.Disconnected) h.onStatus("ended");
    });
    room.on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
      if (!isAgent(p) || !(UI_ATTRIBUTE in changed)) return;
      const ui = parseUi(changed[UI_ATTRIBUTE]);
      if (ui) h.onUi(ui);
    });
    // The tutor leaving the room means the lesson is over.
    room.on(RoomEvent.ParticipantDisconnected, (p) => isAgent(p) && h.onStatus("ended"));
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => h.onTutorSpeaking(speakers.some(isAgent)));
    // Live captions: LiveKit Agents send transcriptions as text streams on this topic.
    room.registerTextStreamHandler(TRANSCRIPTION_TOPIC, async (reader, from) => {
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
    const room = this.room;
    this.room = null;
    if (room) await room.disconnect();
    await AudioSession.stopAudioSession();
  }
}
