import { unconfiguredAuth, type AuthClient, type AuthUser } from "@ai-tutor/core";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createContext, useContext } from "react";
import type { MfaClient, TotpFactor } from "../admin/mfa.js";

export { unconfiguredAuth, type AuthClient, type AuthUser } from "@ai-tutor/core";

export class SupabaseAuth implements AuthClient, MfaClient {
  readonly configured = true;
  private readonly sb: SupabaseClient;

  constructor(url: string, anonKey: string) {
    this.sb = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  }

  async user(): Promise<AuthUser | null> {
    const { data } = await this.sb.auth.getSession();
    const u = data.session?.user;
    return u ? { id: u.id, email: u.email ?? null } : null;
  }

  async token(): Promise<string | null> {
    const { data } = await this.sb.auth.getSession();
    return data.session?.access_token ?? null;
  }

  onChange(cb: (u: AuthUser | null) => void): () => void {
    const { data } = this.sb.auth.onAuthStateChange((_e, s) =>
      cb(s?.user ? { id: s.user.id, email: s.user.email ?? null } : null),
    );
    return () => data.subscription.unsubscribe();
  }

  async google(): Promise<void> {
    const { error } = await this.sb.auth.signInWithOAuth({
      provider: "google",
      // Staff come back to the console, everyone else to the learner app.
      options: {
        redirectTo: window.location.origin + (window.location.pathname.startsWith("/admin") ? "/admin" : ""),
      },
    });
    if (error) throw new Error(error.message);
  }

  async signOut(): Promise<void> {
    await this.sb.auth.signOut();
  }

  // Two-factor sign-in for the staff console.
  async level(): Promise<"aal1" | "aal2"> {
    const { data, error } = await this.sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) throw new Error(error.message);
    return data.currentLevel === "aal2" ? "aal2" : "aal1";
  }

  async factors(): Promise<TotpFactor[]> {
    const { data, error } = await this.sb.auth.mfa.listFactors();
    if (error) throw new Error(error.message);
    return data.totp.map((f) => ({
      id: f.id,
      status: f.status === "verified" ? "verified" : "unverified",
      name: f.friendly_name ?? null,
    }));
  }

  async enroll(): Promise<{ id: string; qr: string; secret: string }> {
    // An earlier half-finished set-up would block a new one with the same name, so clear it first.
    for (const f of await this.factors()) {
      if (f.status === "unverified") await this.sb.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await this.sb.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Authenticator app",
      issuer: "AI Tutor staff",
    });
    if (error) throw new Error(error.message);
    return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  }

  async verify(factorId: string, code: string): Promise<void> {
    const { error } = await this.sb.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw new Error(error.message);
  }
}

export function authFromEnv(): AuthClient {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && key ? new SupabaseAuth(url, key) : unconfiguredAuth;
}

export const AuthContext = createContext<AuthClient>(unconfiguredAuth);
export const useAuth = () => useContext(AuthContext);
