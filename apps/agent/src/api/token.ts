import { createHmac } from "node:crypto";

/**
 * The service token the API checks on /internal calls: base64url(JSON claims) + "." + base64url(HMAC).
 * The agent shares INTERNAL_SERVICE_SECRET with the API and signs a fresh token for every call, so a
 * token never outlives its 5-minute expiry. Bootstrap is signed with epoch null; it returns the epoch.
 */
export function signServiceToken(
  secret: string,
  claims: { sid: string; epoch: number | null },
  ttlS = 300,
  nowS = Date.now() / 1000,
): string {
  const body = Buffer.from(JSON.stringify({ ...claims, exp: Math.floor(nowS + ttlS) })).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
