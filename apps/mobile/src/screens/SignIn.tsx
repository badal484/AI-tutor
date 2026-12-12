import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth-context";
import { useAction } from "../state";
import { Text, View } from "react-native";
import {
  Button,
  Card,
  colors,
  ErrorText,
  Field,
  Gradient,
  H1,
  Icon,
  Logo,
  Muted,
  P,
  Screen,
  styles,
} from "../ui";

export function SignIn() {
  const { t } = useTranslation();
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();

  return (
    <Screen top>
      <Gradient id="sign-in">
        <View style={styles.listRow}>
          <Logo size={34} light />
          <Text style={{ color: "#ffffff", fontWeight: "800", fontSize: 17 }}>{t("app.name")}</Text>
        </View>
        <Text
          style={{ color: "#ffffff", fontSize: 30, fontWeight: "800", letterSpacing: -0.8, lineHeight: 36 }}
        >
          {t("signIn.heroTitle")}
        </Text>
        <Text style={{ color: "rgba(255,255,255,0.85)", fontSize: 15, lineHeight: 22 }}>
          {t("signIn.heroText")}
        </Text>
        <View style={sample}>
          <View style={styles.between}>
            <View style={[styles.listRow, { gap: 8 }]}>
              <Icon name="sparkle" size={16} color={colors.primary} strokeWidth={2.2} />
              <Text style={[styles.eyebrow, { color: colors.primary }]}>{t("signIn.heroBand")}</Text>
            </View>
            <Icon name="mic" size={16} color={colors.muted} />
          </View>
          <Text style={[styles.p, { fontSize: 14 }]}>{t("signIn.heroFeedback")}</Text>
        </View>
        <Text style={{ color: "rgba(255,255,255,0.8)", fontSize: 12, fontWeight: "700" }}>
          {t("signIn.heroPoints")}
        </Text>
      </Gradient>
      <Card style={{ gap: 14 }}>
        <H1 style={{ fontSize: 24 }}>{t("signIn.title")}</H1>
        <P>{t("signIn.intro")}</P>
        {!auth.configured && <ErrorText>{t("mobile.notConfigured")}</ErrorText>}
        {!sent ? (
          <>
            <Field
              label={t("signIn.email")}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
            />
            <Button
              large
              icon="arrowRight"
              title={t("signIn.sendCode")}
              disabled={busy || !auth.configured || !email.includes("@")}
              onPress={() =>
                void run(async () => {
                  await auth.sendCode(email.trim());
                  setSent(true);
                })
              }
            />
          </>
        ) : (
          <>
            <P>{t("signIn.codeSent", { email })}</P>
            <Field
              label={t("signIn.code")}
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              maxLength={10}
            />
            <Button
              large
              icon="lock"
              title={t("signIn.verify")}
              disabled={busy || code.trim().length < 6}
              onPress={() => void run(() => auth.verifyCode(email.trim(), code.trim()))}
            />
          </>
        )}
        <View style={[styles.listRow, { gap: 10 }]}>
          <View style={[styles.grow, { height: 1, backgroundColor: colors.border }]} />
          <Muted>{t("signIn.or")}</Muted>
          <View style={[styles.grow, { height: 1, backgroundColor: colors.border }]} />
        </View>
        <Button
          kind="ghost"
          icon="google"
          title={t("signIn.google")}
          disabled={busy || !auth.configured}
          onPress={() => void run(() => auth.google())}
        />
        {error && <ErrorText>{error}</ErrorText>}
      </Card>
    </Screen>
  );
}

const sample = { backgroundColor: "#ffffff", borderRadius: 18, padding: 14, gap: 8 };
