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

const notSetUp = async () => {
  throw new Error("Sign-in isn't set up yet");
};

/** Used when the Supabase URL or key is missing: the sign-in screen says so. */
export const unconfiguredAuth: AuthClient = {
  configured: false,
  user: async () => null,
  token: async () => null,
  onChange: () => () => undefined,
  sendCode: notSetUp,
  verifyCode: notSetUp,
  google: notSetUp,
  signOut: async () => undefined,
};
