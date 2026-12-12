import { formatBand, formatDate, minutes, type ProgressPoint } from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { Show, useApi, useAsync } from "../state";
import { Card, colors, CriteriaBars, Eyebrow, H2, Icon, Muted, PageHead, Screen, styles, Tile } from "../ui";

const MIN_BAND = 3;
const MAX_BAND = 9;
const HEIGHT = 170;
const GRID = [3, 5, 7, 9];
const y = (b: number) =>
  ((Math.min(MAX_BAND, Math.max(MIN_BAND, b)) - MIN_BAND) / (MAX_BAND - MIN_BAND)) * HEIGHT;
const short = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One column per scored lesson: the likely range behind, the overall band as the solid bar. */
export function BandBars({ points }: { points: ProgressPoint[] }) {
  const { t } = useTranslation();
  const pts = points.filter((p) => p.overall !== null || p.range !== null);
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <View style={{ height: HEIGHT, justifyContent: "space-between", alignItems: "flex-end" }}>
        {[...GRID].reverse().map((g) => (
          <Text key={g} style={[styles.muted, { fontSize: 11, lineHeight: 12 }]}>
            {g}
          </Text>
        ))}
      </View>
      <View style={styles.grow}>
        <View style={{ height: HEIGHT }}>
          {GRID.map((g) => (
            <View
              key={g}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: y(g),
                height: 1,
                backgroundColor: colors.border,
              }}
            />
          ))}
          <View
            accessibilityLabel={t("progress.chart")}
            style={{
              flexDirection: "row",
              alignItems: "flex-end",
              justifyContent: "space-around",
              height: HEIGHT,
            }}
          >
            {pts.map((p) => {
              const label =
                p.overall !== null
                  ? formatBand(p.overall)
                  : `${formatBand(p.range![0])}–${formatBand(p.range![1])}`;
              return (
                <View
                  key={p.session_id}
                  accessible
                  accessibilityLabel={`${formatDate(p.at)}: ${label}`}
                  style={{ width: 22, height: HEIGHT, justifyContent: "flex-end", alignItems: "center" }}
                >
                  {p.range && (
                    <View
                      style={{
                        position: "absolute",
                        bottom: y(p.range[0]),
                        height: Math.max(4, y(p.range[1]) - y(p.range[0])),
                        width: 22,
                        backgroundColor: colors.primarySoft,
                        borderRadius: 8,
                      }}
                    />
                  )}
                  {p.overall !== null && (
                    <View
                      style={{
                        height: y(p.overall),
                        width: 14,
                        backgroundColor: colors.primary,
                        borderTopLeftRadius: 7,
                        borderTopRightRadius: 7,
                      }}
                    />
                  )}
                </View>
              );
            })}
          </View>
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-around", marginTop: 8 }}>
          {pts.map((p) => (
            <Text key={p.session_id} style={[styles.muted, { fontSize: 11, width: 44, textAlign: "center" }]}>
              {short(p.at)}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
}

export function Progress() {
  const { t } = useTranslation();
  const api = useApi();
  const p = useAsync(() => api.progress(), []);
  return (
    <Screen top>
      <PageHead title={t("progress.title")} />
      <Show a={p}>
        {(d) => {
          const scored = d.points.filter((x) => x.overall !== null || x.range !== null);
          if (scored.length === 0)
            return (
              <Card style={{ alignItems: "center", paddingVertical: 32 }}>
                <Tile icon="trend" tone="muted" size={52} />
                <Muted>{t("progress.empty")}</Muted>
              </Card>
            );
          const band = (x: ProgressPoint) => x.overall ?? (x.range![0] + x.range![1]) / 2;
          const first = scored[0]!;
          const last = scored[scored.length - 1]!;
          const change = band(last) - band(first);
          const secs = scored.reduce((n, x) => n + x.scored_seconds, 0);
          return (
            <>
              <View style={[styles.row, { gap: 12, flexWrap: "nowrap" }]}>
                <Kpi label={t("progress.latest")} value={formatBand(band(last))} />
                <Kpi
                  label={t("progress.change")}
                  value={`${change >= 0 ? "+" : "−"}${formatBand(Math.abs(change))}`}
                  delta={`${formatBand(band(first))} → ${formatBand(band(last))}`}
                  up={change >= 0}
                />
              </View>
              <View style={[styles.row, { gap: 12, flexWrap: "nowrap" }]}>
                <Kpi label={t("progress.lessons")} value={String(scored.length)} />
                <Kpi label={t("progress.spoken")} value={String(minutes(secs))} />
              </View>
              <Card>
                <H2>{t("progress.chart")}</H2>
                <BandBars points={d.points} />
              </Card>
              {Object.keys(last.criteria).length > 0 && (
                <Card>
                  <H2>{t("progress.bySkill")}</H2>
                  <CriteriaBars bands={last.criteria} />
                </Card>
              )}
            </>
          );
        }}
      </Show>
    </Screen>
  );
}

function Kpi({ label, value, delta, up }: { label: string; value: string; delta?: string; up?: boolean }) {
  return (
    <Card style={{ flex: 1, gap: 6, padding: 16 }}>
      <Eyebrow>{label}</Eyebrow>
      <Text style={{ fontSize: 28, fontWeight: "800", color: colors.text, letterSpacing: -0.5 }}>
        {value}
      </Text>
      {delta && (
        <View style={[styles.listRow, { gap: 4 }]}>
          <Icon name="trend" size={14} color={up ? colors.success : colors.danger} strokeWidth={2.2} />
          <Text style={{ fontSize: 13, fontWeight: "700", color: up ? colors.success : colors.danger }}>
            {delta}
          </Text>
        </View>
      )}
    </Card>
  );
}
