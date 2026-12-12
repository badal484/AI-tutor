import {
  CRITERIA,
  DISPUTE_REASONS,
  formatBand,
  overallLabel,
  REPORT_POLL_MS,
  type DisputeReason,
  type Report as ReportBody,
  type ReportAnswer,
} from "@ai-tutor/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import type { RootProps } from "../navigation";
import { ErrorNote, Loading, Show, useApi, useAsync, useServices } from "../state";
import { Button, Card, ErrorText, Field, H1, H2, Muted, Options, P, Screen, styles } from "../ui";

export function Report({ route }: RootProps<"Report">) {
  const { t } = useTranslation();
  const { id } = route.params;
  const api = useApi();
  const r = useAsync(() => api.report(id), [id]);

  // While the report is being written, check again every few seconds.
  useEffect(() => {
    if (!r.data?.pending) return;
    const h = setTimeout(r.reload, REPORT_POLL_MS);
    return () => clearTimeout(h);
  }, [r.data, r.reload]);

  if (r.error)
    return (
      <Screen>
        <ErrorNote error={r.error} retry={r.reload} />
      </Screen>
    );
  if (!r.data) return <Loading />;
  if (r.data.pending || !r.data.report)
    return (
      <Screen>
        <Card>
          <H2>{t("report.title")}</H2>
          <P>{t("report.pending")}</P>
        </Card>
      </Screen>
    );
  return <ReportView sessionId={id} report={r.data.report} />;
}

function ReportView({ sessionId, report }: { sessionId: string; report: ReportBody }) {
  const { t } = useTranslation();
  const api = useApi();
  const [why, setWhy] = useState(false);
  const placement = useAsync(
    () => (report.mode === "placement" ? api.placement() : Promise.resolve({ placement: null })),
    [report.mode],
  );
  const o = report.overall;
  const label = overallLabel(o, formatBand);
  return (
    <Screen>
      <H1>{t(`modes.${report.mode}`)}</H1>
      {report.mode === "placement" && (
        <Show a={placement}>
          {(p) =>
            p.placement?.cefr ? <P>{t("report.placementResult", { cefr: p.placement.cefr })}</P> : null
          }
        </Show>
      )}
      <Card>
        <H2>{t("report.overall")}</H2>
        <Text style={styles.band}>
          {label?.kind === "band"
            ? label.text
            : label?.kind === "range"
              ? t("report.range", { low: label.low, high: label.high })
              : "–"}
        </Text>
        {o.band === null && (o.why_range_only?.length ?? 0) > 0 && (
          <>
            <Button kind="link" title={t("report.whyRange")} onPress={() => setWhy(!why)} />
            {why && o.why_range_only!.map((w) => <Muted key={w}>• {w}</Muted>)}
          </>
        )}
        {CRITERIA.filter((c) => report.criteria[c]).map((c) => (
          <View key={c} style={[styles.row, { justifyContent: "space-between" }]}>
            <P>{t(`report.criteria.${c}`)}</P>
            <P>{formatBand(report.criteria[c]!.band)}</P>
          </View>
        ))}
        {report.unscored_answers > 0 && (
          <Muted>{t("report.unscored", { count: report.unscored_answers })}</Muted>
        )}
        {report.failed_answers > 0 && <Muted>{t("report.failed", { count: report.failed_answers })}</Muted>}
      </Card>
      <H2>{t("report.answers")}</H2>
      {report.answers.map((a) => (
        <AnswerCard key={a.turn_id} sessionId={sessionId} a={a} />
      ))}
    </Screen>
  );
}

function AnswerCard({ sessionId, a }: { sessionId: string; a: ReportAnswer }) {
  const { t } = useTranslation();
  const api = useApi();
  const { openUrl } = useServices();
  const [audioNote, setAudioNote] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<number, boolean>>({});
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState<DisputeReason>("score_too_low");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = a.corrections.map((c, i) => ({ c, i })).filter((x) => x.c.kind === "error");

  const play = async () => {
    setAudioNote(null);
    try {
      const src = await api.turnAudioSource(sessionId, a.idx);
      // A signed link opens in the phone's player; raw bytes need the web app's player.
      if (src.kind === "url") await openUrl(src.url);
      else setAudioNote(t("mobile.playUnavailable"));
    } catch (e) {
      setAudioNote((e as Error).message);
    }
  };
  const rate = async (i: number, helpful: boolean) => {
    try {
      await api.correctionFeedback(a.turn_id, i, helpful);
      setFeedback((f) => ({ ...f, [i]: helpful }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const dispute = async () => {
    setError(null);
    try {
      await api.dispute(a.turn_id, reason, note.trim() || undefined);
      setSent(true);
      setDisputing(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Card>
      {a.question && (
        <Muted>
          {t("report.question")}: {a.question}
        </Muted>
      )}
      <P>{a.transcript}</P>
      {a.bands && (
        <Muted>
          {CRITERIA.filter((c) => a.bands![c] !== undefined && a.bands![c] !== null)
            .map((c) => `${t(`report.criteria.${c}`)} ${formatBand(a.bands![c])}`)
            .join(" · ")}
        </Muted>
      )}
      <Button kind="secondary" title={t("report.play")} onPress={() => void play()} />
      {audioNote && <Muted>{audioNote}</Muted>}
      <H2>{t("report.corrections")}</H2>
      {errors.length === 0 ? (
        <Muted>{t("report.noCorrections")}</Muted>
      ) : (
        errors.map(({ c, i }) => (
          <View key={i} style={styles.gap}>
            <P>
              <Text style={{ textDecorationLine: "line-through" }}>{c.quote}</Text> ·{" "}
              {t("report.better", { fix: c.fix })} <Text style={styles.muted}>({c.category})</Text>
            </P>
            {feedback[i] === undefined ? (
              <View style={styles.row}>
                <Button kind="link" title={t("report.helpful")} onPress={() => void rate(i, true)} />
                <Button kind="link" title={t("report.notHelpful")} onPress={() => void rate(i, false)} />
              </View>
            ) : (
              <Muted>{t("report.thanks")}</Muted>
            )}
          </View>
        ))
      )}
      {sent ? (
        <Muted>{t("report.disputeSent")}</Muted>
      ) : disputing ? (
        <>
          <Options
            label={t("report.disputeReason")}
            options={DISPUTE_REASONS}
            value={reason}
            onChange={setReason}
            render={(r) => t(`report.disputeReasons.${r}`)}
          />
          <Field
            label={t("report.disputeNote")}
            value={note}
            onChangeText={setNote}
            maxLength={1000}
            multiline
          />
          <Button title={t("report.disputeSend")} onPress={() => void dispute()} />
        </>
      ) : (
        a.status === "done" && (
          <Button kind="link" title={t("report.dispute")} onPress={() => setDisputing(true)} />
        )
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}
