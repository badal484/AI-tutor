import { formatDateTime, minutes } from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import { Card, colors, Divider, Icon, Muted, PageHead, Pill, Screen, styles, Tile } from "../ui";
import { MODE_ICON } from "./Home";

export function History({ navigation }: TabProps<"History">) {
  const { t } = useTranslation();
  const api = useApi();
  const list = useAsync(() => api.sessions(), []);
  return (
    <Screen top>
      <PageHead title={t("history.title")} />
      <Show a={list}>
        {(l) =>
          l.items.length === 0 ? (
            <Card style={{ alignItems: "center", paddingVertical: 32 }}>
              <Tile icon="clock" tone="muted" size={52} />
              <Muted>{t("history.empty")}</Muted>
            </Card>
          ) : (
            <Card style={{ paddingVertical: 4, gap: 0 }}>
              {l.items.map((s, i) => {
                const ready = s.report_status === "ready";
                const status = ready ? t("history.status.ready") : t("history.status.pending");
                const body = (
                  <>
                    <Tile icon={MODE_ICON[s.mode]} tone={ready ? "brand" : "muted"} />
                    <View style={[styles.grow, { gap: 2 }]}>
                      <Text style={[styles.h2, { fontSize: 16 }]} numberOfLines={1}>
                        {t(`modes.${s.mode}`)}
                      </Text>
                      <Muted>
                        {formatDateTime(s.created_at)} · {minutes(s.billable_s)} min
                      </Muted>
                    </View>
                    {s.report_status && <Pill tone={ready ? "success" : "warning"}>{status}</Pill>}
                    {s.report_status && <Icon name="chevronRight" size={18} color={colors.muted} />}
                  </>
                );
                return (
                  <View key={s.id}>
                    {i > 0 && <Divider />}
                    {s.report_status ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t(`modes.${s.mode}`)}, ${formatDateTime(s.created_at)}. ${t("history.report")} (${status})`}
                        onPress={() => navigation.navigate("Report", { id: s.id })}
                        style={({ pressed }) => [
                          styles.listRow,
                          { paddingVertical: 14 },
                          pressed && { opacity: 0.6 },
                        ]}
                      >
                        {body}
                      </Pressable>
                    ) : (
                      <View style={[styles.listRow, { paddingVertical: 14 }]}>{body}</View>
                    )}
                  </View>
                );
              })}
            </Card>
          )
        }
      </Show>
    </Screen>
  );
}
