import { LOGO_BAR_CY, LOGO_BAR_W, LOGO_BARS, LOGO_BUBBLE } from "@ai-tutor/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import { i18n } from "./i18n";
import { BRAND_GRADIENT, BrandFill, colors, useSvgId } from "./ui";

/** Each voice bar takes its colour from where it sits on the brand gradient. */
const BAR_COLORS = ["#6f5aff", "#7f55ff", "#9150ff", "#a24ff0"];

function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.())
      .then((on) => live && setReduce(Boolean(on)))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", (on: boolean) => setReduce(on));
    return () => {
      live = false;
      sub?.remove();
    };
  }, []);
  return reduce;
}

/**
 * Fluvera's mark, moving: the four voice bars rise and fall like speech and a light sweeps across the
 * tile. Built from views over the static bubble so the motion runs on the native animation driver.
 * It holds still when the phone asks for reduced motion.
 */
export function AnimatedLogo({ size = 112 }: { size?: number }) {
  const reduce = useReducedMotion();
  const bars = useRef(LOGO_BARS.map(() => new Animated.Value(1))).current;
  const shine = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) return;
    const ease = Easing.inOut(Easing.quad);
    const step = (v: Animated.Value, to: number, ms: number) =>
      Animated.timing(v, { toValue: to, duration: ms, easing: ease, useNativeDriver: true });
    const talk = Animated.stagger(
      160,
      bars.map((v) =>
        Animated.loop(
          Animated.sequence([step(v, 0.4, 330), step(v, 1.25, 390), step(v, 0.75, 320), step(v, 1, 260)]),
        ),
      ),
    );
    const sweep = Animated.loop(
      Animated.sequence([
        Animated.timing(shine, { toValue: 1, duration: 1500, easing: ease, useNativeDriver: true }),
        Animated.delay(1900),
        Animated.timing(shine, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    talk.start();
    sweep.start();
    return () => {
      talk.stop();
      sweep.stop();
    };
  }, [reduce, bars, shine]);
  const u = size / 32;
  const radius = 9 * u;
  return (
    <View
      style={{ width: size, height: size, borderRadius: radius, overflow: "hidden" }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <BrandFill radius={radius} />
      <Animated.View
        style={{
          position: "absolute",
          top: -size * 0.15,
          width: size * 0.3,
          height: size * 1.3,
          backgroundColor: "rgba(255,255,255,0.28)",
          transform: [
            { translateX: shine.interpolate({ inputRange: [0, 1], outputRange: [-size * 0.5, size * 1.3] }) },
            { skewX: "-20deg" },
          ],
        }}
      />
      <Svg width={size} height={size} viewBox="0 0 32 32" style={StyleSheet.absoluteFill}>
        <Path d={LOGO_BUBBLE} fill="#ffffff" />
      </Svg>
      {LOGO_BARS.map((bar, i) => (
        <Animated.View
          key={bar.cx}
          style={{
            position: "absolute",
            left: (bar.cx - LOGO_BAR_W / 2) * u,
            top: (LOGO_BAR_CY - bar.h / 2) * u,
            width: LOGO_BAR_W * u,
            height: bar.h * u,
            borderRadius: (LOGO_BAR_W / 2) * u,
            backgroundColor: BAR_COLORS[i],
            transform: [{ scaleY: bars[i]! }],
          }}
        />
      ))}
    </View>
  );
}

/** The ripples that spread out behind the mark on the splash. */
function Ripple({ delay, size }: { delay: number; size: number }) {
  const v = useRef(new Animated.Value(0)).current;
  const reduce = useReducedMotion();
  useEffect(() => {
    if (reduce) return;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(v, {
          toValue: 1,
          duration: 2400,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [delay, reduce, v]);
  return (
    <Animated.View
      style={{
        position: "absolute",
        width: size,
        height: size,
        borderRadius: size * 0.3,
        borderWidth: 2,
        borderColor: "rgba(176,150,255,0.55)",
        opacity: v.interpolate({ inputRange: [0, 1], outputRange: [reduce ? 0 : 0.9, 0] }),
        transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1.9] }) }],
      }}
    />
  );
}

/**
 * The opening screen: deep navy lit violet and coral, the moving mark with ripples, the name rising in
 * letter by letter and the tagline. `onDone` fires when it has faded out.
 */
