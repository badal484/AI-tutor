import {
  formatBand,
  formatDate,
  minutes,
  modeForGoal,
  overallLabel,
  type Mode,
  type Overall,
} from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import {
  Button,
  Card,
  CardHead,
  colors,
  Eyebrow,
  Gradient,
  H1,
  Icon,
  Muted,
  P,
  Pill,
  Ring,
  Screen,
  styles,
  Tile,
  type IconName,
  type Tone,
} from "../ui";

const DAY_MS = 86_400_000;

/** The lessons a learner can pick on Home, besides the one suggested for today, with their colours. */
const LESSONS: { mode: Mode; tone: Tone }[] = [
  { mode: "ielts_coach", tone: "brand" },
  { mode: "ielts_mock", tone: "danger" },
  { mode: "interview", tone: "warning" },
  { mode: "everyday", tone: "accent" },
];

export const MODE_ICON: Record<Mode, IconName> = {
  ielts_coach: "book",
  ielts_mock: "stopwatch",
  interview: "briefcase",
  everyday: "chat",
  placement: "compass",
};

export function Home({ navigation }: TabProps<"Home">) {
  const { t } = useTranslation();
  const api = useApi();
  const home = useAsync(() => api.home(), []);
  return (
    <Screen top>
      <Show a={home}>
        {(h) => {
          const mode = h.me.profile.cefr ? modeForGoal(h.me.profile.goal) : "placement";
          const left = minutes(h.me.minutes.remaining_seconds);
          const examDays = h.me.profile.exam_date
            ? Math.ceil((Date.parse(h.me.profile.exam_date) - Date.parse(h.now)) / DAY_MS)
            : null;
          return (
            <>
              <View style={styles.between}>
                <View style={[styles.grow, { gap: 2 }]}>
                  <Eyebrow>{formatDate(h.now)}</Eyebrow>
                  <H1>
                    {h.me.display_name ? t("home.hello", { name: h.me.display_name }) : t("home.helloNoName")}
                  </H1>
                </View>
                <Button
                  kind="icon"
                  icon="brain"
                  title={t("mobile.memoryLink")}
                  onPress={() => navigation.navigate("Memory")}
                />
              </View>

              <Gradient id="home-hero">
                <View style={styles.between}>
                  <Eyebrow style={{ color: "rgba(255,255,255,0.75)" }}>{t("home.kicker")}</Eyebrow>
                  <View style={heroOrb}>
                    <Icon name={MODE_ICON[mode]} size={26} color="#ffffff" />
                  </View>
                </View>
                <Text style={heroTitle} accessibilityRole="header">
                  {mode === "placement" ? t("home.placementTitle") : t(`modes.${mode}`)}
                </Text>
                <Text style={heroText}>
                  {mode === "placement" ? t("home.placementText") : t(`modeHelp.${mode}`)}
                </Text>
                <View style={styles.row}>
                  <Pill light icon="clock">
                    {t("home.lessonLength", { minutes: h.me.profile.daily_minutes || 10 })}
                  </Pill>
                  {h.me.profile.cefr && (
                    <Pill light icon="target">
                      {h.me.profile.cefr}
                    </Pill>
                  )}
                </View>
                <HeroButton
                  title={mode === "placement" ? t("home.placementStart") : t("home.start")}
                  icon={mode === "placement" ? "arrowRight" : "play"}
                  onPress={() => navigation.navigate("Practice", { mode })}
                />
              </Gradient>

              <Card style={[styles.listRow, { gap: 16 }]}>
                <Ring
                  value={h.me.minutes.remaining_seconds}
                  max={h.me.minutes.allowance_seconds}
                  size={70}
                  stroke={8}
                >
                  <Text style={{ fontSize: 18, fontWeight: "800", color: colors.text }}>{left}</Text>
                </Ring>
                <View style={[styles.grow, { gap: 2 }]}>
                  <Text style={styles.h2}>{t("home.minutesLabel")}</Text>
                  <Muted>{t("home.minutesLeft", { minutes: left })}</Muted>
                </View>
              </Card>

              <View style={[styles.row, { gap: 12, flexWrap: "nowrap" }]}>
                <Stat
                  icon="flame"
                  tone="brand"
                  grad
                  value={String(h.streak_days)}
                  label={h.streak_days > 0 ? t("home.streak", { count: h.streak_days }) : t("home.noStreak")}
                />
                <Stat
                  icon="repeat"
                  tone="success"
                  value={String(h.due_reviews)}
                  label={
                    h.due_reviews > 0 ? t("home.dueReviews", { count: h.due_reviews }) : t("home.reviewsNone")
                  }
                />
              </View>

              {mode !== "placement" && (
                <View style={{ gap: 12 }}>
                  <Text style={styles.h2} accessibilityRole="header">
                    {t("home.moreLessons")}
                  </Text>
                  <View style={[styles.row, { gap: 12, alignItems: "stretch" }]}>
                    {LESSONS.filter((l) => l.mode !== mode).map((l) => (
                      <Pressable
                        key={l.mode}
                        accessibilityRole="button"
                        accessibilityLabel={t(`modes.${l.mode}`)}
                        onPress={() => navigation.navigate("Practice", { mode: l.mode })}
                        style={({ pressed }) => [styles.lessonCard, pressed && styles.pressed]}
                      >
                        <Tile icon={MODE_ICON[l.mode]} tone={l.tone} size={40} />
                        <Text style={[styles.strong, { fontSize: 15 }]}>{t(`modes.${l.mode}`)}</Text>
                        <Muted>{t(`modeHelp.${l.mode}`)}</Muted>
                      </Pressable>
                    ))}
                  </View>
                </View>
              )}

              {examDays !== null && examDays >= 0 && (
                <Card style={[styles.listRow, { gap: 14 }]}>
                  <Tile icon="calendar" tone="warning" />
                  <View style={styles.grow}>
                    <Text style={styles.h2}>{t("home.examIn", { count: examDays })}</Text>
                    {h.me.profile.target_band !== null && (
                      <Muted>{t("home.target", { band: formatBand(h.me.profile.target_band) })}</Muted>
                    )}
                  </View>
                </Card>
              )}

              {h.last_report && (
                <Card>
                  <CardHead
                    title={t("home.lastReport")}
                    right={<Pill tone="muted">{formatDate(h.last_report.at)}</Pill>}
                  />
                  <View style={[styles.listRow, { gap: 16 }]}>
                    <BandRing overall={h.last_report.overall} size={84} />
                    <View style={[styles.grow, { gap: 6 }]}>
                      <LastLine overall={h.last_report.overall} />
                      <Button
                        kind="link"
                        title={t("home.viewReport")}
                        iconRight="arrowRight"
                        onPress={() => navigation.navigate("Report", { id: h.last_report!.session_id })}
                      />
                    </View>
                  </View>
                </Card>
              )}
            </>
          );
        }}
      </Show>
    </Screen>
  );
}

