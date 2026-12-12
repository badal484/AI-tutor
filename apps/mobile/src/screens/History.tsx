import { formatDateTime, minutes } from "@ai-tutor/core";
import { useTranslation } from "react-i18next";
import type { TabProps } from "../navigation";
import { Show, useApi, useAsync } from "../state";
import { Button, Card, H1, Muted, P, Screen } from "../ui";

export function History({ navigation }: TabProps<"History">) {
  const { t } = useTranslation();
  const api = useApi();
  const list = useAsync(() => api.sessions(), []);
  return (
    <Screen>
      <H1>{t("history.title")}</H1>
      <Show a={list}>
        {(l) =>
          l.items.length === 0 ? (
            <Muted>{t("history.empty")}</Muted>
          ) : (
            l.items.map((s) => (
              <Card key={s.id}>
                <P>
                  {t(`modes.${s.mode}`)} · {formatDateTime(s.created_at)} · {minutes(s.billable_s)} min
                </P>
                {s.report_status && (
                  <Button
                    kind="link"
                    title={`${t("history.report")} (${
                      s.report_status === "ready" ? t("history.status.ready") : t("history.status.pending")
                    })`}
                    onPress={() => navigation.navigate("Report", { id: s.id })}
                  />
                )}
              </Card>
            ))
          )
        }
      </Show>
    </Screen>
  );
}
