import { ScrollView, StyleSheet, Text, View } from "react-native";

import { colors, spacing } from "@/lib/theme";

export const DataTable = ({ columns, rows }: { columns: string[]; rows: string[][] }) => (
  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
    <View style={styles.table}>
      <View style={[styles.row, styles.header]}>
        {columns.map((column) => (
          <Text key={column} style={[styles.cell, styles.headerText]} numberOfLines={2}>
            {column}
          </Text>
        ))}
      </View>
      {rows.map((row, index) => (
        <View key={index} style={styles.row}>
          {row.map((cell, cellIndex) => (
            <Text key={cellIndex} style={styles.cell}>
              {cell}
            </Text>
          ))}
        </View>
      ))}
    </View>
  </ScrollView>
);

const styles = StyleSheet.create({
  table: { minWidth: 560, borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: "hidden" },
  row: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.border },
  header: { borderTopWidth: 0, backgroundColor: colors.surface },
  cell: { width: 190, padding: spacing.sm, fontSize: 13, color: colors.text },
  headerText: { fontWeight: "700", color: colors.muted },
});
