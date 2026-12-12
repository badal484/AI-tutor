import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router";
import type { LiveStatus, LiveTransport, TutorUi } from "../live.js";
import type { StartedSession } from "../types.js";
import { useApi, useServices } from "../state.js";

interface Caption {
  who: "tutor" | "you";
  text: string;
  final: boolean;
}

const PREP_STATES = new Set(["p2_prep", "short_prep"]);

/** The live lesson: voice with the tutor, the cue card and timers it publishes, live captions. */
export function Live() {
  const { t } = useTranslation();
  const { id } = useParams();
  const started = useLocation().state as StartedSession | null;
  const api = useApi();
  const services = useServices();
  const nav = useNavigate();
  const transport = useRef<LiveTransport | null>(null);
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
        setCaptions((list) => {
          // Interim captions from the same speaker are replaced until the final one arrives.
          const last = list[list.length - 1];
          const next = last && last.who === c.who && !last.final ? [...list.slice(0, -1), c] : [...list, c];
          return next.slice(-30);
        }),
    }).catch((e: Error) => {
      if (closed) return;
      setError(/permission|notallowed/i.test(`${e.name} ${e.message}`) ? t("live.micDenied") : e.message);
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

  if (!valid) return <p className="card">{t("live.noSession")}</p>;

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
  const secondsLeft = ui?.timer_ends_at ? Math.max(0, Math.ceil((ui.timer_ends_at - now) / 1000)) : null;

  return (
    <div className="stack live">
      <p className="notice">{t("live.aiNotice")}</p>
      <div className="live-status" aria-live="polite">
        {status === "connecting" && t("live.connecting")}
        {status === "reconnecting" && t("live.reconnecting")}
        {status === "ended" && t("live.ended")}
        {status === "live" && (speaking ? t("live.tutorSpeaking") : t("live.listening"))}
      </div>
      <div className={speaking ? "orb speaking" : "orb"} aria-hidden="true" />
      {ui?.part && <p className="muted center">{t("live.part", { part: ui.part })}</p>}
      {ui?.cue && (
        <section className="card cue" aria-label={t("live.cueTitle")}>
          <h2>{t("live.cueTitle")}</h2>
          <p>{ui.cue.text}</p>
          <ul>
            {ui.cue.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      )}
      {secondsLeft !== null && (
        <p className="timer" role="timer">
          {PREP_STATES.has(ui!.state) ? t("live.prep") : t("live.speak")} ·{" "}
          {t("live.timeLeft", { seconds: secondsLeft })}
        </p>
      )}
      <ol className="captions" aria-live="polite">
        {captions.map((c, i) => (
          <li key={i} className={c.who}>
            <strong>{c.who === "tutor" ? t("live.tutor") : t("live.you")}:</strong> {c.text}
          </li>
        ))}
      </ol>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button
          type="button"
          className="secondary"
          disabled={status !== "live"}
          onClick={() => void toggleMute()}
        >
          {muted ? t("live.unmute") : t("live.mute")}
        </button>
        <button type="button" className="danger" onClick={() => void end()}>
          {t("live.end")}
        </button>
      </div>
    </div>
  );
}
