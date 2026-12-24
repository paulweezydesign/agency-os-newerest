import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { colors, spacing } from "@/lib/theme";

export const Screen = ({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) => (
  <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
    <View style={styles.header}>
      <View style={styles.headerText}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
    <View style={styles.body}>{children}</View>
  </ScrollView>
);

export const Section = ({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <View style={styles.section}>
    <View style={styles.sectionHeader}>
      <View style={styles.headerText}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {action}
    </View>
    {children}
  </View>
);

export const EmptyState = ({ title, body, action }: { title: string; body?: string; action?: ReactNode }) => (
  <View style={styles.empty}>
    <Text style={styles.emptyTitle}>{title}</Text>
    {body ? <Text style={styles.subtitle}>{body}</Text> : null}
    {action}
  </View>
);

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: colors.background },
  container: { padding: spacing.xl, gap: spacing.xl, maxWidth: 1200, width: "100%", alignSelf: "center" },
  header: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md, alignItems: "flex-start", justifyContent: "space-between" },
  headerText: { gap: spacing.xs, flexShrink: 1 },
  title: { fontSize: 26, fontWeight: "700", color: colors.text },
  subtitle: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  body: { gap: spacing.xl },
  section: { gap: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.lg },
  sectionHeader: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, alignItems: "center", justifyContent: "space-between" },
  sectionTitle: { fontSize: 17, fontWeight: "700", color: colors.text },
  empty: { gap: spacing.sm, padding: spacing.xl, backgroundColor: colors.surface, borderRadius: 12, alignItems: "flex-start" },
  emptyTitle: { fontSize: 16, fontWeight: "600", color: colors.text },
});
