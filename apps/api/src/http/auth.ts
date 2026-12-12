import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { parseGraderTokens, type Env } from "../config/env.js";
import { ApiError } from "../lib/errors.js";

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface Principal {
  role: "admin" | "grader" | "recorder";
  graderId?: string;
}

declare module "express-serve-static-core" {
  interface Request {
    principal?: Principal;
  }
}

/**
 * Pilot access by shared secrets until Supabase Auth arrives: an admin token (founder), one token
 * per grader (the grader id comes from the token, so labels can't be forged), and a recorder token
 * for the volunteer recording page. With no token configured, the matching endpoints stay closed.
 */
export function makeAuth(env: Env) {
  const graders = parseGraderTokens(env.GRADER_TOKENS);

  const identify = (req: Request): Principal | null => {
    const bearer = req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (bearer && env.ADMIN_TOKEN && safeEqual(bearer, env.ADMIN_TOKEN)) return { role: "admin" };
    const g = req.header("x-grader-token");
    if (g) {
      for (const [token, graderId] of graders) if (safeEqual(g, token)) return { role: "grader", graderId };
    }
    const r = req.header("x-recorder-token");
    if (r && env.RECORDER_TOKEN && safeEqual(r, env.RECORDER_TOKEN)) return { role: "recorder" };
    return null;
  };

  return (...roles: Principal["role"][]) =>
    (req: Request, _res: Response, next: NextFunction) => {
      const configured =
        (roles.includes("admin") && !!env.ADMIN_TOKEN) ||
        (roles.includes("grader") && graders.size > 0) ||
        (roles.includes("recorder") && !!env.RECORDER_TOKEN);
      if (!configured)
        return next(
          new ApiError(503, "not_configured", `Set the token for ${roles.join(" or ")} access first`),
        );
      const p = identify(req);
      if (!p || !roles.includes(p.role))
        return next(new ApiError(401, "unauthorized", "Missing or wrong access token"));
      req.principal = p;
      next();
    };
}
