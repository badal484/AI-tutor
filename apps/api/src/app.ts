import { randomUUID } from "node:crypto";
import { context, SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { pinoHttp } from "pino-http";
import { ZodError } from "zod";
import type { Container } from "./container.js";
import type { Core } from "./core.js";
import { adminRouter } from "./http/admin.js";
import { internalRouter } from "./http/internal.js";
import { v1Router } from "./http/v1.js";
import { makeAuth } from "./http/auth.js";
import { ApiError } from "./lib/errors.js";
import { shortHash } from "./lib/hash.js";
import { logger } from "./lib/logger.js";
import { reportError } from "./platform/errors.js";
import { httpMetrics, metricsHandler, routeLabel, setDbGaugeSource } from "./platform/metrics.js";
import { sessionLinks, tracer } from "./platform/tracing.js";
import { PILOT_QUESTIONS } from "./modules/pilot/questions.js";
import { ACCENT_GROUPS, NewItemSchema, PILOT_CONSENT_VERSION } from "./modules/pilot/types.js";

type Handler = (req: Request, res: Response) => Promise<void>;

const SESSION_IN_PATH = /\/sessions\/([0-9a-f-]{36})/i;
/** The ids every log line and error report carries (LLD observability): never the raw user id. */
function traceIds(req: Request, res: Response): Record<string, string | undefined> {
  const userId = req.user?.userId;
  return {
    request_id: res.locals.requestId as string | undefined,
    session_id: SESSION_IN_PATH.exec(req.originalUrl)?.[1],
    user_id_hash: userId ? shortHash(userId) : undefined,
  };
}
/**
 * One `http request` span per call (LLD observability): a root span named by method and route template,
 * linked to the lesson when the path names a session. A no-op until tracing is on.
 */
function httpTracing(req: Request, res: Response, next: NextFunction): void {
  if (req.path === "/metrics" || req.path === "/healthz") return next();
  const { session_id } = traceIds(req, res);
  const span: Span = tracer.startSpan(req.method, {
    kind: SpanKind.SERVER,
    root: true,
    links: sessionLinks(session_id),
    attributes: { "http.request.method": req.method, ...(session_id ? { session_id } : {}) },
  });
  res.locals.span = span;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    const r = routeLabel(req);
    const ids = traceIds(req, res);
    span.updateName(`${req.method} ${r}`);
    span.setAttributes({
      "http.route": r,
      "http.response.status_code": res.statusCode,
      ...(ids.request_id ? { request_id: ids.request_id } : {}),
      ...(ids.user_id_hash ? { "user.id_hash": ids.user_id_hash } : {}),
    });
    if (res.statusCode >= 500 || !res.writableFinished) span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
  };
  res.on("finish", end);
  res.on("close", end);
  context.with(trace.setSpan(context.active(), span), next);
}

const route =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

