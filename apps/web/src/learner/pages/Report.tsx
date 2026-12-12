import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import type { Criterion, DisputeReason, Report as ReportBody, ReportAnswer } from "../types.js";
import { ErrorNote, formatBand, Loading, Show, useApi, useAsync } from "../state.js";

const CRITERIA: Criterion[] = ["fc", "lr", "gra", "pron"];
const REASONS: DisputeReason[] = [
  "score_too_low",
  "score_too_high",
  "wrong_transcript",
  "misheard_accent",
  "other",
];
export const REPORT_POLL_MS = 3000;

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
      <section className="card">
        <h1>{t("report.title")}</h1>
        <p>{t("report.pending")}</p>
      </section>
    );
  return <ReportView sessionId={id!} report={r.data.report} />;
}

function ReportView({ sessionId, report }: { sessionId: string; report: ReportBody }) {
  const { t } = useTranslation();
  const api = useApi();
  const placement = useAsync(
    () => (report.mode === "placement" ? api.placement() : Promise.resolve({ placement: null })),
    [report.mode],
  );
  const o = report.overall;
  return (
    <div className="stack">
      <h1>
        {t("report.title")} · {t(`modes.${report.mode}`)}
      </h1>
      {report.mode === "placement" && (
        <Show a={placement}>
          {(p) =>
            p.placement?.cefr ? (
              <p className="lead">{t("report.placementResult", { cefr: p.placement.cefr })}</p>
            ) : null
          }
        </Show>
      )}
      <section className="card">
        <h2>{t("report.overall")}</h2>
        {o.band !== null ? (
          <p className="band">{formatBand(o.band)}</p>
        ) : o.range ? (
          <p className="band">
            {t("report.range", { low: formatBand(o.range[0]), high: formatBand(o.range[1]) })}
          </p>
        ) : (
          <p className="band">–</p>
        )}
        {o.band === null && (o.why_range_only?.length ?? 0) > 0 && (
          <details>
            <summary>{t("report.whyRange")}</summary>
            <ul>
              {o.why_range_only!.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
        )}
        <dl className="criteria">
          {CRITERIA.filter((c) => report.criteria[c]).map((c) => (
            <div key={c}>
              <dt>{t(`report.criteria.${c}`)}</dt>
              <dd>{formatBand(report.criteria[c]!.band)}</dd>
            </div>
          ))}
        </dl>
        {report.unscored_answers > 0 && (
          <p className="muted">{t("report.unscored", { count: report.unscored_answers })}</p>
        )}
        {report.failed_answers > 0 && (
          <p className="muted">{t("report.failed", { count: report.failed_answers })}</p>
        )}
      </section>
      <h2>{t("report.answers")}</h2>
      {report.answers.map((a) => (
        <AnswerCard key={a.turn_id} sessionId={sessionId} a={a} />
      ))}
    </div>
  );
}

function AnswerCard({ sessionId, a }: { sessionId: string; a: ReportAnswer }) {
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
    <section className="card">
      {a.question && (
        <p className="muted">
          {t("report.question")}: {a.question}
        </p>
      )}
      <p>{a.transcript}</p>
      {a.bands && (
        <p className="bands">
          {CRITERIA.filter((c) => a.bands![c] !== undefined && a.bands![c] !== null).map((c) => (
            <span key={c}>
              {t(`report.criteria.${c}`)} {formatBand(a.bands![c])}
            </span>
          ))}
        </p>
      )}
      {audio ? (
        <audio controls src={audio} />
      ) : (
        <button type="button" className="secondary" onClick={() => void play()}>
          {t("report.play")}
        </button>
      )}
      {audioError && <p className="muted">{audioError}</p>}
      <h3>{t("report.corrections")}</h3>
      {errors.length === 0 ? (
        <p className="muted">{t("report.noCorrections")}</p>
      ) : (
        <ul className="corrections">
          {errors.map(({ c, i }) => (
            <li key={i}>
              <s>{c.quote}</s> · <span>{t("report.better", { fix: c.fix })}</span>
              <span className="muted"> ({c.category})</span>
              {feedback[i] === undefined ? (
                <span className="row">
                  <button type="button" className="link" onClick={() => void rate(i, true)}>
                    {t("report.helpful")}
                  </button>
                  <button type="button" className="link" onClick={() => void rate(i, false)}>
                    {t("report.notHelpful")}
                  </button>
                </span>
              ) : (
                <span className="muted"> {t("report.thanks")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {sent ? (
        <p className="muted">{t("report.disputeSent")}</p>
      ) : disputing ? (
        <form onSubmit={(e) => void dispute(e)}>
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
          <button type="button" className="link" onClick={() => setDisputing(true)}>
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
