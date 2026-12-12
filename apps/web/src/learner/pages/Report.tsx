import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import {
  CRITERIA,
  DISPUTE_REASONS as REASONS,
  REPORT_POLL_MS,
  type DisputeReason,
  type Report as ReportBody,
  type ReportAnswer,
} from "@ai-tutor/core";
import { Icon } from "../icons.js";
import { ErrorNote, formatBand, Loading, Show, useApi, useAsync } from "../state.js";
import { CriteriaBars, MODE_ICON, PageHead } from "../ui.js";
import { BandRing, overallText } from "./Home.js";

export function Report() {
  const { t } = useTranslation();
  const { id } = useParams();
  const api = useApi();
  const r = useAsync(() => api.report(id!), [id]);

  // While the report is being written, check again every few seconds.
  useEffect(() => {
    if (!r.data?.pending) return;
    const h = setTimeout(r.reload, REPORT_POLL_MS);
    return () => clearTimeout(h);
  }, [r.data, r.reload]);

  if (r.error) return <ErrorNote error={r.error} retry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.pending || !r.data.report)
    return (
      <>
        <PageHead title={t("report.title")} />
        <section className="card pending-card">
          <div className="wave" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
          <p>{t("report.pending")}</p>
        </section>
      </>
    );
  return <ReportView sessionId={id!} report={r.data.report} rating={r.data.rating ?? null} />;
}

