import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";
import { ApiFailure, isMode, PRACTICE_CHOICES as CHOICES, START_PROBLEMS, type Mode } from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { Show, useApi, useAsync } from "../state.js";
import { MODE_ICON, PageHead } from "../ui.js";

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
    <>
      <PageHead
        title={t("practice.title")}
        sub={mode === "placement" ? t("modeHelp.placement") : t("practice.choose")}
      />
      <div className="practice-layout">
        {mode !== "placement" ? (
          <div className="choices" role="radiogroup" aria-label={t("practice.choose")}>
            {CHOICES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={m === mode}
                className="choice"
                onClick={() => setParams({ mode: m })}
              >
                <span className={m === mode ? "tile" : "tile muted-tile"}>
                  <Icon name={MODE_ICON[m]} size={22} />
                </span>
                <strong>{t(`modes.${m}`)}</strong>
                <span>{t(`modeHelp.${m}`)}</span>
              </button>
            ))}
          </div>
        ) : (
          <section className="card placement-card">
            <span className="tile">
              <Icon name="compass" size={24} />
            </span>
            <h2>{t("home.placementTitle")}</h2>
            <p className="muted">{t("home.placementText")}</p>
          </section>
        )}
        <section className="card plan-card">
          <div className="card-head">
            <h2>{t(`modes.${mode}`)}</h2>
            <span className="pill brand">{t("practice.lessonPlan")}</span>
          </div>
          <Show a={preview}>
            {(p) => (
              <>
                {p.intro_line && <p className="quote">{p.intro_line}</p>}
                <div className="plan-stats">
                  <div>
                    <b>{p.minutes}</b>
                    <span>{t("practice.statMinutes")}</span>
                  </div>
                  <div>
                    <b>{p.questions}</b>
                    <span>{t("practice.statQuestions")}</span>
                  </div>
                  <div>
                    <b>{p.reviews}</b>
                    <span>{t("practice.statReviews")}</span>
                  </div>
                </div>
                {p.reviews > 0 && (
                  <p className="muted small">{t("practice.reviews", { count: p.reviews })}</p>
                )}
                {p.objectives.length > 0 && (
                  <div className="stack tight">
                    <p className="eyebrow">{t("practice.objectives")}</p>
                    <ul className="ticks">
                      {p.objectives.map((o) => (
                        <li key={o}>
                          <Icon name="check" size={18} />
                          <span>{o}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}
          </Show>
          <p className="notice">
            <Icon name="mic" size={18} />
            <span>{t("practice.micNote")}</span>
          </p>
          <button type="button" className="accent lg block" disabled={busy} onClick={() => void start()}>
            <Icon name="play" size={18} />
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
          {problem && !(START_PROBLEMS as readonly string[]).includes(problem.code) && (
            <p className="error" role="alert">
              {problem.message}
            </p>
          )}
        </section>
      </div>
    </>
  );
}
