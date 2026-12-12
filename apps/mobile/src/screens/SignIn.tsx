import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { useAuth } from "../auth-context";
import { useAction } from "../state";
import { Button, colors, ErrorText, Gradient, H1, Logo, Muted, P, Screen, serif, styles } from "../ui";

/** Google is the only way in: one button, nothing to type. */
export function SignIn() {
  const { t } = useTranslation();
  const auth = useAuth();
  const { busy, error, run } = useAction();

  return (
    <Screen top style={{ gap: 28 }}>
      <View style={styles.listRow}>
        <Logo size={34} />
        <Text style={{ color: colors.text, fontFamily: serif, fontWeight: "600", fontSize: 18 }}>
          {t("app.name")}
        </Text>
      </View>
      <View style={{ gap: 12, marginTop: 12 }}>
        <H1 style={{ fontSize: 36, lineHeight: 42 }}>{t("signIn.title")}</H1>
        <P style={{ fontSize: 17, lineHeight: 25 }}>{t("signIn.intro")}</P>
      </View>
      <View style={{ gap: 12 }}>
        {!auth.configured && <ErrorText>{t("mobile.notConfigured")}</ErrorText>}
        <Button
          kind="google"
          large
          title={t("signIn.google")}
          disabled={busy || !auth.configured}
          onPress={() => void run(() => auth.google())}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Muted style={{ fontSize: 12 }}>{t("signIn.legal")}</Muted>
      </View>
      <Gradient id="sign-in" style={{ gap: 12 }}>
        <View style={styles.between}>
          <Text style={[styles.eyebrow, { color: colors.stageMuted }]}>{t("report.criteria.fc")}</Text>
          <Text style={{ color: colors.stageInk, fontFamily: serif, fontSize: 24, fontWeight: "600" }}>
            {t("signIn.heroBand")}
          </Text>
        </View>
        <Text style={{ color: colors.stageInk, opacity: 0.85, fontSize: 15, lineHeight: 22 }}>
          {t("signIn.heroFeedback")}
        </Text>
        <Text style={{ color: colors.stageMuted, fontSize: 12, fontWeight: "700" }}>
          {t("signIn.heroPoints")}
        </Text>
      </Gradient>
    </Screen>
  );
}
