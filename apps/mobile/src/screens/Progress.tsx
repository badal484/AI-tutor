import { formatBand, formatDate, type ProgressPoint } from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Show, useApi, useAsync } from "../state";
import { Card, colors, H1, H2, Muted, Screen, styles } from "../ui";

const MIN_BAND = 3;
const MAX_BAND = 9;
const HEIGHT = 160;
const y = (b: number) =>
  ((Math.min(MAX_BAND, Math.max(MIN_BAND, b)) - MIN_BAND) / (MAX_BAND - MIN_BAND)) * HEIGHT;

/** One column per scored lesson: the likely range behind, the overall band as the solid bar. */
export function BandBars({ points }: { points: ProgressPoint[] }) {
  const { t } = useTranslation();
  const pts = points.filter((p) => p.overall !== null || p.range !== null);
  return (
    <View
      accessibilityLabel={t("progress.chart")}
      style={[styles.row, { alignItems: "flex-end", height: HEIGHT }]}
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
            style={{ width: 14, height: HEIGHT, justifyContent: "flex-end" }}
          >
            {p.range && (
              <View
                style={{
                  position: "absolute",
                  bottom: y(p.range[0]),
                  height: Math.max(2, y(p.range[1]) - y(p.range[0])),
                  width: 14,
                  backgroundColor: colors.selected,
                  borderRadius: 4,
                }}
              />
            )}
            {p.overall !== null && (
              <View
                style={{ height: y(p.overall), width: 14, backgroundColor: colors.primary, borderRadius: 4 }}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}

export function Progress() {
  const { t } = useTranslation();
  const api = useApi();
  const p = useAsync(() => api.progress(), []);
  return (
    <Screen>
      <H1>{t("progress.title")}</H1>
      <Show a={p}>
        {(d) =>
          d.points.some((x) => x.overall !== null || x.range !== null) ? (
            <Card>
              <H2>{t("progress.chart")}</H2>
              <BandBars points={d.points} />
            </Card>
          ) : (
            <Muted>{t("progress.empty")}</Muted>
          )
        }
      </Show>
    </Screen>
  );
}
