import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth-context";
import { useAction } from "../state";
import { Button, Card, ErrorText, Field, H1, Muted, P, Screen } from "../ui";

export function SignIn() {
  const { t } = useTranslation();
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();

  return (
    <Screen>
      <Card>
        <H1>{t("signIn.title")}</H1>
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
              title={t("signIn.verify")}
              disabled={busy || code.trim().length < 6}
              onPress={() => void run(() => auth.verifyCode(email.trim(), code.trim()))}
            />
          </>
        )}
        <Muted>{t("signIn.or")}</Muted>
        <Button
          kind="secondary"
          title={t("signIn.google")}
          disabled={busy || !auth.configured}
          onPress={() => void run(() => auth.google())}
        />
        {error && <ErrorText>{error}</ErrorText>}
      </Card>
    </Screen>
  );
}
