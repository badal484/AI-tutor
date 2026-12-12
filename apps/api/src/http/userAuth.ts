import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { ApiError } from "../lib/errors.js";

export type Role = "student" | "support" | "grader" | "admin";

export interface UserPrincipal {
  userId: string;
  email: string | null;
  role: Role;
  /** Supabase's authenticator assurance level: aal2 means two-factor sign-in in this session. */
  aal: "aal1" | "aal2";
  /** When the second factor was last used (seconds since epoch), from the amr claim. */
  mfaAt: number | null;
  claims: JWTPayload;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: UserPrincipal;
  }
}

export interface UserAuthConfig {
  /** https://<project>.supabase.co: verifies with the project's JWKS (asymmetric signing keys). */
  supabaseUrl?: string;
  /** Legacy HS256 JWT secret, for projects that still sign with a shared secret. */
  jwtSecret?: string;
  audience: string;
}

/** Looks up the stored role; the JWT says who the user is, the database says what they may do. */
export type RoleLookup = (userId: string, email: string | null) => Promise<Role | null>;

/**
 * Verifies the Supabase access token on every /v1 and /admin request (HLD security: identity and
 * access). Learners sign in with Google or email OTP in the app; the API only ever sees the JWT.
 */
export function makeUserAuth(cfg: UserAuthConfig, lookupRole: RoleLookup) {
  let key: JWTVerifyGetKey | Uint8Array | null = null;
  if (cfg.supabaseUrl) {
    key = createRemoteJWKSet(new URL("/auth/v1/.well-known/jwks.json", cfg.supabaseUrl));
  } else if (cfg.jwtSecret) {
    key = new TextEncoder().encode(cfg.jwtSecret);
  }

  async function verify(token: string): Promise<JWTPayload> {
    if (!key) throw new ApiError(503, "auth_not_configured", "Set SUPABASE_URL or SUPABASE_JWT_SECRET");
    try {
      const opts = { audience: cfg.audience };
      const { payload } =
        key instanceof Uint8Array ? await jwtVerify(token, key, opts) : await jwtVerify(token, key, opts);
      return payload;
    } catch {
      throw new ApiError(401, "invalid_token", "Sign in again");
    }
  }

  const authenticate = async (req: Request): Promise<UserPrincipal> => {
    const token = req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) throw new ApiError(401, "unauthenticated", "Sign in first");
    const claims = await verify(token);
    if (!claims.sub) throw new ApiError(401, "invalid_token", "Sign in again");
    const email = typeof claims.email === "string" ? claims.email : null;
    const role = (await lookupRole(claims.sub, email)) ?? "student";
    const amr = Array.isArray(claims.amr) ? (claims.amr as { method?: string; timestamp?: number }[]) : [];
    const mfa = amr.filter((a) => a.method === "totp" || a.method === "mfa/totp" || a.method === "webauthn");
    return {
      userId: claims.sub,
      email,
      role,
      aal: claims.aal === "aal2" ? "aal2" : "aal1",
      mfaAt: mfa.length ? Math.max(...mfa.map((a) => a.timestamp ?? 0)) : null,
      claims,
    };
  };

  /**
   * require(...roles): the signed-in user must hold one of the roles. Admin, support and grader routes
   * also need two-factor sign-in (aal2), as the security section requires for staff accounts.
   */
  const requireRole =
    (...roles: Role[]) =>
    (req: Request, _res: Response, next: NextFunction): void => {
      authenticate(req)
        .then((u) => {
          if (roles.length && !roles.includes(u.role)) {
            throw new ApiError(403, "forbidden", "You don't have access to this");
          }
          if (u.role !== "student" && roles.some((r) => r !== "student") && u.aal !== "aal2") {
            throw new ApiError(403, "mfa_required", "Staff pages need two-factor sign-in");
          }
          req.user = u;
          next();
        })
        .catch(next);
    };

  return { authenticate, requireRole, signedIn: requireRole() };
}

/** Recent 2FA (within maxAgeS), for high-risk admin actions such as approving a release. */
export function requireRecentMfa(u: UserPrincipal, maxAgeS: number, nowS = Date.now() / 1000): void {
  if (u.aal !== "aal2" || !u.mfaAt || nowS - u.mfaAt > maxAgeS) {
    throw new ApiError(403, "mfa_stale", "Confirm your second factor again to do this");
  }
}
