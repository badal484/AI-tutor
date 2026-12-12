import express, { type Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { one } from "../db/db.js";
import { ApiError } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { MODES } from "../modules/config/runtime.js";
import type { LessonPlanner } from "../modules/content/planner.js";
import { ParamsPatchSchema } from "../modules/memory/params.js";
import type { LearnerMemory } from "../modules/memory/service.js";
import {
  CorrectionFeedbackSchema,
  DisputeSchema,
  SessionRatingSchema,
  type ReportsService,
} from "../modules/reports/service.js";
import { CreateSessionSchema } from "../modules/sessions/schemas.js";
import type { SessionsService } from "../modules/sessions/service.js";
import type { BillingService } from "../modules/billing/service.js";
import type { StorageProvider } from "../modules/storage/types.js";
import { ConsentSchema, ProfilePatchSchema, type UsersService } from "../modules/users/service.js";
import { withIdempotency } from "./idempotency.js";
import { MemoryRateLimiter, rateLimit } from "./rateLimit.js";
import { param, route } from "./route.js";
import type { makeUserAuth } from "./userAuth.js";

export interface V1Deps {
  db: Db;
  auth: ReturnType<typeof makeUserAuth>;
  users: UsersService;
  sessions: SessionsService;
  reports: ReportsService;
  planner: LessonPlanner;
  memory: LearnerMemory;
  storage: StorageProvider;
  billing: BillingService;
}

const uuidParam = (v: string, what: string): string => {
  if (!z.uuid().safeParse(v).success) throw new ApiError(404, `${what}_not_found`, `${what} not found`);
  return v;
};

/** The learner API (LLD API surface). Every route needs a Supabase session. */
export function v1Router(d: V1Deps): Router {
  const r = express.Router();
  const perUser = new MemoryRateLimiter(120, 2); // 120 burst, 2 a second sustained
  const sessionStarts = new MemoryRateLimiter(6, 0.05); // 6 starts, then one every 20 s

  r.use(d.auth.signedIn);
  r.use(rateLimit(perUser, (req) => `u:${req.user!.userId}`));
  // The first call creates the learner's rows; a deleted account gets 410 everywhere but DELETE /me.
  r.use((req, _res, next) => {
    if (req.method === "DELETE" && req.path === "/me") return next();
    d.users
      .ensure(req.user!.userId, req.user!.email)
      .then(() => next())
      .catch(next);
  });

  const uid = (req: express.Request) => req.user!.userId;

  r.get(
    "/me",
    route(async (req, res) => void res.json(await d.users.me(uid(req)))),
  );
  r.patch(
    "/me/profile",
    route(async (req, res) => {
      await d.users.patchProfile(uid(req), ProfilePatchSchema.parse(req.body));
      res.json(await d.users.me(uid(req)));
    }),
  );
  r.post(
    "/me/consents",
    route(
      async (req, res) =>
        void res.status(201).json(await d.users.setConsent(uid(req), ConsentSchema.parse(req.body))),
    ),
  );
  r.post(
    "/me/push-tokens",
    route(async (req, res) => {
      const b = z
        .object({ token: z.string().min(10).max(4096), platform: z.enum(["ios", "android", "web"]) })
        .strict()
        .parse(req.body);
      await d.users.registerPushToken(uid(req), b.token, b.platform);
      res.status(204).end();
    }),
  );
  r.delete(
    "/me/push-tokens",
    route(async (req, res) => {
      const b = z
        .object({ token: z.string().min(10).max(4096) })
        .strict()
        .parse(req.body);
      await d.users.unregisterPushToken(b.token);
      res.status(204).end();
    }),
  );
  r.post(
    "/me/export",
    route(async (req, res) => {
      const out = await withIdempotency(d.db, req, "export", async () => ({
        status: 202,
        body: await d.users.requestExport(uid(req)),
      }));
      res.status(out.status).json(out.body);
    }),
  );
  r.get(
    "/me/exports/:id",
    route(async (req, res) => {
      const e = await one<{
        status: string;
        object_key: string | null;
        file_id: string | null;
        expires_at: Date | null;
      }>(
        d.db,
        "select status, object_key, file_id, expires_at from data_exports where id = $1 and user_id = $2",
        [uuidParam(param(req, "id"), "export"), uid(req)],
      );
      if (!e) throw new ApiError(404, "export_not_found", "Export not found");
      if (e.status !== "ready") return void res.status(202).json({ status: e.status });
      if (!e.object_key)
        throw new ApiError(410, "export_expired", "This export has expired; request a new one");
      const body = await d.storage.get({ key: e.object_key, fileId: e.file_id ?? undefined });
      res.setHeader("content-type", "application/json");
      res.setHeader("content-disposition", 'attachment; filename="my-data.json"');
      res.setHeader("cache-control", "no-store");
      res.send(body);
    }),
  );
  r.delete(
    "/me",
    route(async (req, res) => {
      z.object({ confirm: z.literal("DELETE") }).parse(req.body);
      res.status(202).json(await d.users.requestDeletion(uid(req)));
    }),
  );

  r.get(
    "/home",
    route(async (req, res) => {
      const [me, home, due] = await Promise.all([
        d.users.me(uid(req)),
        d.reports.home(uid(req)),
        d.memory.dueReviews(d.db, uid(req)),
      ]);
      res.json({ ...home, me, due_reviews: due.length });
    }),
  );

  // Learner memory: everything remembered is visible, and facts can be edited or deleted (LLD memory facts).
  r.get(
    "/me/memory",
    route(async (req, res) => void res.json(await d.memory.view(uid(req)))),
  );
  r.patch(
    "/me/memory/facts/:id",
    route(async (req, res) => {
      const body = z.object({ text: z.string() }).strict().parse(req.body);
      res.json(await d.memory.editFact(uid(req), uuidParam(param(req, "id"), "fact"), body.text));
    }),
  );
  r.delete(
    "/me/memory/facts/:id",
    route(
      async (req, res) =>
        void res.json(await d.memory.deleteFact(uid(req), uuidParam(param(req, "id"), "fact"))),
    ),
  );
  r.patch(
    "/me/settings/learning",
    route(
      async (req, res) =>
        void res.json(await d.memory.patchSettings(uid(req), ParamsPatchSchema.parse(req.body))),
    ),
  );
  r.get(
    "/reviews/due",
    route(async (req, res) => void res.json({ reviews: await d.memory.dueReviews(d.db, uid(req)) })),
  );
  r.get(
    "/lessons/next",
    route(async (req, res) => {
      const mode = z.enum(MODES).parse(req.query.mode ?? "ielts_coach");
      const plan = await d.planner.plan(d.db, uid(req), mode, { seed: `${uid(req)}:preview` });
      res.json({
        mode,
        minutes: plan.minutes,
        objectives: plan.objectives,
        questions: plan.questions.length,
        reviews: plan.review_items.length,
        target_structures: plan.target_structures,
        intro_line: plan.intro_line,
      });
    }),
  );
  r.get(
    "/placement",
    route(async (req, res) => {
      const p = await one(
        d.db,
        "select cefr, band, details, created_at from placement_results where user_id = $1 order by created_at desc limit 1",
        [uid(req)],
      );
      res.json({ placement: p });
    }),
  );

  r.post(
    "/sessions",
    rateLimit(sessionStarts, (req) => `s:${req.user!.userId}`),
    route(async (req, res) => {
      const input = CreateSessionSchema.parse(req.body);
      const out = await withIdempotency(d.db, req, "session", async () => ({
        status: 201,
        body: await d.sessions.create(uid(req), input),
      }));
      res.status(out.status).json(out.body);
    }),
  );
  r.get(
    "/sessions",
    route(async (req, res) => {
      const q = z
        .object({
          limit: z.coerce.number().int().min(1).max(50).default(20),
          before: z.iso.datetime().optional(),
        })
        .parse(req.query);
      res.json(await d.sessions.list(uid(req), q.limit, q.before ?? null));
    }),
  );
  r.get(
    "/sessions/:id",
    route(async (req, res) => {
      const s = await d.sessions.getOwned(uid(req), uuidParam(param(req, "id"), "session"));
      res.json(d.sessions.publicSession(s));
    }),
  );
  r.post(
    "/sessions/:id/end",
    route(
      async (req, res) =>
        void res.json(await d.sessions.endByUser(uid(req), uuidParam(param(req, "id"), "session"))),
    ),
  );
  r.get(
    "/sessions/:id/report",
    route(async (req, res) => {
      const rep = await d.sessions.report(uid(req), uuidParam(param(req, "id"), "session"));
      res.status(rep.report ? 200 : 202).json(rep);
    }),
  );
  r.get(
    "/sessions/:id/turns/:idx/audio",
    route(async (req, res) => {
      const idx = z.coerce.number().int().min(0).parse(param(req, "idx"));
      const a = await d.sessions.turnAudio(uid(req), uuidParam(param(req, "id"), "session"), idx);
      if ("url" in a && a.url) return void res.json({ url: a.url });
      res.setHeader("cache-control", "private, no-store");
      const stored = a as { body: Buffer; contentType: string };
      res.type(stored.contentType).send(stored.body);
    }),
  );

  r.get(
    "/progress",
    route(async (req, res) => {
      const q = z
        .object({ from: z.iso.datetime().optional(), to: z.iso.datetime().optional() })
        .parse(req.query);
      res.json(
        await d.reports.progress(uid(req), q.from ? new Date(q.from) : null, q.to ? new Date(q.to) : null),
      );
    }),
  );
  r.post(
    "/disputes",
    route(
      async (req, res) =>
        void res.status(201).json(await d.reports.dispute(uid(req), DisputeSchema.parse(req.body))),
    ),
  );
  r.put(
    "/sessions/:id/rating",
    route(async (req, res) => {
      res.json(
        await d.reports.rateSession(
          uid(req),
          uuidParam(param(req, "id"), "session"),
          SessionRatingSchema.parse(req.body),
        ),
      );
    }),
  );
  r.post(
    "/turns/:turnId/corrections/:idx/feedback",
    route(async (req, res) => {
      const idx = z.coerce.number().int().min(0).max(100).parse(param(req, "idx"));
      res.json(
        await d.reports.correctionFeedback(
          uid(req),
          uuidParam(param(req, "turnId"), "turn"),
          idx,
          CorrectionFeedbackSchema.parse(req.body),
        ),
      );
    }),
  );
  // Billing (LLD billing flow): plans for the learner's price region, Stripe Checkout and its customer
  // portal on the web, and in-app purchases the phone reports for the store to confirm.
  r.get(
    "/billing/plans",
    route(async (req, res) => void res.json(await d.billing.plans(uid(req)))),
  );
  r.post(
    "/billing/checkout",
    route(async (req, res) => {
      const b = z
        .object({ plan_code: z.string().min(1).max(60) })
        .strict()
        .parse(req.body);
      const out = await withIdempotency(d.db, req, "billing-checkout", async () => ({
        status: 201,
        body: await d.billing.checkout(
          uid(req),
          b.plan_code,
          `checkout:${uid(req)}:${req.header("idempotency-key") ?? newId()}`,
        ),
      }));
      res.status(out.status).json(out.body);
    }),
  );
  r.post(
    "/billing/portal",
    route(async (req, res) => void res.status(201).json(await d.billing.portal(uid(req)))),
  );
  r.post(
    "/billing/iap",
    route(async (req, res) => {
      const b = z
        .discriminatedUnion("provider", [
          z
            .object({
              provider: z.literal("apple"),
              signed_transaction: z.string().min(20).max(20_000).optional(),
              transaction_id: z.string().min(1).max(64).optional(),
            })
            .strict(),
          z
            .object({
              provider: z.literal("google_play"),
              purchase_token: z.string().min(10).max(4096),
              product_id: z.string().min(1).max(200).optional(),
            })
            .strict(),
        ])
        .parse(req.body);
      const { provider, ...input } = b;
      res.json(await d.billing.linkPurchase(uid(req), provider, input));
    }),
  );

  return r;
}
