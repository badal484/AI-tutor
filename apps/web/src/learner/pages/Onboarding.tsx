import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import type { Goal } from "../types.js";
import { useApi, useMe } from "../state.js";

const BANDS = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9];

export function Onboarding() {
  const { t } = useTranslation();
  const api = useApi();
  const { me, refresh } = useMe();
  const nav = useNavigate();
  const [name, setName] = useState(me.display_name ?? "");
  const [goal, setGoal] = useState<Goal>(me.profile.goal ?? "ielts");
  const [exam, setExam] = useState(me.profile.exam_date ?? "");
  const [band, setBand] = useState(me.profile.target_band ? String(me.profile.target_band) : "");
  const [lang, setLang] = useState(me.profile.first_language ?? "");
  const [variety, setVariety] = useState<"international" | "us" | "uk">(me.target_variety ?? "international");
  const [daily, setDaily] = useState(String(me.profile.daily_minutes || 10));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.patchProfile({
        ...(name.trim() ? { display_name: name.trim() } : {}),
        goal,
        exam_date: goal === "ielts" && exam ? exam : null,
        target_band: goal === "ielts" && band ? Number(band) : null,
        ...(lang.trim() ? { first_language: lang.trim().slice(0, 40) } : {}),
        target_variety: variety,
        daily_minutes: Number(daily),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        onboarding_done: true,
      });
      await refresh();
      void nav("/", { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card narrow">
      <h1>{t("onboarding.title")}</h1>
      <form onSubmit={(e) => void submit(e)}>
        <label>
          {t("onboarding.name")}
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <fieldset>
          <legend>{t("onboarding.goal")}</legend>
          {(["ielts", "interview", "everyday"] as const).map((g) => (
            <label key={g} className="check">
              <input type="radio" name="goal" checked={goal === g} onChange={() => setGoal(g)} />
              {t(`onboarding.goals.${g}`)}
            </label>
          ))}
        </fieldset>
        {goal === "ielts" && (
          <div className="row">
            <label>
              {t("onboarding.examDate")}
              <input type="date" value={exam} onChange={(e) => setExam(e.target.value)} />
            </label>
            <label>
              {t("onboarding.targetBand")}
              <select value={band} onChange={(e) => setBand(e.target.value)}>
                <option value="">–</option>
                {BANDS.map((b) => (
                  <option key={b} value={b}>
                    {b.toFixed(1)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <label>
          {t("onboarding.firstLanguage")}
          <input value={lang} maxLength={40} onChange={(e) => setLang(e.target.value)} />
        </label>
        <label>
          {t("onboarding.variety")}
          <select value={variety} onChange={(e) => setVariety(e.target.value as typeof variety)}>
            {(["international", "us", "uk"] as const).map((v) => (
              <option key={v} value={v}>
                {t(`onboarding.varieties.${v}`)}
              </option>
            ))}
          </select>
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
        <button type="submit" disabled={busy}>
          {t("onboarding.save")}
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
