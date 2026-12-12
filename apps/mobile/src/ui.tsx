import {
  CRITERIA,
  FILLED_ICONS,
  formatBand,
  ICON_PATHS,
  LOGO_BUBBLE,
  LOGO_WAVES,
  type Criterion,
  type IconName,
} from "@ai-tutor/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

export type { IconName };

/** The same palette as the web app (apps/web/src/styles.css), so both apps read as one product. */
export const colors = {
  bg: "#f4f5fa",
  card: "#ffffff",
  surface2: "#f7f8fc",
  text: "#0f1222",
  ink2: "#3a405a",
  muted: "#68708c",
  border: "#e5e7f0",
  primary: "#3d5afe",
  primary2: "#5b3dfe",
  primarySoft: "#eceffe",
  primaryText: "#ffffff",
  accent: "#ff6b4a",
  accentSoft: "#fff0eb",
  success: "#0e9f6e",
  successSoft: "#e5f7ef",
  warning: "#d97706",
  warningSoft: "#fef4e2",
  danger: "#e5484d",
  dangerSoft: "#fdecec",
  notice: "#fef4e2",
  selected: "#eceffe",
  stage: "#0b0e1d",
  stage2: "#161b36",
  stageInk: "#eef0fa",
  stageMuted: "#9aa1c4",
  fc: "#3d5afe",
  lr: "#0ea5a4",
  gra: "#f59e0b",
  pron: "#ff6b4a",
};

export type Tone = "brand" | "accent" | "success" | "warning" | "danger" | "muted";
export const TONES: Record<Tone, { fg: string; bg: string }> = {
  brand: { fg: colors.primary, bg: colors.primarySoft },
  accent: { fg: colors.accent, bg: colors.accentSoft },
  success: { fg: colors.success, bg: colors.successSoft },
  warning: { fg: colors.warning, bg: colors.warningSoft },
  danger: { fg: colors.danger, bg: colors.dangerSoft },
  muted: { fg: colors.muted, bg: colors.surface2 },
};

const shadow: ViewStyle = {
  shadowColor: "#0f1222",
  shadowOpacity: 0.07,
  shadowRadius: 18,
  shadowOffset: { width: 0, height: 8 },
  elevation: 2,
};

export const styles = StyleSheet.create({
  screen: { padding: 20, paddingBottom: 36, gap: 16, backgroundColor: colors.bg, flexGrow: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  gap: { gap: 8 },
  gapLg: { gap: 14 },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  grow: { flex: 1, minWidth: 0 },
  card: {
    backgroundColor: colors.card,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 18,
    gap: 12,
    ...shadow,
  },
  h1: { fontSize: 28, fontWeight: "800", color: colors.text, letterSpacing: -0.6 },
  h2: { fontSize: 18, fontWeight: "700", color: colors.text, letterSpacing: -0.2 },
  p: { fontSize: 16, color: colors.ink2, lineHeight: 23 },
  strong: { fontWeight: "700", color: colors.text },
  muted: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  eyebrow: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.muted,
    letterSpacing: 1.1,
    textTransform: "uppercase",
  },
  error: { fontSize: 15, color: colors.danger, lineHeight: 21 },
  notice: {
    backgroundColor: colors.notice,
    padding: 14,
    borderRadius: 14,
    color: "#7a4b00",
    fontSize: 14,
    lineHeight: 20,
    overflow: "hidden",
  },
  label: { fontSize: 14, fontWeight: "600", color: colors.ink2, marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 16,
    backgroundColor: colors.surface2,
    color: colors.text,
  },
  button: {
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
  },
  lg: { paddingVertical: 17, borderRadius: 18 },
  primary: { backgroundColor: colors.primary, ...shadow, shadowColor: colors.primary, shadowOpacity: 0.3 },
  secondary: { backgroundColor: colors.primarySoft },
  danger: { backgroundColor: colors.danger },
  ghost: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chip: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 999,
    alignSelf: "flex-start",
  },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  btnText: { fontSize: 16, fontWeight: "700" },
  band: { fontSize: 44, fontWeight: "800", color: colors.text, letterSpacing: -1 },
  option: {
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: colors.card,
  },
  optionSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  optionText: { fontSize: 15, fontWeight: "600", color: colors.ink2 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    alignSelf: "flex-start",
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  pillText: { fontSize: 12, fontWeight: "700" },
  tile: { alignItems: "center", justifyContent: "center" },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  listRow: { flexDirection: "row", alignItems: "center", gap: 12 },
});

