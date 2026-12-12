import { AGE_BLOCK_MS, ApiFailure } from "@ai-tutor/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi, useAction, useMe, useServices } from "../state";
import { Text, View } from "react-native";
import {
  Button,
  Card,
  colors,
  Divider,
  ErrorText,
  Field,
  Logo,
  Muted,
  P,
  Screen,
  styles,
  Tile,
  Toggle,
} from "../ui";

/** A short-lived flag on this phone only; nothing about a blocked sign-up is kept on the server. */
export const BLOCK_KEY = "tutor.age_block_until";

/** Neutral age check, the AI notice and consents (HLD security and global readiness). */
export function Welcome() {
  const { t } = useTranslation();
  const api = useApi();
  const { store, now = Date.now } = useServices();
  const { me, refresh } = useMe();
  const [year, setYear] = useState("");
  const [terms, setTerms] = useState(me.consents.terms);
  const [audio, setAudio] = useState(me.consents.audio_storage);
  const [improve, setImprove] = useState(me.consents.model_improvement);
  const [blocked, setBlocked] = useState<boolean | null>(null);
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    void store.get(BLOCK_KEY).then((v) => setBlocked(Number(v ?? 0) > now()));
  }, [store, now]);

  if (blocked === null) return null;
  if (blocked)
    return (
      <Screen>
        <Card style={{ alignItems: "center" }}>
          <Tile icon="lock" tone="muted" size={56} />
          <P style={{ textAlign: "center" }}>{t("welcome.underAge")}</P>
          <Muted>{t("welcome.blocked")}</Muted>
        </Card>
      </Screen>
    );

  const submit = () =>
    void run(async () => {
      try {
        if (!me.adult_confirmed)
          await api.patchProfile({
            birth_year: Number(year),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          });
        await api.consent("terms", true);
        if (audio !== me.consents.audio_storage || !me.consents.terms)
          await api.consent("audio_storage", audio);
        if (improve !== me.consents.model_improvement) await api.consent("model_improvement", improve);
        // The app moves on by itself once the learner record says the step is done.
        await refresh();
      } catch (e) {
        if (e instanceof ApiFailure && e.code === "under_age") {
          await store.set(BLOCK_KEY, String(now() + AGE_BLOCK_MS));
          setError(null);
          setBlocked(true);
          return;
        }
        throw e;
      }
    });

  const yearOk = me.adult_confirmed || /^\d{4}$/.test(year);
  return (
    <Screen>
      <View style={{ alignItems: "center", gap: 10, paddingVertical: 8 }}>
        <Logo size={56} />
      </View>
      <Card style={[styles.listRow, { alignItems: "flex-start", backgroundColor: colors.primarySoft }]}>
        <Tile icon="shield" />
        <Text style={[styles.p, styles.grow, { fontSize: 15 }]}>{t("welcome.aiNotice")}</Text>
      </Card>
      <Card>
        {!me.adult_confirmed && (
          <Field
            label={t("welcome.birthYear")}
            value={year}
            onChangeText={setYear}
            keyboardType="number-pad"
            maxLength={4}
          />
        )}
        <Divider />
        <Toggle label={t("welcome.terms")} value={terms} onChange={setTerms} />
        <Toggle label={t("welcome.audio")} value={audio} onChange={setAudio} />
        <Toggle label={t("welcome.improve")} value={improve} onChange={setImprove} />
        <Button
          large
          iconRight="arrowRight"
          title={t("welcome.continue")}
          disabled={busy || !terms || !yearOk}
          onPress={submit}
        />
        {error && <ErrorText>{error}</ErrorText>}
      </Card>
    </Screen>
  );
}
