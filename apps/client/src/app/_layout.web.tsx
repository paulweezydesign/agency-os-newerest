import { Link, Slot } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { NAV_ITEMS } from "@/lib/navigation";

const RootLayout = () => (
  <View style={styles.shell}>
    <View style={styles.sidebar} accessibilityRole="navigation">
      {NAV_ITEMS.map(({ name, label, href }) => (
        <Link key={name} href={href} style={styles.link}>
          <Text>{label}</Text>
        </Link>
      ))}
    </View>
    <View style={styles.content}>
      <Slot />
    </View>
  </View>
);

const styles = StyleSheet.create({
  shell: { flex: 1, flexDirection: "row" },
  sidebar: { width: 220, padding: 16, gap: 8, borderRightWidth: 1, borderRightColor: "#e5e5e5" },
  link: { paddingVertical: 6 },
  content: { flex: 1 },
});

export default RootLayout;