export function Screen({
  children,
  dark = false,
  top = false,
  style,
}: {
  children: ReactNode;
  dark?: boolean;
  /** Pads for the status bar, on screens drawn without a navigation header. */
  top?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ backgroundColor: dark ? colors.stage : colors.bg }}
      contentContainerStyle={[
        styles.screen,
        dark && { backgroundColor: colors.stage },
        top && { paddingTop: insets.top + 16 },
        style,
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

export const Card = ({
  children,
  label,
  style,
}: {
  children: ReactNode;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) => (
  <View style={[styles.card, style]} accessibilityLabel={label}>
    {children}
  </View>
);

/** A card title with an optional badge or action on the right. */
export const CardHead = ({ title, right }: { title: string; right?: ReactNode }) => (
  <View style={styles.between}>
    <H2 style={styles.grow}>{title}</H2>
    {right}
  </View>
);

export const H1 = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => (
  <Text style={[styles.h1, style]} accessibilityRole="header">
    {children}
  </Text>
);
export const H2 = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => (
  <Text style={[styles.h2, style]} accessibilityRole="header">
    {children}
  </Text>
);
export const P = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => (
  <Text style={[styles.p, style]}>{children}</Text>
);
export const Muted = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => (
  <Text style={[styles.muted, style]}>{children}</Text>
);
export const Eyebrow = ({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) => (
  <Text style={[styles.eyebrow, style]}>{children}</Text>
);
export const Notice = ({ children }: { children: ReactNode }) => (
  <Text style={styles.notice}>{children}</Text>
);
export const ErrorText = ({ children }: { children: ReactNode }) => (
  <Text style={styles.error} accessibilityRole="alert">
    {children}
  </Text>
);
export const Divider = () => <View style={styles.divider} />;

/** A screen's title, with a short line under it. */
export const PageHead = ({ title, sub, eyebrow }: { title: string; sub?: string; eyebrow?: string }) => (
  <View style={{ gap: 4 }}>
    {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
    <H1>{title}</H1>
    {sub && <Muted>{sub}</Muted>}
  </View>
);

export function Icon({
  name,
  size = 20,
  color = colors.text,
  strokeWidth = 1.8,
}: {
  name: IconName;
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  const filled = FILLED_ICONS.has(name);
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path
        d={ICON_PATHS[name]}
        fill={filled ? color : "none"}
        stroke={filled ? "none" : color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** The app's mark: a speech bubble with sound waves. */
export function Logo({ size = 36, light = false }: { size?: number; light?: boolean }) {
  const bg = light ? "#ffffff" : colors.primary;
  const fg = light ? colors.primary : "#ffffff";
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Rect width={32} height={32} rx={9} fill={bg} />
      <Path d={LOGO_BUBBLE} fill={fg} />
      <Path d={LOGO_WAVES} stroke={bg} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

/** A circular gauge: `value` of `max`, with the label in the middle. */
export function Ring({
  value,
  max,
  size = 120,
  stroke = 10,
  color = colors.primary,
  track = colors.primarySoft,
  children,
}: {
  value: number;
  max: number;
  size?: number;
  stroke?: number;
  color?: string;
  track?: string;
  children?: ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, max > 0 ? value / max : 0));
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg
        width={size}
        height={size}
        style={StyleSheet.absoluteFill}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        {f > 0 && (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            stroke={color}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${c * f} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </Svg>
      {children}
    </View>
  );
}

/** A thin progress bar. */
export function Bar({
  value,
  max = 1,
  color = colors.primary,
  track = colors.primarySoft,
  height = 8,
}: {
  value: number;
  max?: number;
  color?: string;
  track?: string;
  height?: number;
}) {
  const f = Math.max(0, Math.min(1, max > 0 ? value / max : 0));
  return (
    <View style={{ height, borderRadius: height, backgroundColor: track, overflow: "hidden" }}>
      <View style={{ height, borderRadius: height, width: `${f * 100}%`, backgroundColor: color }} />
    </View>
  );
}

export function Pill({
  children,
  tone = "brand",
  icon,
  light = false,
}: {
  children: ReactNode;
  tone?: Tone;
  icon?: IconName;
  /** White on a translucent panel, for use on a gradient or the dark lesson stage. */
  light?: boolean;
}) {
  const c = light ? { fg: "#ffffff", bg: "rgba(255,255,255,0.16)" } : TONES[tone];
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      {icon && <Icon name={icon} size={13} color={c.fg} strokeWidth={2.2} />}
      <Text style={[styles.pillText, { color: c.fg }]}>{children}</Text>
    </View>
  );
}

/** A rounded square holding one icon. */
export function Tile({ icon, tone = "brand", size = 44 }: { icon: IconName; tone?: Tone; size?: number }) {
  const c = TONES[tone];
  return (
    <View
      style={[styles.tile, { width: size, height: size, borderRadius: size * 0.32, backgroundColor: c.bg }]}
    >
      <Icon name={icon} size={Math.round(size * 0.48)} color={c.fg} strokeWidth={2} />
    </View>
  );
}

/** A soft gradient panel, as on the web app's lesson card. */
export function Gradient({
  children,
  style,
  from = colors.primary,
  to = colors.primary2,
  id = "g",
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  from?: string;
  to?: string;
  /** Unique per screen, so two gradients on one page don't share a definition. */
  id?: string;
}) {
  return (
    <View style={[{ borderRadius: 26, overflow: "hidden", padding: 22, gap: 14 }, style]}>
      <Svg
        width="100%"
        height="100%"
        style={StyleSheet.absoluteFill}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={from} />
            <Stop offset="1" stopColor={to} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
        <Circle cx="92%" cy="6%" r="90" fill="#ffffff" opacity={0.08} />
        <Circle cx="100%" cy="100%" r="70" fill="#ffffff" opacity={0.06} />
      </Svg>
      {children}
    </View>
  );
}

export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colors.primarySoft,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: size * 0.38, fontWeight: "800", color: colors.primary }}>{initials}</Text>
    </View>
  );
}

type ButtonKind = "primary" | "secondary" | "danger" | "link" | "ghost" | "chip" | "icon";

export function Button({
  title,
  onPress,
  kind = "primary",
  disabled = false,
  icon,
  iconRight,
  large = false,
  color,
}: {
  title: string;
  onPress: () => void;
  kind?: ButtonKind;
  disabled?: boolean;
  icon?: IconName;
  iconRight?: IconName;
  large?: boolean;
  /** Text and icon colour for link, ghost and icon buttons. */
  color?: string;
}) {
  if (kind === "link") {
    const fg = color ?? colors.primary;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={8}
        style={({ pressed }) => [
          styles.row,
          { gap: 6, alignSelf: "flex-start" },
          pressed && { opacity: 0.6 },
          disabled && styles.disabled,
        ]}
      >
        {icon && <Icon name={icon} size={17} color={fg} strokeWidth={2} />}
        <Text style={[styles.p, { color: fg, fontWeight: "700" }]}>{title}</Text>
        {iconRight && <Icon name={iconRight} size={17} color={fg} strokeWidth={2} />}
      </Pressable>
    );
  }
  if (kind === "icon")
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={6}
        style={({ pressed }) => [
          {
            width: 38,
            height: 38,
            borderRadius: 12,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.surface2,
            borderWidth: 1,
            borderColor: colors.border,
          },
          pressed && styles.pressed,
          disabled && styles.disabled,
        ]}
      >
        <Icon name={icon ?? "check"} size={18} color={color ?? colors.ink2} />
      </Pressable>
    );
  const fg =
    kind === "primary" || kind === "danger"
      ? colors.primaryText
      : kind === "secondary"
        ? colors.primary
        : (color ?? colors.text);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[kind],
        large && styles.lg,
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {icon && <Icon name={icon} size={kind === "chip" ? 15 : 18} color={fg} strokeWidth={2} />}
      <Text style={[styles.btnText, kind === "chip" && { fontSize: 14 }, { color: fg }]}>{title}</Text>
      {iconRight && <Icon name={iconRight} size={18} color={fg} strokeWidth={2} />}
    </Pressable>
  );
}

export function Field({ label, style, ...input }: { label: string } & TextInputProps) {
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={[styles.input, input.multiline && { minHeight: 96, textAlignVertical: "top" }, style]}
        {...input}
      />
    </View>
  );
}

