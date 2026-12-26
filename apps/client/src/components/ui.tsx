import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { colors, radius, spacing } from "@/lib/theme";

type Tone = "neutral" | "active" | "success" | "danger" | "warning";

const toneColors: Record<Tone, { bg: string; fg: string }> = {
  neutral: { bg: colors.surface, fg: colors.muted },
  active: { bg: colors.accentSoft, fg: colors.accent },
  success: { bg: colors.successSoft, fg: colors.success },
  danger: { bg: colors.dangerSoft, fg: colors.danger },
  warning: { bg: colors.warningSoft, fg: colors.warning },
};

export const Chip = ({ label, tone = "neutral" }: { label: string; tone?: Tone }) => (
  <View style={[styles.chip, { backgroundColor: toneColors[tone].bg }]}>
    <Text style={[styles.chipText, { color: toneColors[tone].fg }]}>{label}</Text>
  </View>
);

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  compact?: boolean;
};

export const Button = ({ label, onPress, variant = "secondary", disabled, compact }: ButtonProps) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    accessibilityRole="button"
    accessibilityLabel={label}
    style={({ pressed }) => [
      styles.button,
      variant === "primary" && { backgroundColor: colors.accent },
      variant === "danger" && { backgroundColor: colors.dangerSoft },
      variant === "ghost" && { backgroundColor: "transparent", borderWidth: 0 },
      compact && { paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
      (disabled || pressed) && { opacity: disabled ? 0.4 : 0.75 },
    ]}
  >
    <Text
      style={[
        styles.buttonText,
        variant === "primary" && { color: colors.onAccent },
        variant === "danger" && { color: colors.danger },
        variant === "ghost" && { color: colors.accent },
      ]}
    >
      {label}
    </Text>
  </Pressable>
);

type FieldProps = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  monospace?: boolean;
  error?: string;
  keyboardType?: "default" | "numeric";
};

export const Field = ({ label, value, onChangeText, placeholder, multiline, monospace, error, keyboardType }: FieldProps) => (
  <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      multiline={multiline}
      keyboardType={keyboardType}
      accessibilityLabel={label}
      style={[styles.input, multiline && styles.multiline, monospace && styles.monospace]}
    />
    {error ? <Text style={styles.errorText}>{error}</Text> : null}
  </View>
);

export const OptionPicker = <T extends string,>({
  label,
  value,
  options,
  onChange,
}: {
  label?: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) => (
  <View style={styles.field}>
    {label ? <Text style={styles.label}>{label}</Text> : null}
    <View style={styles.optionRow}>
      {options.map((option) => (
        <Pressable
          key={option}
          onPress={() => onChange(option)}
          accessibilityRole="button"
          accessibilityLabel={option}
          accessibilityState={{ selected: option === value }}
          style={[styles.option, option === value && styles.optionSelected]}
        >
          <Text style={[styles.optionText, option === value && { color: colors.accent }]}>{option}</Text>
        </Pressable>
      ))}
    </View>
  </View>
);

export const Notice = ({
  text,
  tone = "neutral",
  actionLabel,
  onAction,
}: {
  text: string;
  tone?: Tone;
  actionLabel?: string;
  onAction?: () => void;
}) => (
  <View style={[styles.notice, { backgroundColor: toneColors[tone].bg }]}>
    <Text style={[styles.noticeText, { color: toneColors[tone].fg }]}>{text}</Text>
    {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} compact /> : null}
  </View>
);

export const Loading = ({ rows = 4 }: { rows?: number }) => (
  <View style={styles.loading} accessibilityLabel="Loading">
    <ActivityIndicator color={colors.accent} />
    {Array.from({ length: rows }, (_, i) => (
      <View key={i} style={[styles.skeleton, { width: `${92 - i * 12}%` }]} />
    ))}
  </View>
);

export const ProgressBar = ({ value, max, tone = "active" }: { value: number; max: number; tone?: Tone }) => {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <View style={styles.track}>
      <View style={[styles.fill, { width: `${ratio * 100}%`, backgroundColor: toneColors[tone].fg }]} />
    </View>
  );
};

export const Meta = ({ label, value }: { label: string; value: ReactNode }) => (
  <View style={styles.meta}>
    <Text style={styles.metaLabel}>{label}</Text>
    {typeof value === "string" || typeof value === "number" ? <Text style={styles.metaValue}>{value}</Text> : value}
  </View>
);

export const Row = ({ children, style }: { children: ReactNode; style?: object }) => (
  <View style={[styles.row, style]}>{children}</View>
);

export const Muted = ({ children }: { children: ReactNode }) => <Text style={styles.muted}>{children}</Text>;

const styles = StyleSheet.create({
  chip: { paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: 999, alignSelf: "flex-start" },
  chipText: { fontSize: 12, fontWeight: "600" },
  button: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignSelf: "flex-start",
  },
  buttonText: { fontSize: 14, fontWeight: "600", color: colors.text },
  field: { gap: spacing.xs },
  label: { fontSize: 13, fontWeight: "600", color: colors.muted },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing.sm,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.background,
  },
  multiline: { minHeight: 96, textAlignVertical: "top" },
  monospace: { fontFamily: "monospace", fontSize: 13, minHeight: 200 },
  errorText: { color: colors.danger, fontSize: 13 },
  optionRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  option: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: spacing.sm, paddingVertical: 5 },
  optionSelected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  optionText: { fontSize: 13, color: colors.text },
  notice: { padding: spacing.md, borderRadius: radius.md, gap: spacing.sm },
  noticeText: { fontSize: 14, lineHeight: 20 },
  loading: { gap: spacing.md, paddingVertical: spacing.xl },
  skeleton: { height: 14, borderRadius: radius.sm, backgroundColor: colors.surface },
  track: { height: 6, borderRadius: 999, backgroundColor: colors.border, overflow: "hidden" },
  fill: { height: 6, borderRadius: 999 },
  meta: { gap: 2 },
  metaLabel: { fontSize: 12, color: colors.muted, textTransform: "uppercase", letterSpacing: 0.4 },
  metaValue: { fontSize: 15, color: colors.text },
  row: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, alignItems: "center" },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
});
