import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth.js";
import { Icon, Logo } from "../icons.js";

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
    <div className="auth">
      <aside className="auth-art">
        <span className="brand">
          <Logo size={36} />
          <span>{t("app.name")}</span>
        </span>
        <div>
          <h2 className="art-title">{t("signIn.heroTitle")}</h2>
          <p>{t("signIn.heroText")}</p>
        </div>
        <div className="sample" aria-hidden="true">
          <div className="spread">
            <span className="pill accent">
              <Icon name="sparkle" size={14} />
              IELTS
            </span>
            <b>{t("signIn.heroBand")}</b>
          </div>
          <p>{t("signIn.heroFeedback")}</p>
          <div className="crit-bars">
            <div className="crit fc">
              <span>{t("report.criteria.fc")}</span>
              <b>7.0</b>
              <div className="bar">
                <span style={{ width: "78%" }} />
              </div>
            </div>
            <div className="crit pron">
              <span>{t("report.criteria.pron")}</span>
              <b>6.5</b>
              <div className="bar">
                <span style={{ width: "72%" }} />
              </div>
            </div>
          </div>
        </div>
        <p className="auth-points">{t("signIn.heroPoints")}</p>
      </aside>
      <div className="auth-form">
        <section className="auth-card">
          <Logo size={44} />
          <div>
            <h1>{t("signIn.title")}</h1>
            <p className="muted">{t("signIn.intro")}</p>
          </div>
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
              <button type="submit" className="lg" disabled={busy || !auth.configured}>
                {t("signIn.sendCode")}
              </button>
            </form>
          ) : (
            <form onSubmit={verify}>
              <p className="notice">
                <Icon name="check" size={18} />
                <span>{t("signIn.codeSent", { email })}</span>
              </p>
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
              <button type="submit" className="lg" disabled={busy}>
                {t("signIn.verify")}
              </button>
            </form>
          )}
          <p className="divider">{t("signIn.or")}</p>
          <button
            type="button"
            className="secondary lg"
            disabled={busy || !auth.configured}
            onClick={() => void run(() => auth.google())}
          >
            <Icon name="google" size={18} />
            {t("signIn.google")}
          </button>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
