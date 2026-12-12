import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth.js";
import type { ConsentKind } from "../types.js";
import { formatDate, minutes, useApi, useMe } from "../state.js";

export const EXPORT_POLL_MS = 4000;

export function Account() {
  const { t } = useTranslation();
  const api = useApi();
  const auth = useAuth();
  const { me, refresh } = useMe();
  const [name, setName] = useState(me.display_name ?? "");
  const [daily, setDaily] = useState(String(me.profile.daily_minutes));
  const [savedProfile, setSavedProfile] = useState(false);
  const [exportId, setExportId] = useState<string | null>(null);
  const [exportUrl, setExportUrl] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guard = async (f: () => Promise<void>) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    if (!exportId || exportUrl) return;
    const h = setInterval(() => {
      void api.exportStatus(exportId).then(
        (s) => s.ready && setExportUrl(s.url),
        (e: Error) => setError(e.message),
      );
    }, EXPORT_POLL_MS);
    return () => clearInterval(h);
  }, [api, exportId, exportUrl]);

  const saveProfile = (e: FormEvent) => {
    e.preventDefault();
    setSavedProfile(false);
    void guard(async () => {
      await api.patchProfile({
        ...(name.trim() ? { display_name: name.trim() } : {}),
        daily_minutes: Number(daily),
      });
      await refresh();
      setSavedProfile(true);
    });
  };
  const toggle = (kind: ConsentKind, granted: boolean) =>
    void guard(async () => {
      await api.consent(kind, granted);
      await refresh();
    });

  if (deleted) return <p className="card">{t("account.deleteRequested")}</p>;

  return (
    <div className="stack">
      <h1>{t("account.title")}</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="card">
        <p>{t("account.plan", { plan: me.plan.code })}</p>
        <p className="muted">
          {t("account.minutes", {
            used: minutes(me.minutes.used_seconds),
            total: minutes(me.minutes.allowance_seconds),
            date: formatDate(me.minutes.period_end),
          })}
        </p>
      </section>
      <section className="card">
        <h2>{t("account.profile")}</h2>
        <form onSubmit={saveProfile}>
          <label>
            {t("onboarding.name")}
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {t("onboarding.dailyMinutes")}
            <select value={daily} onChange={(e) => setDaily(e.target.value)}>
              {[5, 10, 15, 20, 30].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">{t("account.save")}</button>
          {savedProfile && <span className="muted"> {t("account.saved")}</span>}
        </form>
      </section>
      <section className="card">
        <h2>{t("account.privacy")}</h2>
        {(
          [
            ["audio_storage", "account.consentAudio"],
            ["model_improvement", "account.consentImprove"],
            ["marketing", "account.consentMarketing"],
          ] as const
        ).map(([kind, label]) => (
          <label key={kind} className="check">
            <input
              type="checkbox"
              checked={me.consents[kind]}
              onChange={(e) => toggle(kind, e.target.checked)}
            />
            {t(label)}
          </label>
        ))}
        <div className="row">
          {exportUrl ? (
            <a className="button" href={exportUrl} download="my-data.json">
              {t("account.download")}
            </a>
          ) : exportId ? (
            <span className="muted">{t("account.exportPreparing")}</span>
          ) : (
            <button
              type="button"
              className="secondary"
              onClick={() => void guard(async () => setExportId((await api.requestExport()).job_id))}
            >
              {t("account.export")}
            </button>
          )}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void guard(async () => {
              await api.deleteAccount();
              setDeleted(true);
              await auth.signOut();
            });
          }}
        >
          <label>
            {t("account.deleteConfirm")}
            <input value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <button type="submit" className="danger" disabled={confirm !== "DELETE"}>
            {t("account.delete")}
          </button>
        </form>
      </section>
    </div>
  );
}
