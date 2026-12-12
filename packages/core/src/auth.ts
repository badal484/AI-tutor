export interface AuthUser {
  id: string;
  email: string | null;
}

/** Sign-in for learners: Supabase Auth with Google only. Swappable for tests. */
export interface AuthClient {
  readonly configured: boolean;
  user(): Promise<AuthUser | null>;
  token(): Promise<string | null>;
  onChange(cb: (u: AuthUser | null) => void): () => void;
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
  google: notSetUp,
  signOut: async () => undefined,
};
