import { StyleSheet, Text, View } from "react-native";

import { colors } from "@/lib/theme";

type DiffViewerProps = {
  before: string;
  after: string;
  beforeLabel?: string;
  afterLabel?: string;
};

export const DiffViewer = ({ before, after, beforeLabel = "Before", afterLabel = "After" }: DiffViewerProps) => (
  <View style={styles.row}>
    {[
      { label: beforeLabel, text: before },
      { label: afterLabel, text: after },
    ].map(({ label, text }) => (
      <View key={label} style={styles.pane}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.text}>{text}</Text>
      </View>
    ))}
  </View>
);

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  pane: { flex: 1, flexBasis: 260, gap: 4, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12 },
  label: { fontWeight: "600", color: colors.muted },
  text: { color: colors.text, fontSize: 14, lineHeight: 20 },
});
