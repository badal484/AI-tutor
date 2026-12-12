import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { LearnerApi } from "./client.js";
import type { LiveTransport } from "./live.js";
import type { Me } from "@ai-tutor/core";

export interface Services {
  api: LearnerApi;
  live: () => LiveTransport;
  now?: () => number;
  /** Leaves the app for a payment page; tests pass a spy instead of the real page change. */
  goTo?: (url: string) => void;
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
  return <p className="muted">{t("app.loading")}</p>;
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="error" role="alert">
      {t("app.error", { message: error.message })}{" "}
      {retry && (
        <button type="button" className="link" onClick={retry}>
          {t("app.retry")}
        </button>
      )}
    </div>
  );
}

/** Renders loading, error or the data. */
export function Show<T>({ a, children }: { a: Async<T>; children: (d: T) => ReactNode }) {
  if (a.error) return <ErrorNote error={a.error} retry={a.reload} />;
  if (a.loading || a.data === null) return <Loading />;
  return <>{children(a.data)}</>;
}

export { formatBand, formatDate, formatDateTime, minutes } from "@ai-tutor/core";
