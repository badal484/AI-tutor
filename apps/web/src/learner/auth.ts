import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createContext, useContext } from "react";

export interface AuthUser {
  id: string;
  email: string | null;
}

/** Sign-in for learners (LLD: Supabase Auth, Google or an emailed code). Swappable for tests. */
export interface AuthClient {
  readonly configured: boolean;
  user(): Promise<AuthUser | null>;
  token(): Promise<string | null>;
  onChange(cb: (u: AuthUser | null) => void): () => void;
  sendCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
  google(): Promise<void>;
  signOut(): Promise<void>;
}

export class SupabaseAuth implements AuthClient {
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

  async sendCode(email: string): Promise<void> {
    const { error } = await this.sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    if (error) throw new Error(error.message);
  }

  async verifyCode(email: string, code: string): Promise<void> {
    const { error } = await this.sb.auth.verifyOtp({ email, token: code, type: "email" });
    if (error) throw new Error(error.message);
  }

  async google(): Promise<void> {
    const { error } = await this.sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) throw new Error(error.message);
  }

  async signOut(): Promise<void> {
    await this.sb.auth.signOut();
  }
}

/** Used when VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY is missing: the sign-in page says so. */
export const unconfiguredAuth: AuthClient = {
  configured: false,
  user: async () => null,
  token: async () => null,
  onChange: () => () => undefined,
  sendCode: async () => {
    throw new Error("Sign-in isn't set up yet");
  },
  verifyCode: async () => {
    throw new Error("Sign-in isn't set up yet");
  },
  google: async () => {
    throw new Error("Sign-in isn't set up yet");
  },
  signOut: async () => undefined,
};

export function authFromEnv(): AuthClient {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && key ? new SupabaseAuth(url, key) : unconfiguredAuth;
}

export const AuthContext = createContext<AuthClient>(unconfiguredAuth);
export const useAuth = () => useContext(AuthContext);
