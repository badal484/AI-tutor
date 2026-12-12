import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { ApiError } from "../lib/errors.js";

/**
 * Service token for the voice agent's /internal calls (HLD security): HMAC-SHA256 with a 5-minute
 * expiry, the session id and the agent's epoch in the claims; never the learner's JWT. The agent and
 * the API share INTERNAL_SERVICE_SECRET. Format: base64url(JSON claims) + "." + base64url(signature).
 */
export interface ServiceClaims {
  sid: string; // session id
  epoch: number | null; // null only for the bootstrap call, which assigns the epoch
  exp: number; // seconds since epoch
}

const b64 = (b: Buffer): string => b.toString("base64url");

export function signServiceToken(
  secret: string,
  claims: Omit<ServiceClaims, "exp">,
  ttlS = 300,
  nowS = Date.now() / 1000,
): string {
  const body = b64(Buffer.from(JSON.stringify({ ...claims, exp: Math.floor(nowS + ttlS) })));
  const sig = b64(createHmac("sha256", secret).update(body).digest());
  return `${body}.${sig}`;
}

export function verifyServiceToken(secret: string, token: string, nowS = Date.now() / 1000): ServiceClaims {
  const [body, sig] = token.split(".");
  if (!body || !sig) throw new ApiError(401, "invalid_service_token", "Malformed service token");
  const expected = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    throw new ApiError(401, "invalid_service_token", "Bad signature");
  }
  const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ServiceClaims;
  if (typeof claims.exp !== "number" || claims.exp < nowS) {
    throw new ApiError(401, "service_token_expired", "Service token expired");
  }
  return claims;
}

declare module "express-serve-static-core" {
  interface Request {
    service?: ServiceClaims;
  }
}

/** The service token's sid for the offline gate runner; session ids are UUIDs, so it can't clash. */
export const GATE_SID = "gate";

/** Guards /internal/gate/*: a token signed for the gate runner, never a session's. */
export function requireGate(secret: string | undefined) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (!secret) throw new ApiError(503, "internal_not_configured", "INTERNAL_SERVICE_SECRET is not set");
      const token = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const claims = verifyServiceToken(secret, token);
      if (claims.sid !== GATE_SID)
        throw new ApiError(403, "not_gate_runner", "Token is not for the gate runner");
      req.service = claims;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Guards /internal/sessions/:id/*: the token must be for this session. */
export function requireService(secret: string | undefined) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (!secret) throw new ApiError(503, "internal_not_configured", "INTERNAL_SERVICE_SECRET is not set");
      const token = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      const claims = verifyServiceToken(secret, token);
      if (req.params.id && claims.sid !== req.params.id) {
        throw new ApiError(403, "wrong_session", "Token is for another session");
      }
      req.service = claims;
      next();
    } catch (err) {
      next(err);
    }
  };
}
