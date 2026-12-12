import { ApiFailure, isMode, PRACTICE_CHOICES, START_PROBLEMS, type Mode } from "@ai-tutor/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import { Button, Card, ErrorText, H1, H2, Muted, P, Screen, styles } from "../ui";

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
    <Screen>
      <H1>{t("practice.title")}</H1>
      {mode !== "placement" && (
        <View accessibilityRole="radiogroup" accessibilityLabel={t("practice.choose")} style={styles.gap}>
          {PRACTICE_CHOICES.map((m) => (
            <Pressable
              key={m}
              accessibilityRole="radio"
              accessibilityState={{ checked: m === mode }}
              onPress={() => navigation.setParams({ mode: m })}
              style={[styles.option, m === mode && styles.optionSelected]}
            >
              <Text style={styles.h2}>{t(`modes.${m}`)}</Text>
              <Text style={styles.muted}>{t(`modeHelp.${m}`)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <Card>
        <H2>{t(`modes.${mode}`)}</H2>
        <Show a={preview}>
          {(p) => (
            <>
              {p.intro_line && <P>{p.intro_line}</P>}
              <P>{t("practice.plan", { minutes: p.minutes, questions: p.questions })}</P>
              {p.reviews > 0 && <P>{t("practice.reviews", { count: p.reviews })}</P>}
              {p.objectives.map((o) => (
                <P key={o}>• {o}</P>
              ))}
            </>
          )}
        </Show>
        <Muted>{t("practice.micNote")}</Muted>
        <Button title={t("practice.start")} disabled={busy} onPress={() => void start()} />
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