function ReportView({
  sessionId,
  report,
  rating,
}: {
  sessionId: string;
  report: ReportBody;
  rating: boolean | null;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const placement = useAsync(
    () => (report.mode === "placement" ? api.placement() : Promise.resolve({ placement: null })),
    [report.mode],
  );
  const o = report.overall;
  const criteria = Object.fromEntries(CRITERIA.map((c) => [c, report.criteria[c]?.band]));
  return (
    <>
      <PageHead title={t("report.title")}>
        <span className="pill brand">
          <Icon name={MODE_ICON[report.mode]} size={14} />
          {t(`modes.${report.mode}`)}
        </span>
      </PageHead>
      {report.mode === "placement" && (
        <Show a={placement}>
          {(p) =>
            p.placement?.cefr ? (
              <p className="notice">
                <Icon name="compass" size={18} />
                <span>{t("report.placementResult", { cefr: p.placement.cefr })}</span>
              </p>
            ) : null
          }
        </Show>
      )}
      <section className="card score-card">
        <BandRing overall={o} size={168} />
        <div className="stack">
          <div>
            <p className="eyebrow">{t("report.overall")}</p>
            <h2 className="score-title">
              {o.band !== null
                ? formatBand(o.band)
                : o.range
                  ? t("report.range", { low: formatBand(o.range[0]), high: formatBand(o.range[1]) })
                  : overallText(o, t)}
            </h2>
          </div>
          {o.band === null && (o.why_range_only?.length ?? 0) > 0 && (
            <details className="why">
              <summary>{t("report.whyRange")}</summary>
              <ul>
                {o.why_range_only!.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </details>
          )}
          <CriteriaBars bands={criteria} />
          {report.unscored_answers > 0 && (
            <p className="muted small">{t("report.unscored", { count: report.unscored_answers })}</p>
          )}
          {report.failed_answers > 0 && (
            <p className="muted small">{t("report.failed", { count: report.failed_answers })}</p>
          )}
        </div>
      </section>
      <RateLesson key={sessionId} sessionId={sessionId} initial={rating} />
      <h2>{t("report.answers")}</h2>
      {report.answers.map((a, n) => (
        <AnswerCard key={a.turn_id} sessionId={sessionId} a={a} n={n + 1} />
      ))}
    </>
  );
}

/** A thumbs up or down on the whole lesson. The canary guard compares these between releases. */
function RateLesson({ sessionId, initial }: { sessionId: string; initial: boolean | null }) {
  const { t } = useTranslation();
  const api = useApi();
  const [rating, setRating] = useState<boolean | null>(initial);
  const [asking, setAsking] = useState(initial === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rate = async (helpful: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.rateLesson(sessionId, helpful);
      setRating(helpful);
      setAsking(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card rate-card" aria-label={t("report.rateTitle")}>
      {asking ? (
        <>
          <div>
            <h2>{t("report.rateTitle")}</h2>
            <p className="muted small">{t("report.rateSub")}</p>
          </div>
          <div className="row rate-actions">
            <button
              type="button"
              className="secondary"
              aria-pressed={rating === true}
              disabled={busy}
              onClick={() => void rate(true)}
            >
              <Icon name="thumbUp" size={18} />
              {t("report.rateYes")}
            </button>
            <button
              type="button"
              className="secondary"
              aria-pressed={rating === false}
              disabled={busy}
              onClick={() => void rate(false)}
            >
              <Icon name="thumbDown" size={18} />
              {t("report.rateNo")}
            </button>
          </div>
        </>
      ) : (
        <div className="rate-done">
          <Icon name={rating ? "thumbUp" : "thumbDown"} size={20} />
          <p>{t(rating ? "report.ratedYes" : "report.ratedNo")}</p>
          <button type="button" className="link" onClick={() => setAsking(true)}>
            {t("report.rateChange")}
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function AnswerCard({ sessionId, a, n }: { sessionId: string; a: ReportAnswer; n: number }) {
  const { t } = useTranslation();
  const api = useApi();
  const [audio, setAudio] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<number, boolean>>({});
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState<DisputeReason>("score_too_low");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = a.corrections.map((c, i) => ({ c, i })).filter((x) => x.c.kind === "error");

  const play = async () => {
    try {
      setAudio(await api.turnAudio(sessionId, a.idx));
    } catch (e) {
      setAudioError((e as Error).message);
    }
  };
  const rate = async (i: number, helpful: boolean) => {
    await api.correctionFeedback(a.turn_id, i, helpful);
    setFeedback((f) => ({ ...f, [i]: helpful }));
  };
  const dispute = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.dispute(a.turn_id, reason, note.trim() || undefined);
      setSent(true);
      setDisputing(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="card answer">
      <div className="card-head">
        <div className="row">
          <span className="pill">{t("report.answerN", { n })}</span>
          {a.part && <span className="pill brand">{t("report.part", { part: a.part })}</span>}
        </div>
        {audio ? null : (
          <button type="button" className="chip" onClick={() => void play()}>
            <Icon name="play" size={14} />
            {t("report.play")}
          </button>
        )}
      </div>
      {a.question && (
        <p className="q">
          <span className="sr-only">{t("report.question")}: </span>
          {a.question}
        </p>
      )}
      <p className="transcript">{a.transcript}</p>
      {audio && <audio controls src={audio} />}
      {audioError && <p className="muted small">{audioError}</p>}
      {a.bands && (
        <div className="band-chips">
          {CRITERIA.filter((c) => a.bands![c] !== undefined && a.bands![c] !== null).map((c) => (
            <span key={c}>
              <i className={`dot ${c}`} />
              {t(`report.criteria.${c}`)} <b>{formatBand(a.bands![c])}</b>
            </span>
          ))}
        </div>
      )}
      <h3>{t("report.corrections")}</h3>
      {errors.length === 0 ? (
        <p className="muted">{t("report.noCorrections")}</p>
      ) : (
        <ul className="fix-list">
          {errors.map(({ c, i }) => (
            <li key={i} className="fix">
              <div className="fix-said">
                <small>{t("report.youSaid")}</small>
                <s>{c.quote}</s>
              </div>
              <div className="fix-better">
                <small>{t("report.tryThis")}</small>
                <span>{t("report.better", { fix: c.fix })}</span>
              </div>
              <span className="why">{c.category}</span>
              <div className="votes">
                {feedback[i] === undefined ? (
                  <>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t("report.helpful")}
                      title={t("report.helpful")}
                      onClick={() => void rate(i, true)}
                    >
                      <Icon name="thumbUp" size={18} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t("report.notHelpful")}
                      title={t("report.notHelpful")}
                      onClick={() => void rate(i, false)}
                    >
                      <Icon name="thumbDown" size={18} />
                    </button>
                  </>
                ) : (
                  <span className="muted small">{t("report.thanks")}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {sent ? (
        <p className="muted">{t("report.disputeSent")}</p>
      ) : disputing ? (
        <form className="dispute" onSubmit={(e) => void dispute(e)}>
          <label>
            {t("report.disputeReason")}
            <select value={reason} onChange={(e) => setReason(e.target.value as DisputeReason)}>
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`report.disputeReasons.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("report.disputeNote")}
            <textarea maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit">{t("report.disputeSend")}</button>
        </form>
      ) : (
        a.status === "done" && (
          <button type="button" className="link quiet" onClick={() => setDisputing(true)}>
            <Icon name="flag" size={16} />
            {t("report.dispute")}
          </button>
        )
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
