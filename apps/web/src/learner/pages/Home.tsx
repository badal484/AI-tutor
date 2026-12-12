import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Link } from "react-router";
import { modeForGoal, type Mode, type Overall } from "@ai-tutor/core";
import { Icon, Ring } from "../icons.js";
import { formatBand, formatDate, minutes, Show, useApi, useAsync } from "../state.js";
import { MODE_ICON } from "../ui.js";

const DAY_MS = 86_400_000;
/** The lessons a learner can pick on Home, besides the one suggested for today. */
const LESSONS: Mode[] = ["ielts_coach", "ielts_mock", "interview", "everyday"];

export function Home() {
  const { t } = useTranslation();
  const api = useApi();
  const home = useAsync(() => api.home(), []);
  return (
    <Show a={home}>
      {(h) => {
        const mode = modeForGoal(h.me.profile.goal);
        const needsPlacement = !h.me.profile.cefr;
        const left = minutes(h.me.minutes.remaining_seconds);
        const examDays = h.me.profile.exam_date
          ? Math.ceil((Date.parse(h.me.profile.exam_date) - Date.parse(h.now)) / DAY_MS)
          : null;
        return (
          <>
            <header className="page-head">
              <div>
                <p className="eyebrow">{formatDate(h.now)}</p>
                <h1>
                  {h.me.display_name ? t("home.hello", { name: h.me.display_name }) : t("home.helloNoName")}
                </h1>
              </div>
            </header>

            <section className="hero">
              <div>
                <p className="eyebrow">{t("home.kicker")}</p>
                <h2 className="hero-title">
                  {needsPlacement ? t("home.placementTitle") : t(`modes.${mode}`)}
                </h2>
                <p>{needsPlacement ? t("home.placementText") : t(`modeHelp.${mode}`)}</p>
                <div className="meta">
                  <span className="pill">
                    <Icon name="clock" size={14} />
                    {t("home.lessonLength", { minutes: h.me.profile.daily_minutes || 10 })}
                  </span>
                  {h.me.profile.cefr && (
                    <span className="pill">
                      <Icon name="target" size={14} />
                      {h.me.profile.cefr}
                    </span>
                  )}
                </div>
                {needsPlacement ? (
                  <Link className="button accent lg" to="/practice?mode=placement">
                    {t("home.placementStart")}
                    <Icon name="arrowRight" />
                  </Link>
                ) : (
                  <Link className="button accent lg" to={`/practice?mode=${mode}`}>
                    <Icon name="play" size={18} />
                    {t("home.start")}
                  </Link>
                )}
              </div>
              <div className="hero-visual" aria-hidden="true">
                <div className="mic-orb">
                  <span>
                    <Icon name={needsPlacement ? MODE_ICON.placement : "mic"} size={40} />
                  </span>
                </div>
              </div>
            </section>

            <section className="card stats-strip" aria-label={t("home.kicker")}>
              <div className="stat">
                <Ring
                  value={h.me.minutes.remaining_seconds}
                  max={h.me.minutes.allowance_seconds}
                  size={52}
                  stroke={6}
                >
                  <b>{left}</b>
                </Ring>
                <div>
                  <div className="value sm">{t("home.minutesLabel")}</div>
                  <p className="label">{t("home.minutesLeft", { minutes: left })}</p>
                </div>
              </div>
              <div className="stat">
                <span className="tile grad">
                  <Icon name="flame" size={20} />
                </span>
                <div>
                  <div className="value">{h.streak_days}</div>
                  <p className="label">
                    {h.streak_days > 0 ? t("home.streak", { count: h.streak_days }) : t("home.noStreak")}
                  </p>
                </div>
              </div>
              <div className="stat">
                <span className="tile success">
                  <Icon name="repeat" size={20} />
                </span>
                <div>
                  <div className="value">{h.due_reviews}</div>
                  <p className="label">
                    {h.due_reviews > 0
                      ? t("home.dueReviews", { count: h.due_reviews })
                      : t("home.reviewsNone")}
                  </p>
                </div>
              </div>
              {examDays !== null && examDays >= 0 && (
                <div className="stat">
                  <span className="tile warning">
                    <Icon name="calendar" size={20} />
                  </span>
                  <div>
                    <div className="value">{examDays}</div>
                    <p className="label">
                      {t("home.examIn", { count: examDays })}
                      {h.me.profile.target_band !== null &&
                        ` · ${t("home.target", { band: formatBand(h.me.profile.target_band) })}`}
                    </p>
                  </div>
                </div>
              )}
            </section>

            {!needsPlacement && (
              <section aria-labelledby="more-lessons">
                <div className="section-title">
                  <h2 id="more-lessons">{t("home.moreLessons")}</h2>
                  <Link className="text-link" to="/practice">
                    {t("home.allLessons")}
                    <Icon name="chevronRight" size={16} />
                  </Link>
                </div>
                <div className="lesson-grid" style={{ marginTop: 12 }}>
                  {LESSONS.filter((m) => m !== mode).map((m) => (
                    <Link key={m} className={`lesson-card ${m}`} to={`/practice?mode=${m}`}>
                      <span className="tile">
                        <Icon name={MODE_ICON[m]} size={22} />
                      </span>
                      <h3>{t(`modes.${m}`)}</h3>
                      <p>{t(`modeHelp.${m}`)}</p>
                      <Icon name="arrowRight" size={18} className="go" />
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {h.last_report && (
              <section className="card">
                <div className="card-head">
                  <h2>{t("home.lastReport")}</h2>
                  <span className="pill">{formatDate(h.last_report.at)}</span>
                </div>
                <div className="last-lesson">
                  <BandRing overall={h.last_report.overall} size={104} />
                  <div className="grow">
                    {h.last_report.overall && (
                      <p className="lead-band">{overallText(h.last_report.overall, t)}</p>
                    )}
                    <Link className="text-link" to={`/sessions/${h.last_report.session_id}`}>
                      {t("home.viewReport")}
                      <Icon name="chevronRight" size={16} />
                    </Link>
                  </div>
                </div>
              </section>
            )}
          </>
        );
      }}
    </Show>
  );
}

/** "Overall band 6.5", or the likely range when the band isn't firm yet. */
export function overallText(o: Overall, t: TFunction): string {
  if (o.band !== null) return `${t("report.overall")} ${formatBand(o.band)}`;
  if (o.range) return t("report.range", { low: formatBand(o.range[0]), high: formatBand(o.range[1]) });
  return "–";
}

/** The overall band as a gauge out of 9; the middle of the range when only a range is known. */
export function BandRing({ overall, size = 140 }: { overall: Overall | null; size?: number }) {
  const { t } = useTranslation();
  const value = overall?.band ?? (overall?.range ? (overall.range[0] + overall.range[1]) / 2 : 0);
  const label =
    overall?.band !== null && overall?.band !== undefined
      ? formatBand(overall.band)
      : overall?.range
        ? `${formatBand(overall.range[0])}–${formatBand(overall.range[1])}`
        : "–";
  return (
    <Ring value={value} max={9} size={size} stroke={size > 120 ? 12 : 9}>
      <b className={(overall?.band ?? null) === null && overall?.range ? "range-label" : undefined}>
        {label}
      </b>
      <small>{t("report.outOf")}</small>
    </Ring>
  );
}
