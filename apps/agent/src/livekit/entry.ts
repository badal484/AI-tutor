import { UsageMeter } from "../core/usage.js";
import { llm, log as lkLog, voice, type JobContext, type VAD } from "@livekit/agents";
import {
  AudioStream,
  RoomEvent,
  TrackKind,
  type RemoteParticipant,
  type RemoteTrack,
} from "@livekit/rtc-node";
import { SessionClosedError, TutorApi } from "../api/client.js";
import type { Bootstrap } from "../api/types.js";
import { TurnWriter } from "../api/writer.js";
import type { AgentEnv } from "../config.js";
import { SessionController, type Voice } from "../core/controller.js";
import { TurnRecorder } from "../core/recorder.js";
import { realScheduler } from "../core/timers.js";
import { EmptySchema, FlagErrorSchema, TOOL_DESCRIPTIONS } from "../core/tools.js";
import { reportError } from "../errors.js";
import { SessionTrace } from "../tracing.js";
import { buildModels } from "./models.js";

const INSTRUCTIONS_ID = "lk.agent_task.instructions";
const UI_ATTRIBUTE = "tutor.ui";

type Log = (msg: string, extra?: Record<string, unknown>) => void;

/** The voice.Agent: hands every committed learner turn to the controller, which decides the reply. */
class TutorAgent extends voice.Agent {
  controller!: SessionController;
  /** The chat context of the turn being answered, so new instructions reach this very reply. */
  turnCtx: llm.ChatContext | null = null;

  override async onUserTurnCompleted(chatCtx: llm.ChatContext, newMessage: llm.ChatMessage): Promise<void> {
    const text = newMessage.textContent ?? "";
    this.turnCtx = chatCtx;
    try {
      const kind = await this.controller.onStudentTurn(text);
      if (kind === "none") throw new voice.StopResponse();
    } finally {
      this.turnCtx = null;
    }
  }
}

function setTurnInstructions(chatCtx: llm.ChatContext, text: string): void {
  const idx = chatCtx.items.findIndex((i) => i.id === INSTRUCTIONS_ID);
  const msg = llm.ChatMessage.create({ id: INSTRUCTIONS_ID, role: "system", content: [text] });
  if (idx >= 0) chatCtx.items[idx] = msg;
  else chatCtx.items.unshift(msg);
}

/** Reads the learner's microphone into the turn recorder, so each answer can be cut and uploaded. */
function recordLearner(track: RemoteTrack, recorder: TurnRecorder, log: Log): void {
  const stream = new AudioStream(track, { sampleRate: recorder.sampleRate, numChannels: 1 });
  void (async () => {
    try {
      for await (const frame of stream) recorder.push(frame.data, Date.now());
    } catch (e) {
      log("learner audio stream ended", { error: String(e) });
    }
  })();
}

