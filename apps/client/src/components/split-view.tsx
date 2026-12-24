import type { ReactNode } from "react";
import { Platform, StyleSheet, View, useWindowDimensions } from "react-native";

import { colors } from "@/lib/theme";

export const splitAvailable = (width: number) => Platform.OS === "web" && width >= 1000;

/**
 * List and detail side by side on wide web layouts, one pane on Android.
 * Pass detailActive when the narrow layout should show the detail instead of the list.
 */
export const SplitView = ({
  list,
  detail,
  detailActive = false,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailActive?: boolean;
}) => {
  const { width } = useWindowDimensions();
  if (!splitAvailable(width)) return <View style={styles.stack}>{detailActive ? detail : list}</View>;
  return (
    <View style={styles.split}>
      <View style={styles.list}>{list}</View>
      <View style={styles.detail}>{detail}</View>
    </View>
  );
};

const styles = StyleSheet.create({
  stack: { gap: 16 },
  split: { flexDirection: "row", gap: 24, alignItems: "flex-start" },
  list: { width: 340, gap: 8, borderRightWidth: 1, borderRightColor: colors.border, paddingRight: 16 },
  detail: { flex: 1, gap: 16 },
});
