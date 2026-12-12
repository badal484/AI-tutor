import { timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from "@prometheus-io/client";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "../db/db.js";

/**
 * Prometheus metrics (LLD observability). One registry per process: the API and the worker each
 * expose their own counters, and the API adds gauges read from the database at scrape time, so every
 * replica reports the same values (dashboards take the max).
 */
export const registry = new Registry();

let defaultsOn = false;
/** Process metrics (CPU, memory, event loop lag, GC). Started by the server and worker, not by tests. */
export function startDefaultMetrics(service: string): void {
  if (defaultsOn) return;
  defaultsOn = true;
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });
}

export const httpDuration = new Histogram({
  name: "http_request_duration_seconds",
  help: "API request duration by route template",
  labelNames: ["method", "route", "status"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

/** Per-hop latency of each tutor turn, as the agent measured it (alert: e2e p95 over 1,200 ms for 15 min). */
export const firstAudio = new Histogram({
  name: "tutor_first_audio_ms",
  help: "Time from the learner's end of speech to the tutor's first audio, by hop",
  labelNames: ["hop", "mode", "variant", "region"] as const,
  buckets: [50, 100, 200, 300, 400, 500, 700, 900, 1200, 1600, 2200, 3000, 5000],
  registers: [registry],
});

export const tutorTurns = new Counter({
  name: "tutor_turns_total",
  help: "Tutor turns saved, and whether the learner talked over them",
  labelNames: ["mode", "variant", "interrupted"] as const,
  registers: [registry],
});

export const tutorCutoffs = new Counter({
  name: "tutor_turn_cutoff_total",
  help: "Times the tutor started too early: the learner went on speaking within 1.5 s and talked over it",
  labelNames: ["mode", "cefr", "variant"] as const,
  registers: [registry],
});

export const providerFallbacks = new Counter({
  name: "provider_fallback_total",
  help: "Switches from a primary speech, LLM or voice provider to its fallback (alert: any for 10 min)",
  labelNames: ["adapter", "provider"] as const,
  registers: [registry],
});

export const providerErrors = new Counter({
  name: "provider_errors_total",
  help: "Failed calls to an outside provider (STT, LLM, TTS, storage, payments, email)",
  labelNames: ["provider", "kind"] as const,
  registers: [registry],
});

export const webhookFailures = new Counter({
  name: "webhook_failures_total",
  help: "Payment webhooks that failed verification or processing",
  labelNames: ["provider", "stage"] as const,
  registers: [registry],
});

export const aiCost = new Counter({
  name: "ai_cost_usd_total",
  help: "Provider cost written to the usage ledger, in US dollars",
  labelNames: ["provider", "kind", "plan"] as const,
  registers: [registry],
});

export const workflowFailures = new Counter({
  name: "workflow_failures_total",
  help: "Background workflow runs that failed after every retry",
  labelNames: ["workflow"] as const,
  registers: [registry],
});

export const evalFindings = new Counter({
  name: "eval_findings_total",
  help: "Nightly evaluator checks on sampled lessons, by check and result",
  labelNames: ["check", "passed", "variant"] as const,
  registers: [registry],
});
export const releaseGuardActions = new Counter({
  name: "release_guard_actions_total",
  help: "Releases the hourly canary guard rolled back or promoted",
  labelNames: ["action"] as const,
  registers: [registry],
});
export const outboxAlerts = new Counter({
  name: "outbox_enqueue_failures_total",
  help: "Outbox rows whose enqueue failed",
  registers: [registry],
});

// ---- gauges read from the database ----------------------------------------------------------------

export interface DbSnapshot {
  outboxUndispatched: number;
  outboxOldestS: number;
  scorePending: number;
  answers24h: number;
  jobsOldestRunningS: { workflow: string; seconds: number }[];
  webhooksFailing: { provider: string; count: number }[];
  costRatio: { plan: string; ratio: number }[];
  roomsLive: { agent: string; count: number }[];
}

export interface DbGaugeSource {
  db: Db;
  /** app_config billing:fx_to_usd, for plan prices in other currencies. */
  fxToUsd: () => Promise<Record<string, number>>;
  now?: () => Date;
}

/** An answer still unscored this long after it was saved counts as pending (alert: over 1% in 24 hours). */
export const SCORE_PENDING_AFTER_MIN = 15;

export async function readDbSnapshot(src: DbGaugeSource): Promise<DbSnapshot> {
  const now = (src.now ?? (() => new Date()))();
  const q = src.db;
  const outbox = await q.query<{ n: number; oldest: number | null }>(
    `select count(*)::int as n, extract(epoch from ($1::timestamptz - min(created_at)))::float8 as oldest
       from outbox where dispatched_at is null`,
    [now],
  );
  const scores = await q.query<{ pending: number; total: number }>(
    // Per answer, not per row: a re-scored answer has a row per engine run and would count twice.
    `select count(distinct turn_id) filter (where status = 'pending' and created_at < $1)::int as pending,
            count(distinct turn_id) filter (where created_at >= $2)::int as total
       from assessments where score->>'shadow_release' is null`,
    [new Date(now.getTime() - SCORE_PENDING_AFTER_MIN * 60_000), new Date(now.getTime() - 86_400_000)],
  );
  const jobs = await q.query<{ workflow: string; seconds: number }>(
    `select workflow, extract(epoch from ($1::timestamptz - min(started_at)))::float8 as seconds
       from job_runs where status = 'running' group by workflow`,
    [now],
  );
  const hooks = await q.query<{ provider: string; count: number }>(
    `select provider, count(*)::int as count from webhook_events
      where processed_at is null and error is not null group by provider`,
  );
  const rooms = await q.query<{ agent: string; count: number }>(
    "select agent_name as agent, count(*)::int as count from sessions where status = 'live' group by agent_name",
  );
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const spend = await q.query<{
    plan: string;
    currency: string | null;
    price_minor: number | null;
    cost: number;
  }>(
    `select coalesce(e.plan_code, 'free') as plan, p.currency, p.price_minor, u.cost
       from (select user_id, sum(quantity * unit_cost_usd)::float8 as cost from usage_ledger
              where at >= $1 and kind not in ('grant_s','topup_s') group by user_id) u
       left join entitlements e on e.user_id = u.user_id
       left join plans p on p.code = e.plan_code`,
    [monthStart],
  );
  const fx = spend.rows.length ? await src.fxToUsd() : {};
  const byPlan = new Map<string, number>();
  for (const r of spend.rows) {
    // Free has no price: its ratio is against $1, the same line the admin cost page draws.
    const priceUsd = r.price_minor && r.currency ? (r.price_minor / 100) * (fx[r.currency] ?? 0) : 0;
    const ratio = Number(r.cost) / (priceUsd > 0 ? priceUsd : 1);
    byPlan.set(r.plan, Math.max(byPlan.get(r.plan) ?? 0, ratio));
  }
  return {
    outboxUndispatched: outbox.rows[0]?.n ?? 0,
    outboxOldestS: Math.max(0, outbox.rows[0]?.oldest ?? 0),
    scorePending: scores.rows[0]?.pending ?? 0,
    answers24h: scores.rows[0]?.total ?? 0,
    jobsOldestRunningS: jobs.rows.map((r) => ({ workflow: r.workflow, seconds: Math.max(0, r.seconds) })),
    webhooksFailing: hooks.rows,
    costRatio: [...byPlan].map(([plan, ratio]) => ({ plan, ratio })),
    roomsLive: rooms.rows,
  };
}

let source: DbGaugeSource | null = null;
let cached: { at: number; snap: Promise<DbSnapshot | null> } | null = null;
const CACHE_MS = 10_000;

/** Points the database gauges at this database (the API process calls it once). */
export function setDbGaugeSource(s: DbGaugeSource | null): void {
  source = s;
  cached = null;
}

function snapshot(): Promise<DbSnapshot | null> {
  if (!source) return Promise.resolve(null);
  const at = Date.now();
  if (!cached || at - cached.at > CACHE_MS) {
    const s = source;
    cached = { at, snap: readDbSnapshot(s).catch(() => null) };
  }
  return cached.snap;
}

function dbGauge(
  name: string,
  help: string,
  labelNames: string[],
  fill: (g: Gauge<string>, s: DbSnapshot) => void,
): void {
  new Gauge({
    name,
    help,
    labelNames,
    registers: [registry],
    async collect() {
      const s = await snapshot();
      this.reset();
      if (s) fill(this, s);
    },
  });
}

dbGauge("outbox_undispatched", "Outbox rows not yet sent to the job queue (alert: over 500)", [], (g, s) =>
  g.set(s.outboxUndispatched),
);
dbGauge(
  "outbox_oldest_undispatched_seconds",
  "Age of the oldest unsent outbox row (alert: over 120)",
  [],
  (g, s) => g.set(s.outboxOldestS),
);
dbGauge(
  "score_pending_total",
  `Answers still unscored ${SCORE_PENDING_AFTER_MIN} minutes after they were saved`,
  [],
  (g, s) => g.set(s.scorePending),
);
dbGauge("answers_scored_24h_total", "Answers saved for scoring in the last 24 hours", [], (g, s) =>
  g.set(s.answers24h),
);
dbGauge(
  "job_oldest_running_seconds",
  "Age of the oldest workflow run still running, by workflow (alert: score_answer over 600)",
  ["workflow"],
  (g, s) => {
    for (const j of s.jobsOldestRunningS) g.set({ workflow: j.workflow }, j.seconds);
  },
);
dbGauge(
  "webhook_events_failing",
  "Stored payment webhooks whose processing is failing",
  ["provider"],
  (g, s) => {
    for (const w of s.webhooksFailing) g.set({ provider: w.provider }, w.count);
  },
);
dbGauge(
  "user_month_cost_ratio_max",
  "Highest provider cost this month for one learner, as a share of their plan price (alert: over 0.5)",
  ["plan"],
  (g, s) => {
    for (const c of s.costRatio) g.set({ plan: c.plan }, c.ratio);
  },
);

dbGauge(
  "agent_rooms_active",
  "Lessons live now, by agent pool (alert: over 70% of the pool's tested capacity)",
  ["agent"],
  (g, s) => {
    for (const r of s.roomsLive) g.set({ agent: r.agent }, r.count);
  },
);

// ---- HTTP -------------------------------------------------------------------------------------------

/**
 * The route template a request matched, such as "/v1/sessions/:id/report": never the raw path, which
 * holds ids. Express has left the mounting router by the time the response ends, so the mount prefix
 * is rebuilt from the path: whatever comes before the template's own segments (mount paths here are
 * fixed words like /v1 and /admin).
 */
export function routeLabel(req: Pick<Request, "route" | "originalUrl" | "baseUrl">): string {
  const tpl = req.route?.path as string | undefined;
  if (typeof tpl !== "string") return "unmatched";
  if (req.baseUrl) return `${req.baseUrl}${tpl}`;
  const path = req.originalUrl.split("?")[0] ?? "";
  const segs = path.split("/").filter(Boolean);
  const tplSegs = tpl.split("/").filter(Boolean);
  const base = segs.slice(0, Math.max(0, segs.length - tplSegs.length));
  return `${base.length ? `/${base.join("/")}` : ""}${tpl === "/" && base.length ? "" : tpl}`;
}

/** Times every request by its route template. */
export function httpMetrics(req: Request, res: Response, next: NextFunction): void {
  if (req.path === "/metrics" || req.path === "/healthz") return next();
  const end = httpDuration.startTimer();
  res.on("finish", () => {
    end({ method: req.method, route: routeLabel(req), status: String(res.statusCode) });
  });
  next();
}

function tokenOk(header: string | undefined, token: string): boolean {
  const got = Buffer.from(header?.replace(/^Bearer\s+/i, "") ?? "");
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Whether a scrape may read the metrics: the token when one is set, otherwise anyone outside production. */
export function scrapeAllowed(
  authorization: string | undefined,
  token: string | undefined,
  nodeEnv: string,
): "ok" | "unauthorized" | "off" {
  if (token) return tokenOk(authorization, token) ? "ok" : "unauthorized";
  return nodeEnv === "production" ? "off" : "ok";
}

export function metricsHandler(token: string | undefined, nodeEnv: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const allowed = scrapeAllowed(req.header("authorization"), token, nodeEnv);
    if (allowed === "off") return next(); // falls through to the 404
    if (allowed === "unauthorized") {
      res.setHeader("www-authenticate", 'Bearer realm="metrics"');
      res.status(401).json({ error: { code: "unauthorized", message: "Metrics need the scrape token" } });
      return;
    }
    registry
      .metrics()
      .then((body) => {
        res.setHeader("content-type", registry.contentType);
        res.setHeader("cache-control", "no-store");
        res.send(body);
      })
      .catch(next);
  };
}

/** A bare /metrics listener for processes with no HTTP server (the worker). */
export function serveMetrics(port: number, token: string | undefined, nodeEnv: string): Server {
  const server = createServer((req, res) => {
    const allowed = req.url === "/metrics" ? scrapeAllowed(req.headers.authorization, token, nodeEnv) : "off";
    if (allowed !== "ok") {
      res.statusCode = allowed === "unauthorized" ? 401 : 404;
      res.end();
      return;
    }
    registry.metrics().then(
      (body) => {
        res.setHeader("content-type", registry.contentType);
        res.end(body);
      },
      () => {
        res.statusCode = 500;
        res.end();
      },
    );
  });
  return server.listen(port);
}
