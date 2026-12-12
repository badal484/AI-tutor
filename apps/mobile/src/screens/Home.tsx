import { formatBand, formatDate, minutes, modeForGoal, overallLabel } from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import { Button, Card, H1, H2, Muted, P, Screen, styles } from "../ui";
import { View } from "react-native";

export function Home({ navigation }: TabProps<"Home">) {
  const { t } = useTranslation();
  const api = useApi();
  const home = useAsync(() => api.home(), []);
  return (
    <Screen>
      <Show a={home}>
        {(h) => {
          const mode = h.me.profile.cefr ? modeForGoal(h.me.profile.goal) : "placement";
          const last = h.last_report ? overallLabel(h.last_report.overall, formatBand) : null;
          return (
            <>
              <H1>
                {h.me.display_name ? t("home.hello", { name: h.me.display_name }) : t("home.helloNoName")}
              </H1>
              <View style={styles.gap}>
                <Muted>{t("home.minutesLeft", { minutes: minutes(h.me.minutes.remaining_seconds) })}</Muted>
                <Muted>
                  {h.streak_days > 0 ? t("home.streak", { count: h.streak_days }) : t("home.noStreak")}
                </Muted>
                {h.due_reviews > 0 && <Muted>{t("home.dueReviews", { count: h.due_reviews })}</Muted>}
              </View>
              {mode === "placement" ? (
                <Card>
                  <H2>{t("home.placementTitle")}</H2>
                  <P>{t("home.placementText")}</P>
                  <Button
                    title={t("home.placementStart")}
                    onPress={() => navigation.navigate("Practice", { mode: "placement" })}
                  />
                </Card>
              ) : (
                <Card>
                  <H2>{t("home.nextLesson")}</H2>
                  <P>
                    {t(`modes.${mode}`)} · {t(`modeHelp.${mode}`)}
                  </P>
                  <Button title={t("home.start")} onPress={() => navigation.navigate("Practice", { mode })} />
                </Card>
              )}
              {h.last_report && (
                <Card>
                  <H2>{t("home.lastReport")}</H2>
                  <P>
                    {formatDate(h.last_report.at)}
                    {last?.kind === "band" && ` · ${t("report.overall")} ${last.text}`}
                    {last?.kind === "range" && ` · ${t("report.range", { low: last.low, high: last.high })}`}
                  </P>
                  <Button
                    kind="link"
                    title={t("home.viewReport")}
                    onPress={() => navigation.navigate("Report", { id: h.last_report!.session_id })}
                  />
                </Card>
              )}
              <Button
                kind="link"
                title={t("mobile.memoryLink")}
                onPress={() => navigation.navigate("Memory")}
              />
            </>
          );
        }}
      </Show>
    </Screen>
  );
}
