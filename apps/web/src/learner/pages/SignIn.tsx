import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth.js";

export function SignIn() {
  const { t } = useTranslation();
  const auth = useAuth();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await auth.sendCode(email.trim());
      setSent(true);
    });
  };
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(() => auth.verifyCode(email.trim(), code.trim()));
  };

  return (
    <section className="card narrow">
      <h1>{t("signIn.title")}</h1>
      <p>{t("signIn.intro")}</p>
      {!auth.configured && <p className="error">{t("signIn.notConfigured")}</p>}
      {!sent ? (
        <form onSubmit={send}>
          <label>
            {t("signIn.email")}
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy || !auth.configured}>
            {t("signIn.sendCode")}
          </button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <p>{t("signIn.codeSent", { email })}</p>
          <label>
            {t("signIn.code")}
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6,10}"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            {t("signIn.verify")}
          </button>
        </form>
      )}
      <p className="muted center">{t("signIn.or")}</p>
      <button
        type="button"
        className="secondary"
        disabled={busy || !auth.configured}
        onClick={() => void run(() => auth.google())}
      >
        {t("signIn.google")}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
