import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { ApiFailure } from "../../api.js";
import { MODES, type Mode } from "../types.js";
import { Show, useApi, useAsync } from "../state.js";

const isMode = (v: string | null): v is Mode => !!v && (MODES as readonly string[]).includes(v);
const CHOICES: Mode[] = ["ielts_coach", "ielts_mock", "interview", "everyday"];

export function Practice() {
  const { t } = useTranslation();
  const api = useApi();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = params.get("mode");
  const mode: Mode = isMode(q) ? q : "ielts_coach";
  const preview = useAsync(() => api.nextLesson(mode), [mode]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  // One key per attempt, so a double tap or a retry after a timeout opens one session, not two.
  const [attempt, setAttempt] = useState(() => crypto.randomUUID());

  const start = async (takeover = false) => {
    setBusy(true);
    setProblem(null);
    try {
      const s = await api.startSession(mode, {
        takeover,
        idempotencyKey: takeover ? crypto.randomUUID() : attempt,
      });
      void nav(`/live/${s.session.id}`, { state: s });
    } catch (e) {
      setAttempt(crypto.randomUUID());
      setProblem(
        e instanceof ApiFailure
          ? { code: e.code, message: e.message }
          : { code: "error", message: String(e) },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <h1>{t("practice.title")}</h1>
      {mode !== "placement" && (
        <div className="choices" role="radiogroup" aria-label={t("practice.choose")}>
          {CHOICES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={m === mode}
              className={m === mode ? "choice selected" : "choice"}
              onClick={() => setParams({ mode: m })}
            >
              <strong>{t(`modes.${m}`)}</strong>
              <span>{t(`modeHelp.${m}`)}</span>
            </button>
          ))}
        </div>
      )}
      <section className="card">
        <h2>{t(`modes.${mode}`)}</h2>
        <Show a={preview}>
          {(p) => (
            <>
              {p.intro_line && <p className="lead">{p.intro_line}</p>}
              <p>{t("practice.plan", { minutes: p.minutes, questions: p.questions })}</p>
              {p.reviews > 0 && <p>{t("practice.reviews", { count: p.reviews })}</p>}
              {p.objectives.length > 0 && (
                <ul>
                  {p.objectives.map((o) => (
                    <li key={o}>{o}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Show>
        <p className="muted">{t("practice.micNote")}</p>
        <button type="button" disabled={busy} onClick={() => void start()}>
          {t("practice.start")}
        </button>
        {problem?.code === "session_active" && (
          <p className="error" role="alert">
            {t("practice.sessionOpen")}{" "}
            <button type="button" className="link" disabled={busy} onClick={() => void start(true)}>
              {t("practice.takeover")}
            </button>
          </p>
        )}
        {problem?.code === "minutes_exhausted" && (
          <p className="error" role="alert">
            {t("practice.noMinutes")}
          </p>
        )}
        {problem?.code === "mock_limit" && (
          <p className="error" role="alert">
            {t("practice.noMocks")}
          </p>
        )}
        {problem && !["session_active", "minutes_exhausted", "mock_limit"].includes(problem.code) && (
          <p className="error" role="alert">
            {problem.message}
          </p>
        )}
      </section>
    </div>
  );
}