export function Splash({ onDone, hold = 2000 }: { onDone?: () => void; hold?: number }) {
  const reduce = useReducedMotion();
  const id = useSvgId("splash");
  const name = i18n.t("app.name");
  const intro = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const letters = useRef([...name].map(() => new Animated.Value(0))).current;
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (reduce) {
      // Reduced motion: show the finished splash at once, hold it briefly, then fade.
      intro.setValue(1);
      letters.forEach((v) => v.setValue(1));
      const still = Animated.sequence([
        Animated.delay(500),
        Animated.timing(fade, { toValue: 0, duration: 250, useNativeDriver: true }),
      ]);
      still.start(({ finished }) => finished && done.current?.());
      return () => still.stop();
    }
    const spring = Animated.spring(intro, { toValue: 1, friction: 5, tension: 60, useNativeDriver: true });
    const word = Animated.stagger(
      60,
      letters.map((v) =>
        Animated.timing(v, {
          toValue: 1,
          duration: 480,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ),
    );
    const seq = Animated.sequence([
      Animated.parallel([spring, Animated.sequence([Animated.delay(300), word])]),
      Animated.delay(Math.max(0, hold - 1200)),
      Animated.timing(fade, { toValue: 0, duration: 450, useNativeDriver: true }),
    ]);
    seq.start(({ finished }) => finished && done.current?.());
    return () => seq.stop();
  }, [fade, hold, intro, letters, reduce]);
  const skip = () => {
    Animated.timing(fade, { toValue: 0, duration: 300, useNativeDriver: true }).start(() => done.current?.());
  };
  return (
    <Animated.View style={[StyleSheet.absoluteFill, s.root, { opacity: fade }]}>
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <RadialGradient id={`${id}a`} cx="0" cy="0" r="1">
            <Stop offset="0" stopColor={BRAND_GRADIENT[0]} stopOpacity={0.7} />
            <Stop offset="1" stopColor={BRAND_GRADIENT[0]} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${id}b`} cx="1" cy="1" r="0.9">
            <Stop offset="0" stopColor={BRAND_GRADIENT[2]} stopOpacity={0.55} />
            <Stop offset="1" stopColor={BRAND_GRADIENT[2]} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={colors.stage} />
        <Rect width="100%" height="100%" fill={`url(#${id}a)`} />
        <Rect width="100%" height="100%" fill={`url(#${id}b)`} />
      </Svg>
      <Pressable style={s.center} onPress={skip} accessibilityLabel={name}>
        <View style={s.mark}>
          <Ripple delay={0} size={124} />
          <Ripple delay={800} size={124} />
          <Ripple delay={1600} size={124} />
          <Animated.View
            style={[
              s.logoShadow,
              {
                opacity: intro,
                transform: [
                  { scale: intro.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) },
                  { rotate: intro.interpolate({ inputRange: [0, 1], outputRange: ["-12deg", "0deg"] }) },
                ],
              },
            ]}
          >
            <AnimatedLogo size={112} />
          </Animated.View>
        </View>
        <View style={s.word}>
          {[...name].map((ch, i) => (
            <Animated.Text
              key={i}
              style={[
                s.letter,
                {
                  opacity: letters[i],
                  transform: [
                    { translateY: letters[i]!.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) },
                  ],
                },
              ]}
            >
              {ch}
            </Animated.Text>
          ))}
        </View>
        <Animated.Text style={[s.tag, { opacity: letters[letters.length - 1] }]}>
          {i18n.t("app.tagline")}
        </Animated.Text>
      </Pressable>
    </Animated.View>
  );
}

/** Shows the splash over the app once each time the app starts; the app loads underneath meanwhile. */
export function SplashGate({ children }: { children: ReactNode }) {
  const [show, setShow] = useState(true);
  return (
    <View style={{ flex: 1 }}>
      {children}
      {show && <Splash onDone={() => setShow(false)} />}
    </View>
  );
}

const s = StyleSheet.create({
  root: { zIndex: 1000, backgroundColor: colors.stage },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 24 },
  mark: { width: 220, height: 220, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  logoShadow: {
    borderRadius: 32,
    shadowColor: "#7a52ff",
    shadowOpacity: 0.65,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 18 },
    elevation: 16,
  },
  word: { flexDirection: "row" },
  letter: { color: "#ffffff", fontSize: 52, fontWeight: "800", letterSpacing: -2 },
  tag: { color: "#c9c6ea", fontSize: 16, fontWeight: "600" },
});
