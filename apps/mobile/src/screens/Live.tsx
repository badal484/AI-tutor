import {
  addCaption,
  isMicDenied,
  PREP_STATES,
  secondsLeft as timeLeft,
  type Caption,
  type LiveStatus,
  type LiveTransport,
  type TutorUi,
} from "@ai-tutor/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import type { RootProps } from "../navigation";
import { useApi, useServices } from "../state";
import { Button, Card, colors, ErrorText, H2, Muted, Notice, P, Screen, styles } from "../ui";

/** The live lesson: voice with the tutor, the cue card and timers it publishes, live captions. */
export function Live({ navigation, route }: RootProps<"Live">) {
  const { t } = useTranslation();
  const { started } = route.params;
  const id = started.session.id;
  const api = useApi();
  const services = useServices();
  const transport = useRef<LiveTransport | null>(null);
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [ui, setUi] = useState<TutorUi | null>(null);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [micBlocked, setMicBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clock = services.now ?? Date.now;
  const [now, setNow] = useState(clock);

  useEffect(() => {
    const tr = services.live();
    transport.current = tr;
    let closed = false;
    tr.connect(started.livekit.url, started.livekit.token, {
      onStatus: (s) => !closed && setStatus(s),
      onUi: (u) => !closed && setUi(u),
      onTutorSpeaking: (s) => !closed && setSpeaking(s),
      // Interim captions from the same speaker are replaced until the final one arrives.
      onCaption: (c) => !closed && setCaptions((list) => addCaption(list, c)),
    }).catch((e: Error) => {
      if (closed) return;
      if (isMicDenied(e)) setMicBlocked(true);
      else setError(e.message);
    });
    return () => {
      closed = true;
      void tr.disconnect();
    };
    // The connection lives as long as this lesson's screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!ui?.timer_ends_at) return;
    const h = setInterval(() => setNow(clock()), 250);
    return () => clearInterval(h);
  }, [ui?.timer_ends_at, clock]);

  useEffect(() => {
    if (status !== "ended") return;
    const h = setTimeout(() => navigation.replace("Report", { id }), 1500);
    return () => clearTimeout(h);
  }, [status, id, navigation]);

  const end = async () => {
    try {
      await api.endSession(id);
    } finally {
      await transport.current?.disconnect();
      navigation.replace("Report", { id });
    }
  };
  const toggleMute = async () => {
    await transport.current?.setMuted(!muted);
    setMuted(!muted);
  };
  const secondsLeft = timeLeft(ui, now);

  return (
    <Screen>
      <Notice>{t("live.aiNotice")}</Notice>
      <Text style={[styles.h2, { textAlign: "center" }]} accessibilityLiveRegion="polite">
        {status === "connecting" && t("live.connecting")}
        {status === "reconnecting" && t("live.reconnecting")}
        {status === "ended" && t("live.ended")}
        {status === "live" && (speaking ? t("live.tutorSpeaking") : t("live.listening"))}
      </Text>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          alignSelf: "center",
          width: 96,
          height: 96,
          borderRadius: 48,
          backgroundColor: speaking ? colors.primary : colors.selected,
        }}
      />
      {ui?.part && <Muted>{t("live.part", { part: ui.part })}</Muted>}
      {ui?.cue && (
        <Card label={t("live.cueTitle")}>
          <H2>{t("live.cueTitle")}</H2>
          <P>{ui.cue.text}</P>
          {ui.cue.points.map((p) => (
            <P key={p}>• {p}</P>
          ))}
        </Card>
      )}
      {secondsLeft !== null && (
        <Text style={[styles.h2, { textAlign: "center" }]} accessibilityRole="timer">
          {PREP_STATES.has(ui!.state) ? t("live.prep") : t("live.speak")} ·{" "}
          {t("live.timeLeft", { seconds: secondsLeft })}
        </Text>
      )}
      <View style={styles.gap}>
        {captions.map((c, i) => (
          <Text key={i} style={[styles.p, c.who === "tutor" ? null : { color: colors.primary }]}>
            <Text style={{ fontWeight: "600" }}>{c.who === "tutor" ? t("live.tutor") : t("live.you")}:</Text>{" "}
            {c.text}
          </Text>
        ))}
      </View>
      {micBlocked && (
        <>
          <ErrorText>{t("mobile.micBlocked")}</ErrorText>
          <Button kind="link" title={t("mobile.openSettings")} onPress={() => void services.openSettings()} />
        </>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      <View style={styles.row}>
        <Button
          kind="secondary"
          title={muted ? t("live.unmute") : t("live.mute")}
          disabled={status !== "live"}
          onPress={() => void toggleMute()}
        />
        <Button kind="danger" title={t("live.end")} onPress={() => void end()} />
      </View>
    </Screen>
  );
}
