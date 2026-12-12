import {
  ACCOUNT_CONSENTS,
  DAILY_MINUTES,
  EXPORT_POLL_MS,
  formatDate,
  minutes,
  type ConsentKind,
} from "@ai-tutor/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth-context";
import type { TabProps } from "../navigation";
import { useApi, useMe, useServices } from "../state";
import { Button, Card, ErrorText, Field, H1, H2, Muted, Options, P, Screen, Toggle } from "../ui";

export function Account({ navigation }: TabProps<"Account">) {
  const { t } = useTranslation();
  const api = useApi();
  const auth = useAuth();
  const { share } = useServices();
  const { me, refresh } = useMe();
  const [name, setName] = useState(me.display_name ?? "");
  const [daily, setDaily] = useState(me.profile.daily_minutes);
  const [savedProfile, setSavedProfile] = useState(false);
  const [exportId, setExportId] = useState<string | null>(null);
  const [exportText, setExportText] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");
  const [deleted, setDeleted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const guard = async (f: () => Promise<void>) => {
    setError(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    if (!exportId || exportText !== null) return;
    const h = setInterval(() => {
      void api.exportText(exportId).then(
        (s) => s.ready && setExportText(s.text),
        (e: Error) => setError(e.message),
      );
    }, EXPORT_POLL_MS);
    return () => clearInterval(h);
  }, [api, exportId, exportText]);

  const toggle = (kind: ConsentKind, granted: boolean) =>
    void guard(async () => {
      await api.consent(kind, granted);
      await refresh();
    });

  if (deleted)
    return (
      <Screen>
        <P>{t("account.deleteRequested")}</P>
      </Screen>
    );

  return (
    <Screen>
      <H1>{t("account.title")}</H1>
      {error && <ErrorText>{error}</ErrorText>}
      <Card>
        <P>{t("account.plan", { plan: me.plan.code })}</P>
        <Muted>
          {t("account.minutes", {
            used: minutes(me.minutes.used_seconds),
            total: minutes(me.minutes.allowance_seconds),
            date: formatDate(me.minutes.period_end),
          })}
        </Muted>
      </Card>
      <Card>
        <H2>{t("account.profile")}</H2>
        <Field label={t("onboarding.name")} value={name} onChangeText={setName} maxLength={80} />
        <Options
          label={t("onboarding.dailyMinutes")}
          options={DAILY_MINUTES}
          value={daily}
          onChange={setDaily}
        />
        <Button
          title={t("account.save")}
          onPress={() => {
            setSavedProfile(false);
            void guard(async () => {
              await api.patchProfile({
                ...(name.trim() ? { display_name: name.trim() } : {}),
                daily_minutes: daily,
              });
              await refresh();
              setSavedProfile(true);
            });
          }}
        />
        {savedProfile && <Muted>{t("account.saved")}</Muted>}
      </Card>
      <Card>
        <H2>{t("account.privacy")}</H2>
        {ACCOUNT_CONSENTS.map(([kind, label]) => (
          <Toggle key={kind} label={t(label)} value={me.consents[kind]} onChange={(v) => toggle(kind, v)} />
        ))}
        <Button kind="link" title={t("mobile.memoryLink")} onPress={() => navigation.navigate("Memory")} />
        {exportText !== null ? (
          <>
            <Muted>{t("account.exportReady")}</Muted>
            <Button
              kind="secondary"
              title={t("mobile.shareExport")}
              onPress={() => void guard(() => share("my-data.json", exportText))}
            />
          </>
        ) : exportId ? (
          <Muted>{t("account.exportPreparing")}</Muted>
        ) : (
          <Button
            kind="secondary"
            title={t("account.export")}
            onPress={() => void guard(async () => setExportId((await api.requestExport()).job_id))}
          />
        )}
        <Field
          label={t("account.deleteConfirm")}
          value={confirm}
          onChangeText={setConfirm}
          autoCapitalize="characters"
        />
        <Button
          kind="danger"
          title={t("account.delete")}
          disabled={confirm !== "DELETE"}
          onPress={() =>
            void guard(async () => {
              await api.deleteAccount();
              setDeleted(true);
              await auth.signOut();
            })
          }
        />
      </Card>
      <Button kind="link" title={t("nav.signOut")} onPress={() => void auth.signOut()} />
    </Screen>
  );
}
