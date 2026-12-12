import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import type { LiveStatus, LiveTransport, TutorUi } from "../live.js";
import {
  addCaption,
  isMicDenied,
  PREP_STATES,
  secondsLeft as timeLeft,
  type Caption,
  type StartedSession,
} from "@ai-tutor/core";
import { Icon, Logo } from "../icons.js";
import { useApi, useServices } from "../state.js";

/** The live lesson: voice with the tutor, the cue card and timers it publishes, live captions. */
export function Live() {
  const { t } = useTranslation();
  const { id } = useParams();
  const started = useLocation().state as StartedSession | null;
  const api = useApi();
  const services = useServices();
  const nav = useNavigate();
  const transport = useRef<LiveTransport | null>(null);
  const captionsEnd = useRef<HTMLLIElement | null>(null);
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [ui, setUi] = useState<TutorUi | null>(null);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => (services.now ?? Date.now)());
  const valid = !!started && started.session.id === id;

  useEffect(() => {
    if (!valid) return;
    const tr = services.live();
    transport.current = tr;
    let closed = false;
    tr.connect(started.livekit.url, started.livekit.token, {
      onStatus: (s) => !closed && setStatus(s),
      onUi: (u) => !closed && setUi(u),
      onTutorSpeaking: (s) => !closed && setSpeaking(s),
      onCaption: (c) =>
        !closed &&
        // Interim captions from the same speaker are replaced until the final one arrives.
        setCaptions((list) => addCaption(list, c)),
    }).catch((e: Error) => {
      if (closed) return;
      setError(isMicDenied(e) ? t("live.micDenied") : e.message);
    });
    return () => {
      closed = true;
      void tr.disconnect();
    };
    // The connection lives as long as this lesson's page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valid, id]);

  useEffect(() => {
    if (!ui?.timer_ends_at) return;
    const clock = services.now ?? Date.now;
    const h = setInterval(() => setNow(clock()), 250);
    return () => clearInterval(h);
  }, [ui?.timer_ends_at, services.now]);

  useEffect(() => {
    if (status !== "ended" || !id) return;
    const h = setTimeout(() => void nav(`/sessions/${id}`, { replace: true }), 1500);
    return () => clearTimeout(h);
  }, [status, id, nav]);

  // Keep the newest caption in view.
  useEffect(() => captionsEnd.current?.scrollIntoView?.({ block: "nearest" }), [captions]);

  if (!valid)
    return (
      <div className="first-run">
        <section className="card center">
          <p>{t("live.noSession")}</p>
          <Link className="button" to="/practice">
            {t("nav.practice")}
          </Link>
        </section>
      </div>
    );

  const end = async () => {
    try {
      await api.endSession(id!);
    } finally {
      await transport.current?.disconnect();
      void nav(`/sessions/${id}`, { replace: true });
    }
  };
  const toggleMute = async () => {
    await transport.current?.setMuted(!muted);
    setMuted(!muted);
  };
  const secondsLeft = timeLeft(ui, now);
  const prep = !!ui && PREP_STATES.has(ui.state);
  const orbClass = ["orb", speaking && "speaking", muted && "muted"].filter(Boolean).join(" ");

  return (
    <div className="live-stage">
      <header className="live-top">
        <span className="brand">
          <Logo size={30} />
          <span>{t("app.name")}</span>
        </span>
        <div className="row">
          {ui?.part && <span className="pill">{t("live.part", { part: ui.part })}</span>}
          {secondsLeft !== null && (
            <p className={prep ? "timer prep" : "timer"} role="timer">
              <Icon name="stopwatch" size={16} />
              {prep ? t("live.prep") : t("live.speak")} · {t("live.timeLeft", { seconds: secondsLeft })}
            </p>
          )}
        </div>
      </header>

      <div className="live-body">
        <div className="live-center">
          <p className="live-notice">{t("live.aiNotice")}</p>
          <div className={orbClass} aria-hidden="true">
            <Icon name={muted ? "micOff" : "mic"} size={56} />
          </div>
          <div className={speaking ? "wave" : "wave idle"} aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="live-status" aria-live="polite">
            {status === "connecting" && t("live.connecting")}
            {status === "reconnecting" && t("live.reconnecting")}
            {status === "ended" && t("live.ended")}
            {status === "live" && (speaking ? t("live.tutorSpeaking") : t("live.listening"))}
          </div>
          {ui?.cue && (
            <section className="cue" aria-label={t("live.cueTitle")}>
              <h2>
                <Icon name="sparkle" size={16} />
                {t("live.cueTitle")}
              </h2>
              <p>{ui.cue.text}</p>
              <ul>
                {ui.cue.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>

        <section className="captions-panel" aria-label={t("live.transcript")}>
          <h2>
            <Icon name="chat" size={16} />
            {t("live.transcript")}
          </h2>
          {captions.length === 0 ? (
            <p className="captions-empty">{t("live.waiting")}</p>
          ) : (
            <ol className="captions" aria-live="polite">
              {captions.map((c, i) => (
                <li key={i} className={c.who} ref={i === captions.length - 1 ? captionsEnd : undefined}>
                  <strong>{c.who === "tutor" ? t("live.tutor") : t("live.you")}</strong> {c.text}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <footer className="live-controls">
        <button
          type="button"
          className="round"
          aria-label={muted ? t("live.unmute") : t("live.mute")}
          aria-pressed={muted}
          disabled={status !== "live"}
          onClick={() => void toggleMute()}
        >
          <Icon name={muted ? "micOff" : "mic"} size={24} />
        </button>
        <button type="button" className="danger" onClick={() => void end()}>
          <Icon name="x" size={20} />
          {t("live.end")}
        </button>
      </footer>
    </div>
  );
}
