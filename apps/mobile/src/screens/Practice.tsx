import { ApiFailure, isMode, PRACTICE_CHOICES, START_PROBLEMS, type Mode } from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { MODE_ICON } from "./Home";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import { Button, Card, colors, ErrorText, H2, Icon, Muted, P, PageHead, Screen, styles, Tile } from "../ui";

export function Practice({ navigation, route }: TabProps<"Practice">) {
  const { t } = useTranslation();
  const api = useApi();
  const asked = route.params?.mode;
  const mode: Mode = isMode(asked) ? asked : "ielts_coach";
  const preview = useAsync(() => api.nextLesson(mode), [mode]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  // One key per attempt, so a double tap or a retry after a timeout opens one session, not two.
  const [attempt, setAttempt] = useState(() => api.newId());

  const start = async (takeover = false) => {
    setBusy(true);
    setProblem(null);
    try {
      const started = await api.startSession(mode, {
        takeover,
        idempotencyKey: takeover ? api.newId() : attempt,
      });
      setAttempt(api.newId());
      navigation.navigate("Live", { started });
    } catch (e) {
      setAttempt(api.newId());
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
    <Screen top>
      <PageHead
        title={t("practice.title")}
        {...(mode !== "placement" ? { sub: t("practice.choose") } : {})}
      />
      {mode !== "placement" && (
        <View accessibilityRole="radiogroup" accessibilityLabel={t("practice.choose")} style={styles.gap}>
          {PRACTICE_CHOICES.map((m) => {
            const on = m === mode;
            return (
              <Pressable
                key={m}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => navigation.setParams({ mode: m })}
                style={[
                  styles.card,
                  styles.listRow,
                  { padding: 14 },
                  on && styles.optionSelected,
                  on && { borderWidth: 1.5 },
                ]}
              >
                <Tile icon={MODE_ICON[m]} tone={on ? "brand" : "muted"} />
                <View style={[styles.grow, { gap: 2 }]}>
                  <Text style={[styles.h2, { fontSize: 16 }]}>{t(`modes.${m}`)}</Text>
                  <Text style={styles.muted}>{t(`modeHelp.${m}`)}</Text>
                </View>
                <View
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 11,
                    borderWidth: 2,
                    borderColor: on ? colors.primary : colors.border,
                    backgroundColor: on ? colors.primary : "transparent",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {on && <Icon name="check" size={13} color="#ffffff" strokeWidth={3} />}
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
      <Card>
        <View style={styles.listRow}>
          <Tile icon={MODE_ICON[mode]} />
          <View style={styles.grow}>
            <Muted>{t("practice.lessonPlan")}</Muted>
            <H2>{t(`modes.${mode}`)}</H2>
          </View>
        </View>
        <Show a={preview}>
          {(p) => (
            <>
              {p.intro_line && (
                <View style={quote}>
                  <P style={{ fontStyle: "italic" }}>{p.intro_line}</P>
                </View>
              )}
              <View style={[styles.row, { flexWrap: "nowrap", gap: 10 }]}>
                <PlanStat value={p.minutes} label={t("practice.statMinutes")} />
                <PlanStat value={p.questions} label={t("practice.statQuestions")} />
                <PlanStat value={p.reviews} label={t("practice.statReviews")} />
              </View>
              <Muted>{t("practice.plan", { minutes: p.minutes, questions: p.questions })}</Muted>
              {p.reviews > 0 && <P>{t("practice.reviews", { count: p.reviews })}</P>}
              {p.objectives.length > 0 && (
                <View style={styles.gap}>
                  <Text style={styles.label}>{t("practice.objectives")}</Text>
                  {p.objectives.map((o) => (
                    <View key={o} style={[styles.listRow, { alignItems: "flex-start", gap: 10 }]}>
                      <View style={tick}>
                        <Icon name="check" size={12} color={colors.success} strokeWidth={3} />
                      </View>
                      <P style={styles.grow}>{o}</P>
                    </View>
                  ))}
                </View>
              )}
            </>
          )}
        </Show>
        <View style={[styles.listRow, { gap: 8 }]}>
          <Icon name="mic" size={16} color={colors.muted} />
          <Muted style={styles.grow}>{t("practice.micNote")}</Muted>
        </View>
        <Button title={t("practice.start")} icon="play" large disabled={busy} onPress={() => void start()} />
        {problem?.code === "session_active" && (
          <>
            <ErrorText>{t("practice.sessionOpen")}</ErrorText>
            <Button
              kind="link"
              title={t("practice.takeover")}
              disabled={busy}
              onPress={() => void start(true)}
            />
          </>
        )}
        {problem?.code === "minutes_exhausted" && <ErrorText>{t("practice.noMinutes")}</ErrorText>}
        {problem?.code === "mock_limit" && <ErrorText>{t("practice.noMocks")}</ErrorText>}
        {problem && !(START_PROBLEMS as readonly string[]).includes(problem.code) && (
          <ErrorText>{problem.message}</ErrorText>
        )}
      </Card>
    </Screen>
  );
}

function PlanStat({ value, label }: { value: number; label: string }) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface2, borderRadius: 14, padding: 12, gap: 2 }}>
      <Text style={{ fontSize: 22, fontWeight: "800", color: colors.text }}>{value}</Text>
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

const quote = { borderLeftWidth: 3, borderLeftColor: colors.primary, paddingLeft: 12 };
const tick = {
  width: 20,
  height: 20,
  borderRadius: 10,
  marginTop: 2,
  backgroundColor: colors.successSoft,
  alignItems: "center" as const,
  justifyContent: "center" as const,
};