export function createApp(c: Container, core?: Core): express.Express {
  const app = express();
  const auth = makeAuth(c.env);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: c.env.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 20 },
  });

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((req, res, next) => {
    const id = req.header("x-request-id") ?? randomUUID();
    res.locals.requestId = id;
    res.setHeader("x-request-id", id);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    next();
  });
  app.use(httpTracing);
  app.use(httpMetrics);
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => res.locals.requestId as string,
      customProps: (req, res) => {
        const { session_id, user_id_hash } = traceIds(req as Request, res as Response);
        const span = (res as Response).locals.span as Span | undefined;
        const traceId = span?.isRecording() ? span.spanContext().traceId : undefined;
        return {
          ...(session_id ? { session_id } : {}),
          ...(user_id_hash ? { user_id_hash } : {}),
          ...(traceId ? { trace_id: traceId } : {}),
        };
      },
    }),
  );
  app.use((req, res, next) => {
    const origin = req.header("origin");
    const allowed = c.env.CORS_ORIGIN.split(",").map((s) => s.trim());
    if (origin && allowed.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "Origin");
      res.setHeader(
        "access-control-allow-headers",
        "authorization, content-type, idempotency-key, x-grader-token, x-recorder-token",
      );
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  // The agent's turn writes carry word timings, so /internal takes larger JSON bodies.
  const smallJson = express.json({ limit: "100kb" });
  const agentJson = express.json({ limit: "1mb" });
  // Payment webhooks are signed over the raw bytes, so their route reads the body itself.
  app.use((req, res, next) => {
    if (req.path.startsWith("/webhooks/") && req.path !== "/webhooks/livekit") return next();
    return (req.path.startsWith("/internal/") ? agentJson : smallJson)(req, res, next);
  });

  app.get("/metrics", metricsHandler(c.env.METRICS_TOKEN, c.env.NODE_ENV));
  if (core) {
    setDbGaugeSource({
      db: core.db,
      fxToUsd: () => core.config.get<Record<string, number>>("billing:fx_to_usd", { USD: 1, INR: 0.012 }),
    });
  }

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });

  /** What the recording page needs: consent version, accent groups and the question bank. */
  app.get("/v1/pilot/config", (_req, res) => {
    res.json({
      consentVersion: PILOT_CONSENT_VERSION,
      accentGroups: ACCENT_GROUPS,
      questions: PILOT_QUESTIONS,
    });
  });

  app.post(
    "/v1/pilot/items",
    auth("recorder", "admin"),
    upload.single("audio"),
    route(async (req, res) => {
      if (!req.file) throw new ApiError(422, "audio_missing", "Attach the recording as the 'audio' field");
      const meta = NewItemSchema.parse(req.body);
      const file = req.file;
      const item = await c.store.idempotent("pilot-item", req.header("idempotency-key"), () =>
        c.pilot.createItem(meta, file.buffer, file.mimetype),
      );
      res.status(201).json({ id: item.id, durationMs: item.audio.durationMs });
    }),
  );

  app.get(
    "/v1/pilot/items",
    auth("admin"),
    route(async (_req, res) => {
      const items = await c.store.listItems();
      const withCounts = await Promise.all(
        items.map(async (i) => ({ ...i, labels: (await c.store.labelsFor(i.id)).map((l) => l.graderId) })),
      );
      res.json({ items: withCounts });
    }),
  );

  app.get(
    "/v1/pilot/queue",
    auth("grader"),
    route(async (req, res) => {
      res.json({
        graderId: req.principal!.graderId,
        items: await c.pilot.gradingQueue(req.principal!.graderId!),
      });
    }),
  );

  app.get(
    "/v1/pilot/items/:id/audio",
    auth("grader", "admin"),
    route(async (req, res) => {
      const item = await c.store.getItem(String(req.params.id));
      if (!item) throw new ApiError(404, "not_found", "No such item");
      const out = await c.pilot.playback(item);
      res.setHeader("cache-control", "no-store");
      // Pages ask for JSON so the signed URL goes straight into an <audio> element; the access code
      // header is then never sent on to the storage provider by a followed redirect.
      if ("url" in out) {
        if (req.accepts(["audio/*", "application/json"]) === "application/json") res.json({ url: out.url });
        else res.redirect(302, out.url);
      } else res.type(out.contentType).send(out.bytes);
    }),
  );

  app.post(
    "/v1/pilot/items/:id/labels",
    auth("grader"),
    route(async (req, res) => {
      const label = await c.pilot.saveLabel(String(req.params.id), req.principal!.graderId!, req.body);
      res.status(201).json(label);
    }),
  );

  app.post(
    "/v1/pilot/items/:id/score",
    auth("admin"),
    route(async (req, res) => {
      const score = await c.pilot.scoreItem(String(req.params.id), { force: req.query.force === "true" });
      res.status(score.status === "done" ? 200 : 502).json(score);
    }),
  );

  app.delete(
    "/v1/pilot/items/:id",
    auth("admin"),
    route(async (req, res) => {
      const ok = await c.pilot.deleteItem(String(req.params.id));
      if (!ok) throw new ApiError(404, "not_found", "No such item");
      res.status(204).end();
    }),
  );

  if (core) {
    // LiveKit signs the raw body, so this route reads it as text before any JSON parsing.
    app.post(
      "/webhooks/livekit",
      express.text({ type: "*/*", limit: "64kb" }),
      route(async (req, res) => {
        const ev = await core.livekit.receiveWebhook(String(req.body ?? ""), req.header("authorization"));
        res.json(await core.sessions.onLiveKitEvent(ev.event, ev.room));
      }),
    );
    // Stripe, the App Store and Google Play: verified, stored once, queued, answered fast.
    app.post(
      "/webhooks/:provider",
      express.raw({ type: "*/*", limit: "256kb" }),
      route(async (req, res) => {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(req.headers)) headers[k] = Array.isArray(v) ? v.join(",") : v;
        const out = await core.billing.receiveWebhook(String(req.params.provider), raw, headers);
        res.json({ received: true, duplicate: out.duplicate });
      }),
    );
    app.use("/internal", internalRouter(core.sessions, c.env.INTERNAL_SERVICE_SECRET, core.gate));
    app.use("/admin", adminRouter({ db: core.db, auth: core.auth, admin: core.admin }));
    app.use(
      "/v1",
      v1Router({
        db: core.db,
        auth: core.auth,
        users: core.users,
        sessions: core.sessions,
        reports: core.reports,
        planner: core.planner,
        memory: core.memory,
        storage: c.storage,
        billing: core.billing,
      }),
    );
  }

  app.use((_req, _res, next) => next(new ApiError(404, "not_found", "No such route")));

  // One error envelope for every failure (LLD API conventions).
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = res.locals.requestId as string;
    let e: ApiError;
    if (err instanceof ApiError) e = err;
    else if (err instanceof ZodError) {
      e = new ApiError(
        422,
        "invalid_request",
        err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    } else if (err instanceof multer.MulterError) {
      e = new ApiError(err.code === "LIMIT_FILE_SIZE" ? 413 : 400, "upload_rejected", err.message);
    } else if ((err as { type?: string }).type === "entity.too.large") {
      e = new ApiError(413, "payload_too_large", "Request body is too large");
    } else if ((err as { type?: string }).type === "entity.parse.failed") {
      e = new ApiError(400, "invalid_json", "Request body is not valid JSON");
    } else {
      req.log?.error({ err }, "unhandled error");
      reportError(err, { ...traceIds(req, res), route: `${req.method} ${routeLabel(req)}` });
      e = new ApiError(500, "internal", "Something went wrong", true);
    }
    res.status(e.status).json({
      error: {
        code: e.code,
        message: e.message,
        retryable: e.retryable,
        request_id: requestId,
        ...(e.details ?? {}),
      },
    });
  });

  return app;
}
