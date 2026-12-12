import { createContext, useContext } from "react";

/** One authenticator app the staff member has set up. */
export interface TotpFactor {
  id: string;
  status: "verified" | "unverified";
  name: string | null;
}

/**
 * Two-factor sign-in for staff (Supabase Auth MFA with an authenticator app). Staff pages need aal2, and
 * approving a release needs a code from the last 15 minutes, so the console asks for one again then.
 */
export interface MfaClient {
  /** aal2 once a code has been entered in this session. */
  level(): Promise<"aal1" | "aal2">;
  factors(): Promise<TotpFactor[]>;
  /** Start adding an authenticator app: a QR code (an SVG data URL) and the secret to type in by hand. */
  enroll(): Promise<{ id: string; qr: string; secret: string }>;
  /** Check a six-digit code; the next token then carries aal2 and a fresh time for the second factor. */
  verify(factorId: string, code: string): Promise<void>;
}

const off = async () => {
  throw new Error("Sign-in isn't set up yet");
};
export const noMfa: MfaClient = {
  level: async () => "aal1",
  factors: async () => [],
  enroll: off,
  verify: off,
};

export const MfaContext = createContext<MfaClient>(noMfa);
export const useMfa = () => useContext(MfaContext);
