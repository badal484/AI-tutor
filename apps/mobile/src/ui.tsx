import type { ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";

export const colors = {
  bg: "#f6f7fb",
  card: "#ffffff",
  text: "#1b1f2a",
  muted: "#5d6475",
  border: "#dde1ea",
  primary: "#3949ab",
  primaryText: "#ffffff",
  danger: "#c62828",
  notice: "#fff8e1",
  selected: "#e8eaf6",
};

export const styles = StyleSheet.create({
  screen: { padding: 16, gap: 12, backgroundColor: colors.bg, flexGrow: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  gap: { gap: 8 },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    gap: 8,
  },
  h1: { fontSize: 24, fontWeight: "700", color: colors.text },
  h2: { fontSize: 18, fontWeight: "600", color: colors.text },
  p: { fontSize: 16, color: colors.text, lineHeight: 22 },
  muted: { fontSize: 14, color: colors.muted },
  error: { fontSize: 15, color: colors.danger },
  notice: { backgroundColor: colors.notice, padding: 12, borderRadius: 8, color: colors.text },
  label: { fontSize: 14, color: colors.muted, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    backgroundColor: colors.card,
    color: colors.text,
  },
  button: { borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, alignItems: "center" },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.primary },
  danger: { backgroundColor: colors.danger },
  disabled: { opacity: 0.5 },
  band: { fontSize: 40, fontWeight: "700", color: colors.primary },
  option: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
  },
  optionSelected: { borderColor: colors.primary, backgroundColor: colors.selected },
});

export function Screen({ children }: { children: ReactNode }) {
  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export const Card = ({ children, label }: { children: ReactNode; label?: string }) => (
  <View style={styles.card} accessibilityLabel={label}>
    {children}
  </View>
);
export const H1 = ({ children }: { children: ReactNode }) => (
  <Text style={styles.h1} accessibilityRole="header">
    {children}
  </Text>
);
export const H2 = ({ children }: { children: ReactNode }) => (
  <Text style={styles.h2} accessibilityRole="header">
    {children}
  </Text>
);
export const P = ({ children }: { children: ReactNode }) => <Text style={styles.p}>{children}</Text>;
export const Muted = ({ children }: { children: ReactNode }) => <Text style={styles.muted}>{children}</Text>;
export const Notice = ({ children }: { children: ReactNode }) => (
  <Text style={styles.notice}>{children}</Text>
);
export const ErrorText = ({ children }: { children: ReactNode }) => (
  <Text style={styles.error} accessibilityRole="alert">
    {children}
  </Text>
);

export function Button({
  title,
  onPress,
  kind = "primary",
  disabled = false,
}: {
  title: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "danger" | "link";
  disabled?: boolean;
}) {
  if (kind === "link")
    return (
      <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} hitSlop={8}>
        <Text style={[styles.p, { color: colors.primary }, disabled && styles.disabled]}>{title}</Text>
      </Pressable>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, styles[kind], disabled && styles.disabled]}
    >
      <Text style={[styles.p, { color: kind === "secondary" ? colors.primary : colors.primaryText }]}>
        {title}
      </Text>
    </Pressable>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} style={styles.input} {...input} />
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
    <View style={[styles.row, { justifyContent: "space-between", flexWrap: "nowrap" }]}>
      <Text style={[styles.p, { flex: 1 }]}>{label}</Text>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} />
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
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  render?: (v: T) => string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.row}>
        {options.map((o) => (
          <Pressable
            key={String(o)}
            accessibilityRole="radio"
            accessibilityState={{ checked: o === value }}
            onPress={() => onChange(o)}
            style={[styles.option, o === value && styles.optionSelected]}
          >
            <Text style={styles.p}>{render(o)}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
