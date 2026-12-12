import { Platform } from "react-native";

// Metro and Babel replace these with literal strings; there is no Node `process` on the phone.
declare const process: { env: Record<string, string | undefined> };

/**
 * Build settings, inlined from the shell's environment when Metro bundles (see babel.config.js).
 * Nothing secret goes here: the Supabase anon key is public by design and the API checks every token.
 */
const env = {
  API_URL: process.env.API_URL,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
};

/** The Android emulator reaches the host computer at 10.0.2.2, the iOS simulator at localhost. */
const localApi = Platform.OS === "android" ? "http://10.0.2.2:8080" : "http://localhost:8080";

export const config = {
  apiUrl: (env.API_URL || localApi).replace(/\/$/, ""),
  supabaseUrl: env.SUPABASE_URL || null,
  supabaseAnonKey: env.SUPABASE_ANON_KEY || null,
  /** Where Google sign-in returns to; add it to Supabase Auth's redirect URLs. */
  authRedirect: "aitutor://auth-callback",
  /** The Android application id, for opening this app's page in Google Play's subscriptions. */
  androidPackage: "com.aitutor",
};
