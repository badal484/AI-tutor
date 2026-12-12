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
import { Pressable, Text, View } from "react-native";
import type { RootProps } from "../navigation";
import { useApi, useServices } from "../state";
import { Button, colors, ErrorText, Icon, Logo, Pill, Screen, styles } from "../ui";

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

  const statusText =
    status === "connecting"
      ? t("live.connecting")
      : status === "reconnecting"
        ? t("live.reconnecting")
        : status === "ended"
          ? t("live.ended")
          : speaking
            ? t("live.tutorSpeaking")
            : t("live.listening");

  return (
    <Screen dark top style={{ gap: 18 }}>
      <View style={styles.between}>
        <View style={styles.listRow}>
          <Logo size={30} light />
          <Text style={{ color: colors.stageInk, fontWeight: "800", fontSize: 16 }}>{t("app.name")}</Text>
        </View>
        {ui?.part && <Pill light>{t("live.part", { part: ui.part })}</Pill>}
      </View>
      <Text style={stage.notice}>{t("live.aiNotice")}</Text>

      <View style={{ alignItems: "center", gap: 18, paddingVertical: 8 }}>
        <Orb speaking={status === "live" && speaking} muted={muted} />
        <Wave active={status === "live"} />
        <Text
          style={{ color: colors.stageInk, fontSize: 20, fontWeight: "800", textAlign: "center" }}
          accessibilityLiveRegion="polite"
        >
          {statusText}
        </Text>
        {secondsLeft !== null && (
          <View
            style={[stage.timer, PREP_STATES.has(ui!.state) && { backgroundColor: "rgba(255,107,74,0.18)" }]}
          >
            <Icon name="stopwatch" size={16} color={colors.stageInk} />
            <Text
              style={{ color: colors.stageInk, fontSize: 15, fontWeight: "700" }}
              accessibilityRole="timer"
            >
              {PREP_STATES.has(ui!.state) ? t("live.prep") : t("live.speak")} ·{" "}
              {t("live.timeLeft", { seconds: secondsLeft })}
            </Text>
          </View>
        )}
      </View>

      {ui?.cue && (
        <View style={stage.cue} accessibilityLabel={t("live.cueTitle")}>
          <Text style={[styles.eyebrow, { color: colors.primary }]}>{t("live.cueTitle")}</Text>
          <Text style={{ fontSize: 19, fontWeight: "800", color: colors.text }}>{ui.cue.text}</Text>
          {ui.cue.points.map((p) => (
            <Text key={p} style={[styles.p, { fontSize: 15 }]}>
              • {p}
            </Text>
          ))}
        </View>
      )}

      <View style={stage.panel}>
        <Text style={[styles.eyebrow, { color: colors.stageMuted }]}>{t("live.transcript")}</Text>
        {captions.length === 0 ? (
          <Text style={{ color: colors.stageMuted, fontSize: 14 }}>{t("live.waiting")}</Text>
        ) : (
          captions.map((c, i) => (
            <Text
              key={i}
              style={{
                fontSize: 15,
                lineHeight: 22,
                color: c.who === "tutor" ? colors.stageInk : "#b9c3ff",
              }}
            >
              <Text style={{ fontWeight: "800" }}>
                {c.who === "tutor" ? t("live.tutor") : t("live.you")}:
              </Text>{" "}
              {c.text}
            </Text>
          ))
        )}
      </View>

      {micBlocked && (
        <View style={[stage.panel, { backgroundColor: "rgba(229,72,77,0.15)" }]}>
          <ErrorText>{t("mobile.micBlocked")}</ErrorText>
          <Button
            kind="link"
            color="#ffffff"
            title={t("mobile.openSettings")}
            onPress={() => void services.openSettings()}
          />
        </View>
      )}
      {error && <ErrorText>{error}</ErrorText>}

      <View style={[styles.listRow, { gap: 14, justifyContent: "center", paddingTop: 4 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={muted ? t("live.unmute") : t("live.mute")}
          accessibilityState={{ disabled: status !== "live", selected: muted }}
          disabled={status !== "live"}
          onPress={() => void toggleMute()}
          style={({ pressed }) => [
            stage.round,
            muted && { backgroundColor: "#ffffff" },
            status !== "live" && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Icon name={muted ? "micOff" : "mic"} size={26} color={muted ? colors.stage : "#ffffff"} />
        </Pressable>
        <View style={styles.grow}>
          <Button kind="danger" large icon="x" title={t("live.end")} onPress={() => void end()} />
        </View>
      </View>
    </Screen>
  );
}

/** The tutor's presence: rings that brighten while it speaks. */
function Orb({ speaking, muted }: { speaking: boolean; muted: boolean }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[stage.ring, { width: 200, height: 200, opacity: speaking ? 1 : 0.6 }]}
    >
      <View style={[stage.ring, { width: 150, height: 150, backgroundColor: "rgba(232,85,43,0.22)" }]}>
        <View
          style={{
            width: 104,
            height: 104,
            borderRadius: 52,
            backgroundColor: speaking ? colors.primary : colors.stage2,
            alignItems: "center",
            justifyContent: "center",
            shadowColor: colors.primary,
            shadowOpacity: speaking ? 0.8 : 0,
            shadowRadius: 30,
          }}
        >
          <Icon name={muted ? "micOff" : "chat"} size={40} color="#ffffff" />
        </View>
      </View>
    </View>
  );
}

const WAVE = [10, 18, 28, 16, 34, 22, 12, 26, 18, 10];
function Wave({ active }: { active: boolean }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", alignItems: "center", gap: 5, height: 36 }}
    >
      {WAVE.map((h, i) => (
        <View
          key={i}
          style={{
            width: 4,
            height: active ? h : 4,
            borderRadius: 2,
            backgroundColor: active ? "#8ea0ff" : colors.stageMuted,
          }}
        />
      ))}
    </View>
  );
}

const stage = {
  notice: {
    color: colors.stageMuted,
    fontSize: 13,
    lineHeight: 19,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 14,
    padding: 12,
    overflow: "hidden" as const,
  },
  ring: {
    borderRadius: 999,
    backgroundColor: "rgba(232,85,43,0.12)",
    alignItems: "center" as const,
    justifyContent: "center" as const,
  },
  timer: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  cue: { backgroundColor: "#ffffff", borderRadius: 22, padding: 18, gap: 8 },
  panel: { backgroundColor: colors.stage2, borderRadius: 22, padding: 16, gap: 10 },
  round: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center" as const,
    justifyContent: "center" as const,
  },
};
