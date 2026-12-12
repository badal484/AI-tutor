import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import type { Goal, Mode } from "../types.js";
import { formatBand, formatDate, minutes, Show, useApi, useAsync } from "../state.js";

export const modeForGoal = (g: Goal | null): Mode =>
  g === "interview" ? "interview" : g === "everyday" ? "everyday" : "ielts_coach";

export function Home() {
  const { t } = useTranslation();
  const api = useApi();
  const home = useAsync(() => api.home(), []);
  return (
    <Show a={home}>
      {(h) => {
        const mode = modeForGoal(h.me.profile.goal);
        const needsPlacement = !h.me.profile.cefr;
        return (
          <div className="stack">
            <h1>
              {h.me.display_name ? t("home.hello", { name: h.me.display_name }) : t("home.helloNoName")}
            </h1>
            <div className="stats">
              <div className="stat">
                {t("home.minutesLeft", { minutes: minutes(h.me.minutes.remaining_seconds) })}
              </div>
              <div className="stat">
                {h.streak_days > 0 ? t("home.streak", { count: h.streak_days }) : t("home.noStreak")}
              </div>
              {h.due_reviews > 0 && (
                <div className="stat">{t("home.dueReviews", { count: h.due_reviews })}</div>
              )}
            </div>
            {needsPlacement ? (
              <section className="card">
                <h2>{t("home.placementTitle")}</h2>
                <p>{t("home.placementText")}</p>
                <Link className="button" to="/practice?mode=placement">
                  {t("home.placementStart")}
                </Link>
              </section>
            ) : (
              <section className="card">
                <h2>{t("home.nextLesson")}</h2>
                <p>
                  <strong>{t(`modes.${mode}`)}</strong> · {t(`modeHelp.${mode}`)}
                </p>
                <Link className="button" to={`/practice?mode=${mode}`}>
                  {t("home.start")}
                </Link>
              </section>
            )}
            {h.last_report && (
              <section className="card">
                <h2>{t("home.lastReport")}</h2>
                <p>
                  {formatDate(h.last_report.at)}
                  {h.last_report.overall && (
                    <>
                      {" · "}
                      {h.last_report.overall.band !== null
                        ? `${t("report.overall")} ${formatBand(h.last_report.overall.band)}`
                        : h.last_report.overall.range
                          ? t("report.range", {
                              low: formatBand(h.last_report.overall.range[0]),
                              high: formatBand(h.last_report.overall.range[1]),
                            })
                          : null}
                    </>
                  )}
                </p>
                <Link to={`/sessions/${h.last_report.session_id}`}>{t("home.viewReport")}</Link>
              </section>
            )}
          </div>
        );
      }}
    </Show>
  );
}
