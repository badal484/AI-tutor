import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import {
  ConfigPutSchema,
  FindingReviewSchema,
  GradeSchema,
  GrantSchema,
  RefundSchema,
  DraftSubmitSchema,
  ReleaseSchema,
  ResolveSchema,
  type AdminService,
} from "../modules/admin/service.js";
import { withIdempotency } from "./idempotency.js";
import { MemoryRateLimiter, rateLimit } from "./rateLimit.js";
import { param, route } from "./route.js";
import type { makeUserAuth, Role } from "./userAuth.js";
import { ApiError } from "../lib/errors.js";

export interface AdminDeps {
  db: Db;
  auth: ReturnType<typeof makeUserAuth>;
  admin: AdminService;
}

const query = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/**
 * /admin (LLD admin endpoints). Every route is role-checked and needs two-factor sign-in; approving a
 * release also needs the second factor within the last 15 minutes.
 */
export function adminRouter(d: AdminDeps): Router {
  const r = express.Router();
  // Sign-in, the staff role and two-factor are checked once for the router; each route then narrows the role.
  const staff = d.auth.requireRole("support", "grader", "admin");
  const allow =
    (...roles: Role[]) =>
    (req: Request, _res: Response, next: NextFunction): void => {
      next(
        roles.includes(req.user!.role)
          ? undefined
          : new ApiError(403, "forbidden", "You don't have access to this"),
      );
    };
  const support = allow("support", "admin");
  const admin = allow("admin");
  const grader = allow("grader", "admin");
  const limiter = new MemoryRateLimiter(60, 2);

  r.use(staff);
  r.use(rateLimit(limiter, (req) => `admin:${req.user!.userId}`));
  r.use((_req, res, next) => {
    res.setHeader("cache-control", "no-store");
    next();
  });

  r.get(
    "/me",
    route(async (req, res) => {
      const u = req.user!;
      res.json({ id: u.userId, email: u.email, role: u.role, aal: u.aal, mfa_at: u.mfaAt });
    }),
  );

  // Users and minutes
  r.get(
    "/users",
    support,
    route(async (req, res) => void res.json(await d.admin.searchUsers(query(req.query.q) ?? ""))),
  );
  r.get(
    "/users/:id",
    support,
    route(async (req, res) => void res.json(await d.admin.user(param(req, "id")))),
  );
  r.post(
    "/users/:id/grant-minutes",
    support,
    route(async (req, res) => {
      const body = GrantSchema.parse(req.body);
      const out = await withIdempotency(d.db, req, "admin-grant", async () => ({
        status: 201,
        body: await d.admin.grantMinutes(req.user!, param(req, "id"), body, req.header("idempotency-key")),
      }));
      res.status(out.status).json(out.body);
    }),
  );

  // Refunds: support up to the limit, admin above it (checked in the service, which knows the currency).
  r.post(
    "/refunds",
    support,
    route(async (req, res) => {
      const body = RefundSchema.parse(req.body);
      const out = await withIdempotency(d.db, req, "admin-refund", async () => ({
        status: 201,
        body: await d.admin.refund(req.user!, body),
      }));
      res.status(out.status).json(out.body);
    }),
  );

  // Costs
  r.get(
    "/costs",
    admin,
    route(async (req, res) => {
      res.json(
        await d.admin.costs({
          from: query(req.query.from),
          to: query(req.query.to),
          group: query(req.query.group),
        }),
      );
    }),
  );

  // Config
  r.get(
    "/config",
    admin,
    route(async (_req, res) => void res.json(await d.admin.listConfig())),
  );
  r.get(
    "/config/:key",
    admin,
    route(async (req, res) => void res.json(await d.admin.getConfig(param(req, "key")))),
  );
  r.put(
    "/config/:key",
    admin,
    route(async (req, res) => {
      res.json(await d.admin.putConfig(req.user!, param(req, "key"), ConfigPutSchema.parse(req.body)));
    }),
  );

  // Releases
  r.get(
    "/releases",
    admin,
    route(async (_req, res) => void res.json(await d.admin.releases())),
  );
  r.post(
    "/releases",
    admin,
    route(async (req, res) => {
      res.status(201).json(await d.admin.proposeRelease(req.user!, ReleaseSchema.parse(req.body)));
    }),
  );
  r.post(
    "/releases/:id/approve",
    admin,
    route(async (req, res) => void res.json(await d.admin.approveRelease(req.user!, param(req, "id")))),
  );
  r.post(
    "/releases/:id/submit",
    admin,
    route(async (req, res) => {
      const b = DraftSubmitSchema.parse(req.body ?? {});
      res.json(await d.admin.submitDraft(req.user!, param(req, "id"), b));
    }),
  );
  r.post(
    "/releases/:id/dismiss",
    admin,
    route(async (req, res) => {
      const b = z
        .object({ reason: z.string().trim().min(3).max(500) })
        .strict()
        .parse(req.body ?? {});
      res.json(await d.admin.dismissDraft(req.user!, param(req, "id"), b.reason));
    }),
  );
  r.post(
    "/releases/:id/rollback",
    admin,
    route(async (req, res) => {
      const b = z
        .object({ reason: z.string().trim().max(500).optional() })
        .strict()
        .parse(req.body ?? {});
      res.json(await d.admin.rollbackRelease(req.user!, param(req, "id"), b.reason));
    }),
  );

  // Nightly evaluator findings
  r.get(
    "/findings",
    admin,
    route(async (req, res) => {
      const q = z.object({ status: z.enum(["open", "all"]).default("open") }).parse(req.query);
      res.json(await d.admin.findings(q.status));
    }),
  );
  r.get(
    "/findings/:id",
    admin,
    route(async (req, res) => void res.json(await d.admin.finding(param(req, "id")))),
  );
  r.post(
    "/findings/:id/review",
    admin,
    route(async (req, res) => {
      res.json(await d.admin.reviewFinding(req.user!, param(req, "id"), FindingReviewSchema.parse(req.body)));
    }),
  );

  // Blind grading
  r.get(
    "/grading/next",
    grader,
    route(async (req, res) => void res.json(await d.admin.nextGradingItem(req.user!.userId))),
  );
  r.get(
    "/grading/:item_id/audio",
    grader,
    route(async (req, res) => {
      const out = await d.admin.gradingAudio(param(req, "item_id"));
      res.type("audio/wav").send(out.bytes);
    }),
  );
  r.post(
    "/grading/:item_id",
    grader,
    route(async (req, res) => {
      res
        .status(201)
        .json(await d.admin.grade(req.user!, param(req, "item_id"), GradeSchema.parse(req.body)));
    }),
  );

  // Disputes
  r.get(
    "/disputes",
    admin,
    route(async (req, res) => void res.json(await d.admin.disputes(query(req.query.status)))),
  );
  r.post(
    "/disputes/:id/resolve",
    admin,
    route(async (req, res) => {
      res.json(await d.admin.resolveDispute(req.user!, param(req, "id"), ResolveSchema.parse(req.body)));
    }),
  );

  // Audit trail
  r.get(
    "/audit",
    admin,
    route(async (req, res) => void res.json(await d.admin.auditLog(query(req.query.target)))),
  );

  return r;
}
