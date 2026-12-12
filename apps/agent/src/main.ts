import "dotenv/config";
import { cli, defineAgent, ServerOptions, type JobContext, type JobProcess, type VAD } from "@livekit/agents";
import * as silero from "@livekit/agents-plugin-silero";
import { fileURLToPath } from "node:url";
import { loadEnv } from "./config.js";
import { initErrorReporting, reportError } from "./errors.js";
import { runSession } from "./livekit/entry.js";
import { initTracing } from "./tracing.js";

/**
 * The tutor's LiveKit agent server. LiveKit dispatches one job per lesson room (explicit dispatch by
 * agent name, set by the API's join token); each job runs one SessionController.
 */
type ProcData = { vad?: VAD };

export default defineAgent<ProcData>({
  prewarm: async (proc: JobProcess<ProcData>) => {
    // Loaded once per process so a new lesson starts without the model load delay.
    proc.userData.vad = await silero.VAD.load({ minSilenceDuration: 550, activationThreshold: 0.5 });
  },
  entry: async (ctx: JobContext<ProcData>) => {
    const env = loadEnv();
    const flushTraces = await initTracing(env);
    await initErrorReporting(env);
    const vad = ctx.proc.userData.vad ?? (await silero.VAD.load());
    try {
      await runSession(ctx, env, vad, flushTraces);
    } catch (err) {
      reportError(err, { room: ctx.room.name });
      throw err;
    }
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The keys are checked when a lesson starts (loadEnv), so `download-files` runs at image build without them.
  cli.runApp(
    new ServerOptions({
      agent: fileURLToPath(import.meta.url),
      agentName: process.env.AGENT_NAME ?? "tutor-ap-south",
      // Each lesson is one job; keep a couple of warm processes so dispatch is quick.
      numIdleProcesses: 2,
      // Let running lessons finish on deploy (the longest lesson is 30 minutes).
      drainTimeout: 30 * 60 * 1000,
    }),
  );
}