export function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={[styles.between, { paddingVertical: 4 }]}>
      <Text style={[styles.p, { flex: 1, fontSize: 15 }]}>{label}</Text>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.primary, false: colors.border }}
        thumbColor="#ffffff"
        ios_backgroundColor={colors.border}
      />
    </View>
  );
}

/** A row of options, one of which is chosen; stands in for a select or radio group. */
export function Options<T extends string | number>({
  label,
  options,
  value,
  onChange,
  render = (v) => String(v),
  icons,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  render?: (v: T) => string;
  /** Shows the options as full-width tiles, each with its icon. */
  icons?: (v: T) => IconName;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={styles.label}>{label}</Text>
      <View style={icons ? styles.gap : styles.row}>
        {options.map((o) => {
          const on = o === value;
          return (
            <Pressable
              key={String(o)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => onChange(o)}
              style={[styles.option, on && styles.optionSelected, icons && [styles.listRow, { padding: 12 }]]}
            >
              {icons && <Tile icon={icons(o)} tone={on ? "brand" : "muted"} size={38} />}
              <Text style={[styles.optionText, on && { color: colors.primary }, icons && styles.grow]}>
                {render(o)}
              </Text>
              {icons && on && <Icon name="check" size={18} color={colors.primary} strokeWidth={2.4} />}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Each scoring criterion's colour, as on the web report. */
export const CRITERION_COLOR = { fc: colors.fc, lr: colors.lr, gra: colors.gra, pron: colors.pron } as const;

/** One bar per scoring criterion, out of 9. */
export function CriteriaBars({ bands }: { bands: Partial<Record<Criterion, number | null | undefined>> }) {
  const { t } = useTranslation();
  const present = CRITERIA.filter((c) => typeof bands[c] === "number");
  if (present.length === 0) return null;
  return (
    <View style={styles.gapLg}>
      {present.map((c) => (
        <View key={c} style={{ gap: 6 }}>
          <View style={styles.between}>
            <View style={styles.listRow}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: CRITERION_COLOR[c] }} />
              <Text style={[styles.p, { fontSize: 15 }]}>{t(`report.criteria.${c}`)}</Text>
            </View>
            <Text style={[styles.strong, { fontSize: 15 }]}>{formatBand(bands[c]!)}</Text>
          </View>
          <Bar value={bands[c]!} max={9} color={CRITERION_COLOR[c]} track={colors.surface2} />
        </View>
      ))}
    </View>
  );
}
