import { StyleSheet, Text, View } from "react-native";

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
        <Text>{text}</Text>
      </View>
    ))}
  </View>
);

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12 },
  pane: { flex: 1, gap: 4 },
  label: { fontWeight: "600" },
});
