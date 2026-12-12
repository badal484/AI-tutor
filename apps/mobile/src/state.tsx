import type { LearnerCoreApi, LiveTransport, Me } from "@ai-tutor/core";
import type { PurchaseStore } from "./purchases";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, View } from "react-native";
import { Button, ErrorText, styles } from "./ui";

export interface Services {
  api: LearnerCoreApi;
  live: () => LiveTransport;
  /** Opens a link in the phone's browser or player. */
  openUrl: (url: string) => Promise<void>;
  /** Hands text to the system share sheet. */
  share: (title: string, text: string) => Promise<void>;
  /** Opens this app's page in the phone's settings. */
  openSettings: () => Promise<void>;
  /** Device-local flags, such as the age-check block (AsyncStorage in the app). */
  store: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> };
  now?: () => number;
  /** The App Store or Google Play; absent where the phone can't sell plans (the preview, or no store). */
  purchases?: PurchaseStore;
  /** Phone notifications through Firebase; absent where the build has no Firebase project. */
  push?: PushService;
}

export interface PushService {
  readonly platform: "ios" | "android";
  /** Whether the phone already lets this app show notifications, without asking. */
  allowed(): Promise<boolean>;
  /** Shows the system question (only the first time on most phones); true when notifications are allowed. */
  ask(): Promise<boolean>;
  /** This phone's notification token, or null when none can be had. */
  token(): Promise<string | null>;
  /** Calls back when the token changes; returns a function that stops listening. */
  onToken(listener: (token: string) => void): () => void;
}

/** Hands this phone's token to the server; quietly does nothing when there is none. */
export async function registerPush(api: LearnerCoreApi, push: PushService): Promise<void> {
  const token = await push.token();
  if (token) await api.registerPushToken(token, push.platform);
}

/** Unlinks this phone from the account, so its reminders stop reaching the phone; quiet on failure. */
export async function unregisterPush(api: LearnerCoreApi, push: PushService | undefined): Promise<void> {
  if (!push) return;
  const token = await push.token().catch(() => null);
  if (token) await api.unregisterPushToken(token).catch(() => undefined);
}

export const ServicesContext = createContext<Services | null>(null);
export function useServices(): Services {
  const s = useContext(ServicesContext);
  if (!s) throw new Error("ServicesContext missing");
  return s;
}
export const useApi = () => useServices().api;

export interface MeState {
  me: Me;
  refresh(): Promise<void>;
}
export const MeContext = createContext<MeState | null>(null);
export function useMe(): MeState {
  const m = useContext(MeContext);
  if (!m) throw new Error("MeContext missing");
  return m;
}

export interface Async<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload(): void;
}

/** Load something once per `deps` change; stale answers from an earlier load are ignored. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: Error | null; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    fn().then(
      (data) => mine === seq.current && setState({ data, error: null, loading: false }),
      (error: Error) => mine === seq.current && setState({ data: null, error, loading: false }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

export function Loading() {
  const { t } = useTranslation();
  return (
    <View style={styles.center} accessibilityLabel={t("app.loading")}>
      <ActivityIndicator />
    </View>
  );
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.gap}>
      <ErrorText>{t("app.error", { message: error.message })}</ErrorText>
      {retry && <Button kind="link" title={t("app.retry")} onPress={retry} />}
    </View>
  );
}

/** Renders loading, error or the data. */
export function Show<T>({ a, children }: { a: Async<T>; children: (d: T) => ReactNode }) {
  if (a.error) return <ErrorNote error={a.error} retry={a.reload} />;
  if (a.loading || a.data === null) return <Loading />;
  return <>{children(a.data)}</>;
}

/** Runs an action, keeps a busy flag and the error message, for forms. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}
