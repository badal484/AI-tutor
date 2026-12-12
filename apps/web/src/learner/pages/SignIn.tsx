import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../auth.js";
import { GoogleG, Logo } from "../icons.js";

/** Google is the only way in: one button, nothing to type. */
export function SignIn() {
  const { t } = useTranslation();
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Back from Google's page without signing in, the browser may show this page from its back-forward
  // cache with the button still disabled; make it usable again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const google = async () => {
    setBusy(true);
    setError(null);
    try {
      await auth.google();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <section className="auth-main">
        <span className="brand">
          <Logo size={34} animated />
          <span>{t("app.name")}</span>
        </span>
        <div className="auth-copy">
          <h1 className="display">{t("signIn.title")}</h1>
          <p className="lede">{t("signIn.intro")}</p>
        </div>
        <div className="auth-actions">
          {!auth.configured && <p className="error">{t("signIn.notConfigured")}</p>}
          <button
            type="button"
            className="google lg block"
            disabled={busy || !auth.configured}
            onClick={() => void google()}
          >
            <GoogleG size={20} />
            {t("signIn.google")}
          </button>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <p className="fine">{t("signIn.legal")}</p>
        </div>
        <p className="auth-points">{t("signIn.heroPoints")}</p>
      </section>
      <aside className="auth-art" aria-hidden="true">
        <div className="sample">
          <div className="sample-q">
            <span className="eyebrow">{t("report.criteria.fc")}</span>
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
        <p className="art-quote">{t("signIn.heroText")}</p>
      </aside>
    </div>
  );
}
