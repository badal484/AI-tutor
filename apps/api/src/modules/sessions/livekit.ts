import {
  AccessToken,
  RoomAgentDispatch,
  RoomConfiguration,
  RoomServiceClient,
  TrackSource,
  WebhookReceiver,
} from "livekit-server-sdk";
import { ApiError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

export interface JoinTokenInput {
  room: string;
  identity: string; // the learner's user id
  agentName: string; // the region's agent pool; LiveKit dispatches it when the learner joins
  metadata: Record<string, unknown>; // the agent reads session_id from here
  ttlS: number;
}

export interface LiveKitEvent {
  event: string; // room_started, room_finished, participant_left, ...
  room: string | null;
}

/** Everything the API needs from LiveKit: a join token, a best-effort room delete and webhook checks. */
export interface LiveKitGateway {
  readonly id: "livekit" | "fake" | "disabled";
  readonly url: string;
  joinToken(input: JoinTokenInput): Promise<string>;
  deleteRoom(room: string): Promise<void>;
  receiveWebhook(body: string, authorization: string | undefined): Promise<LiveKitEvent>;
}

export class LiveKitCloud implements LiveKitGateway {
  readonly id = "livekit" as const;
  private readonly rooms: RoomServiceClient;
  private readonly receiver: WebhookReceiver;

  constructor(
    readonly url: string,
    private readonly apiKey: string,
    private readonly apiSecret: string,
  ) {
    this.rooms = new RoomServiceClient(
      url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"),
      apiKey,
      apiSecret,
    );
    this.receiver = new WebhookReceiver(apiKey, apiSecret);
  }

  async joinToken(input: JoinTokenInput): Promise<string> {
    const at = new AccessToken(this.apiKey, this.apiSecret, {
      identity: input.identity,
      ttl: input.ttlS,
      metadata: JSON.stringify(input.metadata),
    });
    // The learner may publish only their microphone; no camera or screen share (privacy).
    at.addGrant({
      room: input.room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canPublishSources: [TrackSource.MICROPHONE],
    });
    // Explicit dispatch: the token creates the room with the region's agent and the session id.
    at.roomConfig = new RoomConfiguration({
      departureTimeout: 60, // the 60 s reconnect window before LiveKit closes an empty room
      agents: [
        new RoomAgentDispatch({ agentName: input.agentName, metadata: JSON.stringify(input.metadata) }),
      ],
    });
    return at.toJwt();
  }

  async deleteRoom(room: string): Promise<void> {
    try {
      await this.rooms.deleteRoom(room);
    } catch (err) {
      logger.warn({ err, room }, "livekit room delete failed (best effort)");
    }
  }

  async receiveWebhook(body: string, authorization: string | undefined): Promise<LiveKitEvent> {
    try {
      const ev = await this.receiver.receive(body, authorization);
      return { event: ev.event, room: ev.room?.name ?? null };
    } catch {
      throw new ApiError(401, "invalid_webhook", "LiveKit webhook signature did not verify");
    }
  }
}

/** Keyless stand-in for tests and local runs: tokens are readable JSON, webhooks need a shared word. */
export class FakeLiveKit implements LiveKitGateway {
  readonly id = "fake" as const;
  readonly url = "ws://localhost:7880";
  readonly deleted: string[] = [];
  readonly issued: JoinTokenInput[] = [];

  async joinToken(input: JoinTokenInput): Promise<string> {
    this.issued.push(input);
    return `fake.${Buffer.from(JSON.stringify(input)).toString("base64url")}`;
  }

  async deleteRoom(room: string): Promise<void> {
    this.deleted.push(room);
  }

  async receiveWebhook(body: string, authorization: string | undefined): Promise<LiveKitEvent> {
    if (authorization !== "fake-livekit") throw new ApiError(401, "invalid_webhook", "bad fake signature");
    const ev = JSON.parse(body) as { event: string; room?: { name?: string } };
    return { event: ev.event, room: ev.room?.name ?? null };
  }
}

/** Production without LiveKit keys: live sessions are refused rather than faked. */
export class DisabledLiveKit implements LiveKitGateway {
  readonly id = "disabled" as const;
  readonly url = "";

  joinToken(): Promise<string> {
    return Promise.reject(new ApiError(503, "live_sessions_unavailable", "LIVEKIT_* is not set", true));
  }

  async deleteRoom(): Promise<void> {}

  receiveWebhook(): Promise<LiveKitEvent> {
    return Promise.reject(new ApiError(401, "invalid_webhook", "LiveKit is not configured"));
  }
}
