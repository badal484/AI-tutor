import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth.js";
import {
  ACCOUNT_CONSENTS,
  DAILY_MINUTES,
  EXPORT_POLL_MS,
  formatHour,
  NO_REMINDER,
  REMINDER_HOURS,
  type ConsentKind,
} from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { formatDate, minutes, useApi, useMe } from "../state.js";
import { Avatar, Bar, PageHead, planLabel } from "../ui.js";
import { BillingReturnNote } from "./Plans.js";

export function Account() {
  const { t } = useTranslation();
  const api = useApi();
  const auth = useAuth();
  const { me, refresh } = useMe();
  const [name, setName] = useState(me.display_name ?? "");
  const [daily, setDaily] = useState(String(me.profile.daily_minutes));
  const [reminder, setReminder] = useState(String(me.reminder_hour ?? NO_REMINDER));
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
        reminder_hour: Number(reminder) === NO_REMINDER ? null : Number(reminder),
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
    <>
      <PageHead title={t("account.title")} />
      <BillingReturnNote />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <section className="card profile-card">
        <Avatar name={me.display_name ?? me.email} large />
        <div className="grow">
          <h2>{me.display_name ?? t("home.helloNoName")}</h2>
          {me.email && <p className="muted">{me.email}</p>}
        </div>
        <span className="pill brand">{t("account.planName", { plan: planLabel(me.plan.code) })}</span>
      </section>
      <div className="grid-2">
        <section className="card">
          <div className="card-head">
            <div>
              <p className="eyebrow">{t("account.planName", { plan: planLabel(me.plan.code) })}</p>
              <h2>{t("account.minutesTitle")}</h2>
            </div>
            <span className="tile">
              <Icon name="clock" size={20} />
            </span>
          </div>
          <div className="big-num">
            {minutes(me.minutes.remaining_seconds)}
            <span className="unit"> / {minutes(me.minutes.allowance_seconds)} min</span>
          </div>
          <Bar value={me.minutes.used_seconds} max={me.minutes.allowance_seconds} />
          <p className="muted small">
            {t("account.minutes", {
              used: minutes(me.minutes.used_seconds),
              total: minutes(me.minutes.allowance_seconds),
              date: formatDate(me.minutes.period_end),
            })}
          </p>
          <div className="actions">
            <Link to="/plans" className={me.plan.code === "free" ? "button accent" : "button secondary"}>
              {me.plan.code === "free" ? t("billing.seePlans") : t("billing.manage")}
            </Link>
          </div>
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
                {DAILY_MINUTES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("account.reminder")}
              <select value={reminder} onChange={(e) => setReminder(e.target.value)}>
                <option value={NO_REMINDER}>{t("account.reminderOff")}</option>
                {/* A reminder set to another hour elsewhere stays selectable. */}
                {[
                  ...new Set([
                    ...REMINDER_HOURS,
                    ...(me.reminder_hour === null || me.reminder_hour === undefined
                      ? []
                      : [me.reminder_hour]),
                  ]),
                ]
                  .sort((a, b) => a - b)
                  .map((h) => (
                    <option key={h} value={h}>
                      {formatHour(h)}
                    </option>
                  ))}
              </select>
              <span className="muted small hint">{t("account.reminderHint")}</span>
            </label>
            <div className="row">
              <button type="submit">{t("account.save")}</button>
              {savedProfile && (
                <span className="saved">
                  <Icon name="check" size={16} /> {t("account.saved")}
                </span>
              )}
            </div>
          </form>
        </section>
      </div>
      <section className="card">
        <div className="card-head">
          <h2>{t("account.privacy")}</h2>
          <span className="tile success">
            <Icon name="shield" size={20} />
          </span>
        </div>
        <div>
          {ACCOUNT_CONSENTS.map(([kind, label]) => (
            <label key={kind} className="switch">
              {t(label)}
              <input
                type="checkbox"
                checked={me.consents[kind]}
                onChange={(e) => toggle(kind, e.target.checked)}
              />
            </label>
          ))}
        </div>
      </section>
      <div className="grid-2">
        <section className="card">
          <h2>{t("account.data")}</h2>
          <p className="muted">{t("account.dataText")}</p>
          <div className="row">
            {exportUrl ? (
              <a className="button" href={exportUrl} download="my-data.json">
                <Icon name="download" size={18} />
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
                <Icon name="download" size={18} />
                {t("account.export")}
              </button>
            )}
          </div>
        </section>
        <section className="card danger-zone">
          <h2>{t("account.danger")}</h2>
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
              <Icon name="trash" size={18} />
              {t("account.delete")}
            </button>
          </form>
        </section>
      </div>
    </>
  );
}
