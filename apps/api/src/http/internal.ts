import express, { type Router } from "express";
import { z } from "zod";
import {
  EndSchema,
  EventSchema,
  HeartbeatSchema,
  SignalSchema,
  TurnSchema,
} from "../modules/sessions/schemas.js";
import type { SessionsService } from "../modules/sessions/service.js";
import { param, route } from "./route.js";
import { GateResultSchema, type GateService } from "../modules/releases/gate.js";
import { requireGate, requireService } from "./serviceToken.js";

const MAX_TURN_AUDIO_BYTES = 8 * 1024 * 1024; // about 4 minutes of 16 kHz Opus, past the longest answer

/**
 * The voice agent's API (LLD agent endpoints). Signed service token only, never a learner JWT; deploy
 * behind private ingress or an allow-listed agent egress IP.
 */
export function internalRouter(
  sessions: SessionsService,
  secret: string | undefined,
  gate?: GateService,
): Router {
  const r = express.Router();
  const guard = requireService(secret);
  if (gate) {
    // The offline gate runner (apps/agent `npm run gate`, and the eval CLI for calibration releases).
    const gated = requireGate(secret);
    r.post(
      "/gate/claim",
      gated,
      route(async (_req, res) => void res.json(await gate.claim())),
    );
    r.post(
      "/gate/:id/result",
      gated,
      route(async (req, res) => {
        const id = z.uuid().parse(param(req, "id"));
        res.json(await gate.record(id, GateResultSchema.parse(req.body)));
      }),
    );
  }
  const epoch = (req: express.Request) => req.service!.epoch;

  r.get(
    "/sessions/:id/bootstrap",
    guard,
    route(async (req, res) => void res.json(await sessions.bootstrap(param(req, "id")))),
  );
  r.post(
    "/sessions/:id/turns/:idx/audio",
    guard,
    express.raw({ type: ["audio/*", "application/octet-stream"], limit: MAX_TURN_AUDIO_BYTES }),
    route(async (req, res) => {
      const idx = z.coerce.number().int().min(0).max(10_000).parse(param(req, "idx"));
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      res
        .status(201)
        .json(
          await sessions.uploadTurnAudio(
            param(req, "id"),
            epoch(req),
            idx,
            body,
            req.header("content-type") ?? "audio/webm",
          ),
        );
    }),
  );
  r.post(
    "/sessions/:id/turns",
    guard,
    route(async (req, res) => {
      const out = await sessions.saveTurn(param(req, "id"), epoch(req), TurnSchema.parse(req.body));
      res.status(out.created ? 201 : 200).json(out);
    }),
  );
  r.post(
    "/sessions/:id/heartbeat",
    guard,
    route(async (req, res) => {
      const b = HeartbeatSchema.parse(req.body);
      res.json(await sessions.heartbeat(param(req, "id"), epoch(req), b.hb_seq, b.billable_s, b.usage));
    }),
  );
  r.post(
    "/sessions/:id/events",
    guard,
    route(async (req, res) => {
      const b = EventSchema.parse(req.body);
      res.json(await sessions.event(param(req, "id"), epoch(req), b.fsm_seq, b.kind, b.fsm_state, b.data));
    }),
  );
  r.post(
    "/sessions/:id/signals",
    guard,
    route(async (req, res) => {
      await sessions.signal(param(req, "id"), epoch(req), SignalSchema.parse(req.body));
      res.status(202).json({ ok: true });
    }),
  );
  r.post(
    "/sessions/:id/end",
    guard,
    route(async (req, res) => {
      const b = EndSchema.parse(req.body);
      res.json(await sessions.endByAgent(param(req, "id"), epoch(req), b.reason, b.billable_s, b.usage));
    }),
  );
  return r;
}