export async function runSession(
  ctx: JobContext,
  env: AgentEnv,
  vad: VAD,
  flushTraces: () => Promise<void> = async () => undefined,
): Promise<void> {
  const log: Log = (msg, extra) => lkLog().info({ ...extra }, msg);
  let sessionId: string;
  try {
    sessionId = (JSON.parse(ctx.job.metadata || "{}") as { session_id?: string }).session_id ?? "";
  } catch {
    sessionId = "";
  }
  if (!sessionId) {
    log("job has no session id; leaving");
    return;
  }

  const api = new TutorApi({ baseUrl: env.API_BASE_URL, secret: env.INTERNAL_SERVICE_SECRET, sessionId });
  let b: Bootstrap;
  try {
    b = await api.bootstrap();
  } catch (e) {
    // A closed session (ended, taken over) means there is nothing to run. Anything else is a real failure.
    if (e instanceof SessionClosedError) return;
    throw e;
  }

  await ctx.connect();
  const participant = await ctx.waitForParticipant();
  const recorder = new TurnRecorder();
  const subscribe = (track: RemoteTrack, p: RemoteParticipant) => {
    if (p.identity === participant.identity && track.kind === TrackKind.KIND_AUDIO)
      recordLearner(track, recorder, log);
  };
  ctx.room.on(RoomEvent.TrackSubscribed, (track, _pub, p) => subscribe(track, p));
  for (const pub of participant.trackPublications.values())
    if (pub.track) subscribe(pub.track as RemoteTrack, participant);

  const models = buildModels(b, env, vad);
  const llms = (models.llm as unknown as { llms?: unknown[] }).llms;
  const sessionTrace = new SessionTrace({
    sessionId,
    userId: b.user_id,
    mode: b.mode,
    releaseVariant: b.runtime_config.release_variant,
    promptName: b.runtime_config.prompt_name,
    promptVersion: b.runtime_config.prompt_version,
    region: env.AGENT_REGION,
    resumed: b.resume_idx > 0 || (typeof b.fsm_state.state === "string" && b.fsm_state.state !== "intro"),
    sttProvider: providerName(models.stt.sttInstances[0]),
    llmProvider: llms?.[0] ? providerName(llms[0]) : b.runtime_config.llm_primary,
  });
  const agent = new TutorAgent({
    instructions: "You are Fluvera, a friendly AI English tutor.",
    tools: {
      flag_error: llm.tool({
        description: TOOL_DESCRIPTIONS.flag_error,
        parameters: FlagErrorSchema,
        execute: async (args) => {
          agent.controller.onFlagError(args);
          return undefined;
        },
      }),
      end_session: llm.tool({
        description: TOOL_DESCRIPTIONS.end_session,
        parameters: EmptySchema,
        execute: async () => {
          agent.controller.onEndRequested();
          return undefined;
        },
      }),
    },
  });

  const session = new voice.AgentSession({
    stt: models.stt,
    llm: models.llm,
    tts: models.tts,
    vad,
    userAwayTimeout: null, // the learner may think in silence; the state machine handles silence
    turnHandling: {
      turnDetection: models.turn.turnDetection === "stt" ? "stt" : models.turnDetector(),
      endpointing: { mode: "fixed", ...models.turn.endpointing },
      interruption: { enabled: true, mode: "adaptive", minDuration: models.turn.interruptionMinMs },
      preemptiveGeneration: { enabled: models.turn.preemptive },
    },
  });

  // If Flux becomes unavailable, Nova-3 takes over and LiveKit's turn detector decides turn ends.
  // The adapter emits this event on itself, outside the typed STT callbacks.
  (models.stt as unknown as NodeJS.EventEmitter).on(
    "stt_availability_changed",
    (ev: { stt: unknown; available: boolean }) => {
      if (ev.stt !== models.stt.sttInstances[0]) return;
      const t = ev.available ? models.turn : models.fallbackTurn;
      session.updateOptions({
        turnHandling: {
          turnDetection: t.turnDetection === "stt" ? "stt" : models.turnDetector(),
          endpointing: t.endpointing,
        },
      });
    },
  );

  // Fallback switches and provider errors feed the API's metrics (LLD observability).
  const watchFallback = (
    adapter: "stt" | "llm" | "tts",
    source: unknown,
    instances: unknown[] | undefined,
  ) => {
    const [primary, fallback] = instances ?? [];
    (source as NodeJS.EventEmitter).on?.(
      `${adapter}_availability_changed`,
      (ev: Record<string, unknown> & { available: boolean }) => {
        if (ev[adapter] !== primary) return;
        if (!ev.available) void api.signal({ kind: "fallback", adapter, provider: providerName(primary) });
        // Later turn spans name the provider that actually answered.
        if (adapter !== "tts")
          sessionTrace.setProvider(adapter, providerName(ev.available || !fallback ? primary : fallback));
      },
    );
  };
  watchFallback("stt", models.stt, models.stt.sttInstances);
  watchFallback("llm", models.llm, llms);
  watchFallback("tts", models.tts, (models.tts as unknown as { ttsInstances?: unknown[] }).ttsInstances);

  const voiceIo: Voice = {
    say: async (text, o) => {
      await session.say(text, { allowInterruptions: o.interruptible }).waitForPlayout();
    },
    setInstructions: async (text) => {
      if (agent.turnCtx) setTurnInstructions(agent.turnCtx, text);
      await agent.updateInstructions(text);
    },
    generate: async () => {
      await session.generateReply().waitForPlayout();
    },
    publishUi: (ui) => {
      void ctx.room.localParticipant
        ?.setAttributes({ [UI_ATTRIBUTE]: JSON.stringify(ui) })
        .catch((e: unknown) => log("could not publish UI state", { error: String(e) }));
    },
    close: async () => {
      await session.close?.().catch(() => undefined);
      ctx.shutdown("session ended");
    },
  };

  const writer = new TurnWriter(api, { onFatal: (e) => controller.fatal(e), log });
  const usage = new UsageMeter();
  const controller = new SessionController({
    api,
    writer,
    voice: voiceIo,
    recorder,
    scheduler: realScheduler,
    opus: env.TURN_AUDIO_OPUS,
    log,
    trace: sessionTrace,
    usage,
    summarizer: {
      summarize: (prompt) =>
        sessionTrace.summary(async () => {
          const ctxS = new llm.ChatContext();
          ctxS.addMessage({ role: "user", content: prompt });
          let out = "";
          for await (const chunk of models.llm.chat({ chatCtx: ctxS })) out += chunk.delta?.content ?? "";
          return out;
        }),
    },
  });
  agent.controller = controller;

  session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev) => {
    if (ev.newState === "speaking") controller.onUserSpeech(true, ev.speechTimestamp ?? ev.createdAt);
    if (ev.oldState === "speaking" && ev.newState !== "speaking")
      controller.onUserSpeech(false, ev.speechTimestamp ?? ev.createdAt);
  });
  session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
    if (!ev.isFinal && ev.transcript.split(/\s+/).length >= 3) void controller.prepare(ev.transcript);
  });
  session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
    const item = ev.item;
    if (item.type === "message" && item.role === "assistant")
      controller.onTutorTurn(item.textContent ?? "", item.interrupted);
  });
  session.on(voice.AgentSessionEventTypes.MetricsCollected, (ev) => {
    const m = ev.metrics;
    if (m.type === "eou_metrics") controller.metrics("eou", m.endOfUtteranceDelayMs, m.transcriptionDelayMs);
    else if (m.type === "llm_metrics") {
      controller.metrics("llm", m.ttftMs);
      usage.add("llm_in_tok", m.metadata?.modelProvider ?? m.label, m.metadata?.modelName, m.promptTokens);
      usage.add(
        "llm_out_tok",
        m.metadata?.modelProvider ?? m.label,
        m.metadata?.modelName,
        m.completionTokens,
      );
      sessionTrace.llmCall({
        endMs: m.timestamp,
        durationMs: m.durationMs,
        ttftMs: m.ttftMs,
        provider: m.metadata?.modelProvider,
        model: m.metadata?.modelName,
        inputTokens: m.promptTokens,
        outputTokens: m.completionTokens,
        cachedTokens: m.promptCachedTokens,
      });
    } else if (m.type === "tts_metrics") {
      controller.metrics("tts", m.ttfbMs);
      usage.add("tts_chars", m.metadata?.modelProvider ?? m.label, m.metadata?.modelName, m.charactersCount);
    } else if (m.type === "stt_metrics") {
      usage.add(
        "stt_s",
        m.metadata?.modelProvider ?? m.label,
        m.metadata?.modelName,
        m.audioDurationMs / 1000,
      );
    }
  });
  session.on(voice.AgentSessionEventTypes.Error, (ev) => {
    log("voice pipeline error", { error: String(ev.error) });
    const e = ev.error as { type?: string; label?: string; recoverable?: boolean; error?: unknown };
    const provider = e.label ? safeLabel(e.label) : providerName(ev.source);
    void api.signal({ kind: "provider_error", provider, error_kind: safeLabel(e.type ?? "error") });
    if (e.recoverable === false) reportError(e.error ?? ev.error, { session_id: sessionId, provider });
  });

  ctx.room.on(RoomEvent.ParticipantDisconnected, (p) => {
    if (p.identity === participant.identity) controller.onParticipantLeft();
  });
  ctx.room.on(RoomEvent.ParticipantConnected, (p) => {
    if (p.identity === participant.identity) controller.onParticipantBack();
  });
  ctx.room.on(RoomEvent.Disconnected, () => void controller.onRoomClosed());
  ctx.addShutdownCallback(async () => {
    if (!controller.done) await controller.finish("agent_error");
    sessionTrace.end(controller.endReason ?? "agent_error");
    await flushTraces();
  });

  await session.start({
    agent,
    room: ctx.room,
    // Recording stays ours: audio goes only to our storage, under the learner's consent (LLD privacy).
    record: false,
    inputOptions: { closeOnDisconnect: false, participantIdentity: participant.identity },
  });
  await controller.start(b);
}

/** A short label for a model object, such as "deepgram.STT" or "google.LLM", for metrics. */
function providerName(model: unknown): string {
  const m = model as { label?: unknown; constructor?: { name?: string } } | undefined;
  const raw = typeof m?.label === "string" ? m.label : (m?.constructor?.name ?? "unknown");
  return safeLabel(raw);
}

function safeLabel(s: string): string {
  return s.replace(/[^a-z0-9_.:-]/gi, "_").slice(0, 40) || "unknown";
}
