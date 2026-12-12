import {
  ACCOUNT_CONSENTS,
  DAILY_MINUTES,
  EXPORT_POLL_MS,
  formatDate,
  formatHour,
  minutes,
  NO_REMINDER,
  REMINDER_HOURS,
  type ConsentKind,
  planLabel,
} from "@ai-tutor/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth-context";
import type { TabProps } from "../navigation";
import { registerPush, unregisterPush, useApi, useMe, useServices } from "../state";
import { Text, View } from "react-native";
import {
  Avatar,
  Bar,
  Button,
  Card,
  CardHead,
  colors,
  Eyebrow,
  ErrorText,
  Field,
  Muted,
  Options,
  P,
  PageHead,
  Pill,
  Screen,
  styles,
  Toggle,
} from "../ui";

export function Account({ navigation }: TabProps<"Account">) {
  const { t } = useTranslation();
  const api = useApi();
  const auth = useAuth();
  const { share, push, openSettings } = useServices();
  const [notificationsOff, setNotificationsOff] = useState(false);
  const { me, refresh } = useMe();
  const [name, setName] = useState(me.display_name ?? "");
  const [daily, setDaily] = useState(me.profile.daily_minutes);
  const [reminder, setReminder] = useState<number>(me.reminder_hour ?? NO_REMINDER);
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
      <Screen top>
        <Card>
          <P>{t("account.deleteRequested")}</P>
        </Card>
      </Screen>
    );

  const used = minutes(me.minutes.used_seconds);
  const total = minutes(me.minutes.allowance_seconds);
  return (
    <Screen top>
      <PageHead title={t("account.title")} />
      {error && <ErrorText>{error}</ErrorText>}
      <Card style={[styles.listRow, { gap: 14 }]}>
        <Avatar name={me.display_name ?? me.email ?? ""} size={56} />
        <View style={[styles.grow, { gap: 2 }]}>
          <Text style={[styles.h2, { fontSize: 19 }]} numberOfLines={1}>
            {me.display_name ?? me.email}
          </Text>
          {me.email && (
            <Text style={styles.muted} numberOfLines={1}>
              {me.email}
            </Text>
          )}
        </View>
        <Pill>{t("account.planName", { plan: planLabel(me.plan.code) })}</Pill>
      </Card>
      <Card>
        <Eyebrow>{t("account.planName", { plan: planLabel(me.plan.code) })}</Eyebrow>
        <Text style={styles.h2}>{t("account.minutesTitle")}</Text>
        <View style={[styles.row, { alignItems: "baseline", gap: 4 }]}>
          <Text style={{ fontSize: 34, fontWeight: "800", color: colors.text, letterSpacing: -0.8 }}>
            {used}
          </Text>
          <Text style={styles.muted}>/ {total} min</Text>
        </View>
        <Bar value={me.minutes.used_seconds} max={me.minutes.allowance_seconds} height={10} />
        <Muted>
          {t("account.minutes", {
            used,
            total,
            date: formatDate(me.minutes.period_end),
          })}
        </Muted>
        <Button
          kind={me.plan.code === "free" ? "accent" : "secondary"}
          title={me.plan.code === "free" ? t("billing.seePlans") : t("billing.manage")}
          onPress={() => navigation.navigate("Plans")}
        />
      </Card>
      <Card>
        <CardHead title={t("account.profile")} />
        <Field label={t("onboarding.name")} value={name} onChangeText={setName} maxLength={80} />
        <Options
          label={t("onboarding.dailyMinutes")}
          options={DAILY_MINUTES}
          value={daily}
          onChange={setDaily}
        />
        <Options
          label={t("account.reminder")}
          options={[
            NO_REMINDER,
            // A reminder set to another hour elsewhere stays selectable.
            ...[
              ...new Set([
                ...REMINDER_HOURS,
                ...(me.reminder_hour === null || me.reminder_hour === undefined ? [] : [me.reminder_hour]),
              ]),
            ].sort((a, b) => a - b),
          ]}
          value={reminder}
          onChange={setReminder}
          render={(h) => (h === NO_REMINDER ? t("account.reminderOff") : formatHour(h))}
        />
        <Muted>{t("account.reminderHint")}</Muted>
        {notificationsOff && (
          <>
            <Muted style={{ color: colors.warning }}>{t("account.notificationsOff")}</Muted>
            <Button kind="link" title={t("mobile.openSettings")} onPress={() => void openSettings()} />
          </>
        )}
        <Button
          title={t("account.save")}
          onPress={() => {
            setSavedProfile(false);
            void guard(async () => {
              // Picking a reminder is when the phone asks whether this app may show notifications.
              if (reminder !== NO_REMINDER && push) {
                const ok = await push.ask();
                setNotificationsOff(!ok);
                // A token that can't be sent now is sent again the next time the app opens.
                if (ok) await registerPush(api, push).catch(() => undefined);
              } else setNotificationsOff(false);
              await api.patchProfile({
                ...(name.trim() ? { display_name: name.trim() } : {}),
                daily_minutes: daily,
                reminder_hour: reminder === NO_REMINDER ? null : reminder,
              });
              await refresh();
              setSavedProfile(true);
            });
          }}
        />
        {savedProfile && <Muted style={{ color: colors.success }}>{t("account.saved")}</Muted>}
      </Card>
      <Card>
        <CardHead title={t("account.privacy")} />
        {ACCOUNT_CONSENTS.map(([kind, label]) => (
          <Toggle key={kind} label={t(label)} value={me.consents[kind]} onChange={(v) => toggle(kind, v)} />
        ))}
        <Button
          kind="link"
          icon="brain"
          iconRight="chevronRight"
          title={t("mobile.memoryLink")}
          onPress={() => navigation.navigate("Memory")}
        />
      </Card>
      <Card>
        <CardHead title={t("account.data")} />
        <Muted>{t("account.dataText")}</Muted>
        {exportText !== null ? (
          <>
            <Muted>{t("account.exportReady")}</Muted>
            <Button
              kind="secondary"
              icon="download"
              title={t("mobile.shareExport")}
              onPress={() => void guard(() => share("my-data.json", exportText))}
            />
          </>
        ) : exportId ? (
          <Muted>{t("account.exportPreparing")}</Muted>
        ) : (
          <Button
            kind="secondary"
            icon="download"
            title={t("account.export")}
            onPress={() => void guard(async () => setExportId((await api.requestExport()).job_id))}
          />
        )}
      </Card>
      <Card style={{ borderColor: colors.dangerSoft, borderWidth: 1.5 }}>
        <CardHead title={t("account.danger")} />
        <Field
          label={t("account.deleteConfirm")}
          value={confirm}
          onChangeText={setConfirm}
          autoCapitalize="characters"
        />
        <Button
          kind="danger"
          icon="trash"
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
      <Button
        kind="ghost"
        icon="logout"
        color={colors.ink2}
        title={t("nav.signOut")}
        onPress={() => void unregisterPush(api, push).finally(() => void auth.signOut())}
      />
    </Screen>
  );
}
