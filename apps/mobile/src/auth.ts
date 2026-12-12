import { unconfiguredAuth, type AuthClient, type AuthUser } from "@ai-tutor/core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AppState, Linking } from "react-native";
import { config } from "./config";

/**
 * Supabase Auth on the phone: the session is kept in AsyncStorage, refreshed while the app is in
 * the foreground, and Google sign-in comes back through the aitutor:// link (PKCE flow).
 */
export class SupabaseMobileAuth implements AuthClient {
  readonly configured = true;
  private readonly sb: SupabaseClient;

  constructor(url: string, anonKey: string) {
    this.sb = createClient(url, anonKey, {
      auth: {
        storage: AsyncStorage,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        flowType: "pkce",
      },
    });
    AppState.addEventListener("change", (s) =>
      s === "active" ? void this.sb.auth.startAutoRefresh() : void this.sb.auth.stopAutoRefresh(),
    );
    Linking.addEventListener("url", ({ url }) => void this.handleLink(url));
    void Linking.getInitialURL().then((url) => {
      if (url) void this.handleLink(url);
    });
  }

  /** Finishes Google sign-in when the browser sends the learner back to the app. */
  async handleLink(url: string): Promise<void> {
    if (!url.startsWith(config.authRedirect)) return;
    const code = new URL(url).searchParams.get("code");
    if (code) await this.sb.auth.exchangeCodeForSession(code);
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
    const { data, error } = await this.sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: config.authRedirect, skipBrowserRedirect: true },
    });
    if (error) throw new Error(error.message);
    if (data.url) await Linking.openURL(data.url);
  }

  async signOut(): Promise<void> {
    await this.sb.auth.signOut();
  }
}

export function authFromConfig(): AuthClient {
  return config.supabaseUrl && config.supabaseAnonKey
    ? new SupabaseMobileAuth(config.supabaseUrl, config.supabaseAnonKey)
    : unconfiguredAuth;
}
