import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Logo } from "./icons.js";

const SEEN_KEY = "fluvera.splash";
const SHOW_MS = 1900;
const QUICK_MS = 500;
const FADE_MS = 520;

function shouldShow(): boolean {
  if (import.meta.env.MODE === "test") return false;
  try {
    return sessionStorage.getItem(SEEN_KEY) !== "1";
  } catch {
    return true;
  }
}

/**
 * The opening screen: the animated mark with its ripples, the name drawn in letter by letter and the
 * tagline. The app renders underneath from the start, so the splash never delays sign-in or data; it
 * shows once per browser tab, briefly for people who ask for reduced motion, and a tap skips it.
 */
export function SplashGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<"show" | "leave" | "gone">(() => (shouldShow() ? "show" : "gone"));
  useEffect(() => {
    if (phase !== "show") return;
    const quick = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setPhase("leave"), quick ? QUICK_MS : SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (phase !== "leave") return;
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      // Private browsing can refuse storage; the splash then simply shows again next time.
    }
    const timer = window.setTimeout(() => setPhase("gone"), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);
  return (
    <>
      {children}
      {phase !== "gone" && <Splash leaving={phase === "leave"} onSkip={() => setPhase("leave")} />}
    </>
  );
}

export function Splash({ leaving = false, onSkip }: { leaving?: boolean; onSkip?: () => void }) {
  const { t } = useTranslation();
  const name = t("app.name");
  return (
    <div className={leaving ? "splash leaving" : "splash"} aria-hidden="true" onClick={onSkip}>
      <div className="splash-mark">
        <span className="splash-ring" />
        <span className="splash-ring" />
        <span className="splash-ring" />
        <Logo size={112} animated />
      </div>
      <div className="splash-word">
        {[...name].map((ch, i) => (
          <span key={i} style={{ animationDelay: `${0.35 + i * 0.06}s` }}>
            {ch}
          </span>
        ))}
      </div>
      <p className="splash-tag">{t("app.tagline")}</p>
      <div className="splash-bar">
        <span />
      </div>
    </div>
  );
}
