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
import {
  Button,
  Card,
  colors,
  CRITERION_COLOR,
  CriteriaBars,
  Divider,
  ErrorText,
  Field,
  H2,
  Icon,
  Muted,
  Options,
  P,
  PageHead,
  Pill,
  Screen,
  styles,
  Tile,
} from "../ui";
import { BandRing, MODE_ICON } from "./Home";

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
        <Card style={{ alignItems: "center", paddingVertical: 32 }}>
          <Tile icon="sparkle" size={56} />
          <H2>{t("report.title")}</H2>
          <P style={{ textAlign: "center" }}>{t("report.pending")}</P>
        </Card>
      </Screen>
    );
  return <ReportView sessionId={id} report={r.data.report} rating={r.data.rating ?? null} />;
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
  const [why, setWhy] = useState(false);
  const placement = useAsync(
    () => (report.mode === "placement" ? api.placement() : Promise.resolve({ placement: null })),
    [report.mode],
  );
  const o = report.overall;
  const label = overallLabel(o, formatBand);
  return (
    <Screen>
      <View style={styles.listRow}>
        <Tile icon={MODE_ICON[report.mode]} />
        <View style={styles.grow}>
          <PageHead title={t(`modes.${report.mode}`)} />
        </View>
      </View>
      {report.mode === "placement" && (
        <Show a={placement}>
          {(p) =>
            p.placement?.cefr ? (
              <Card style={{ backgroundColor: colors.primarySoft }}>
                <P>{t("report.placementResult", { cefr: p.placement.cefr })}</P>
              </Card>
            ) : null
          }
        </Show>
      )}
      <Card style={{ gap: 16 }}>
        <View style={[styles.listRow, { gap: 18 }]}>
          <BandRing overall={o} size={112} />
          <View style={[styles.grow, { gap: 4 }]}>
            <Text style={styles.eyebrow}>{t("report.overall")}</Text>
            <Text style={[styles.h2, { fontSize: 20 }]} accessibilityRole="header">
              {label?.kind === "band"
                ? label.text
                : label?.kind === "range"
                  ? t("report.range", { low: label.low, high: label.high })
                  : "–"}
            </Text>
            <Muted>{t("report.outOf")}</Muted>
          </View>
        </View>
        {o.band === null && (o.why_range_only?.length ?? 0) > 0 && (
          <View style={styles.gap}>
            <Button kind="link" icon="sparkle" title={t("report.whyRange")} onPress={() => setWhy(!why)} />
            {why && o.why_range_only!.map((w) => <Muted key={w}>• {w}</Muted>)}
          </View>
        )}
        <Divider />
        <CriteriaBars
          bands={Object.fromEntries(
            CRITERIA.filter((c) => report.criteria[c]).map((c) => [c, report.criteria[c]!.band]),
          )}
        />
        {report.unscored_answers > 0 && (
          <Muted>{t("report.unscored", { count: report.unscored_answers })}</Muted>
        )}
        {report.failed_answers > 0 && <Muted>{t("report.failed", { count: report.failed_answers })}</Muted>}
      </Card>
      <RateLesson key={sessionId} sessionId={sessionId} initial={rating} />
      <H2>{t("report.answers")}</H2>
      {report.answers.map((a, i) => (
        <AnswerCard key={a.turn_id} sessionId={sessionId} a={a} n={i + 1} />
      ))}
    </Screen>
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
    <Card style={{ gap: 12 }}>
      {asking ? (
        <>
          <View style={{ gap: 2 }}>
            <H2>{t("report.rateTitle")}</H2>
            <Muted>{t("report.rateSub")}</Muted>
          </View>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <View style={styles.grow}>
              <Button
                kind="secondary"
                icon="thumbUp"
                title={t("report.rateYes")}
                disabled={busy}
                onPress={() => void rate(true)}
              />
            </View>
            <View style={styles.grow}>
              <Button
                kind="secondary"
                icon="thumbDown"
                title={t("report.rateNo")}
                disabled={busy}
                onPress={() => void rate(false)}
              />
            </View>
          </View>
        </>
      ) : (
        <View style={styles.between}>
          <View style={[styles.row, styles.grow, { flexWrap: "nowrap" }]}>
            <Icon name={rating ? "thumbUp" : "thumbDown"} size={20} color={colors.primary2} />
            <P style={{ flexShrink: 1 }}>{t(rating ? "report.ratedYes" : "report.ratedNo")}</P>
          </View>
          <Button kind="link" title={t("report.rateChange")} onPress={() => setAsking(true)} />
        </View>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

function AnswerCard({ sessionId, a, n }: { sessionId: string; a: ReportAnswer; n: number }) {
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
      <View style={styles.between}>
        <View style={styles.row}>
          <Pill>{t("report.answerN", { n })}</Pill>
          {a.part && <Pill tone="muted">{t("report.part", { part: a.part })}</Pill>}
        </View>
        <Button kind="chip" icon="play" title={t("report.play")} onPress={() => void play()} />
      </View>
      {audioNote && <Muted>{audioNote}</Muted>}
      {a.question && (
        <Text style={[styles.h2, { fontSize: 16 }]}>
          {t("report.question")}: {a.question}
        </Text>
      )}
      <View style={{ backgroundColor: colors.surface2, borderRadius: 14, padding: 14 }}>
        <P>{a.transcript}</P>
      </View>
      {a.bands && (
        <View style={styles.row}>
          {CRITERIA.filter((c) => a.bands![c] !== undefined && a.bands![c] !== null).map((c) => (
            <View key={c} style={[styles.pill, { backgroundColor: colors.surface2, gap: 6 }]}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: CRITERION_COLOR[c] }} />
              <Text style={[styles.pillText, { color: colors.ink2 }]}>
                {t(`report.criteria.${c}`)} {formatBand(a.bands![c])}
              </Text>
            </View>
          ))}
        </View>
      )}
      <Divider />
      <Text style={styles.eyebrow}>{t("report.corrections")}</Text>
      {errors.length === 0 ? (
        <View style={styles.listRow}>
          <Icon name="check" size={16} color={colors.success} strokeWidth={2.4} />
          <Muted>{t("report.noCorrections")}</Muted>
        </View>
      ) : (
        errors.map(({ c, i }) => (
          <View key={i} style={fix}>
            <View style={{ gap: 4 }}>
              <Text style={styles.muted}>{t("report.youSaid")}</Text>
              <Text style={[styles.p, { color: colors.danger, textDecorationLine: "line-through" }]}>
                {c.quote}
              </Text>
            </View>
            <View style={{ gap: 4 }}>
              <Text style={styles.muted}>{t("report.tryThis")}</Text>
              <Text style={[styles.p, { color: colors.success, fontWeight: "700" }]}>
                {t("report.better", { fix: c.fix })}
              </Text>
            </View>
            <View style={styles.between}>
              <Pill tone="muted">{c.category}</Pill>
              {feedback[i] === undefined ? (
                <View style={styles.row}>
                  <Button
                    kind="icon"
                    icon="thumbUp"
                    title={t("report.helpful")}
                    onPress={() => void rate(i, true)}
                  />
                  <Button
                    kind="icon"
                    icon="thumbDown"
                    title={t("report.notHelpful")}
                    onPress={() => void rate(i, false)}
                  />
                </View>
              ) : (
                <Muted>{t("report.thanks")}</Muted>
              )}
            </View>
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
          <Button title={t("report.disputeSend")} icon="flag" onPress={() => void dispute()} />
        </>
      ) : (
        a.status === "done" && (
          <Button
            kind="link"
            icon="flag"
            color={colors.muted}
            title={t("report.dispute")}
            onPress={() => setDisputing(true)}
          />
        )
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

const fix = {
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: 16,
  padding: 14,
  gap: 10,
};