function LastLine({ overall }: { overall: Overall | null }) {
  const { t } = useTranslation();
  const last = overallLabel(overall, formatBand);
  if (last?.kind === "band")
    return (
      <P>
        {t("report.overall")} {last.text}
      </P>
    );
  if (last?.kind === "range") return <P>{t("report.range", { low: last.low, high: last.high })}</P>;
  return null;
}

/** The overall band in a gauge out of 9, or the likely range's midpoint. */
export function BandRing({ overall, size = 120 }: { overall: Overall | null; size?: number }) {
  const label = overallLabel(overall, formatBand);
  const value = overall?.band ?? (overall?.range ? (overall.range[0] + overall.range[1]) / 2 : 0);
  return (
    <Ring value={value} max={9} size={size} stroke={Math.round(size / 11)}>
      <Text style={{ fontSize: size * 0.27, fontWeight: "800", color: colors.text, letterSpacing: -0.5 }}>
        {label?.kind === "band" ? label.text : label?.kind === "range" ? `${label.low}–${label.high}` : "–"}
      </Text>
    </Ring>
  );
}

function Stat({
  icon,
  tone,
  value,
  label,
  grad = false,
}: {
  icon: IconName;
  tone: Tone;
  value: string;
  label: string;
  grad?: boolean;
}) {
  return (
    <Card style={{ flex: 1, gap: 10, padding: 16 }}>
      <Tile icon={icon} tone={tone} size={40} grad={grad} />
      <Text style={{ fontSize: 26, fontWeight: "800", color: colors.text }}>{value}</Text>
      <Muted>{label}</Muted>
    </Card>
  );
}

function HeroButton({ title, icon, onPress }: { title: string; icon: IconName; onPress: () => void }) {
  return (
    <View style={{ alignSelf: "stretch" }}>
      <Button kind="accent" large icon={icon} title={title} onPress={onPress} />
    </View>
  );
}

const heroTitle = { fontSize: 26, fontWeight: "800" as const, color: "#ffffff", letterSpacing: -0.5 };
const heroText = { fontSize: 15, lineHeight: 22, color: "rgba(255,255,255,0.85)" };
const heroOrb = {
  width: 52,
  height: 52,
  borderRadius: 26,
  backgroundColor: "rgba(255,255,255,0.16)",
  alignItems: "center" as const,
  justifyContent: "center" as const,
};
