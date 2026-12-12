import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { ApiFailure } from "../../api.js";
import { useApi, useMe } from "../state.js";

/** A short-lived flag on this device only; nothing about a blocked sign-up is kept on the server. */
export const BLOCK_KEY = "tutor.age_block_until";
const BLOCK_MS = 24 * 3600_000;
export const isBlocked = (now = Date.now()) => Number(localStorage.getItem(BLOCK_KEY) ?? 0) > now;

/** Neutral age check, the AI notice and consents (HLD security and global readiness). */
export function Welcome() {
  const { t } = useTranslation();
  const api = useApi();
  const { me, refresh } = useMe();
  const nav = useNavigate();
  const [year, setYear] = useState("");
  const [terms, setTerms] = useState(me.consents.terms);
  const [audio, setAudio] = useState(me.consents.audio_storage);
  const [improve, setImprove] = useState(me.consents.model_improvement);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(isBlocked());

  if (blocked)
    return (
      <section className="card narrow">
        <p>{t("welcome.underAge")}</p>
        <p className="muted">{t("welcome.blocked")}</p>
      </section>
    );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!me.adult_confirmed) {
        await api.patchProfile({
          birth_year: Number(year),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      }
      await api.consent("terms", true);
      if (audio !== me.consents.audio_storage || !me.consents.terms)
        await api.consent("audio_storage", audio);
      if (improve !== me.consents.model_improvement) await api.consent("model_improvement", improve);
      await refresh();
      void nav(me.profile.onboarding_done ? "/" : "/onboarding", { replace: true });
    } catch (err) {
      if (err instanceof ApiFailure && err.code === "under_age") {
        localStorage.setItem(BLOCK_KEY, String(Date.now() + BLOCK_MS));
        setBlocked(true);
      } else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card narrow">
      <h1>{t("welcome.title")}</h1>
      <p className="notice">{t("welcome.aiNotice")}</p>
      <form onSubmit={(e) => void submit(e)}>
        {!me.adult_confirmed && (
          <label>
            {t("welcome.birthYear")}
            <input
              inputMode="numeric"
              required
              pattern="[0-9]{4}"
              value={year}
              onChange={(e) => setYear(e.target.value)}
            />
          </label>
        )}
        <label className="check">
          <input type="checkbox" required checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          {t("welcome.terms")}
        </label>
        <label className="check">
          <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
          {t("welcome.audio")}
        </label>
        <label className="check">
          <input type="checkbox" checked={improve} onChange={(e) => setImprove(e.target.checked)} />
          {t("welcome.improve")}
        </label>
        <button type="submit" disabled={busy || !terms}>
          {t("welcome.continue")}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
