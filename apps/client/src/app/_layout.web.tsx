import { Link, Slot, usePathname } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { NAV_ITEMS } from "@/lib/navigation";
import { colors } from "@/lib/theme";

const RootLayout = () => {
  const pathname = usePathname();
  return (
    <View style={styles.shell}>
      <View style={styles.sidebar} accessibilityRole="navigation">
        <Text style={styles.brand}>RAG Starter</Text>
        {NAV_ITEMS.map(({ name, label, href }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(String(href).replace("/new", ""));
          return (
            <Link key={name} href={href} style={[styles.link, active && styles.linkActive]}>
              <Text style={[styles.linkText, active && styles.linkTextActive]}>{label}</Text>
            </Link>
          );
        })}
      </View>
      <View style={styles.content}>
        <Slot />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  shell: { flex: 1, flexDirection: "row", backgroundColor: colors.background },
  sidebar: { width: 220, padding: 16, gap: 4, borderRightWidth: 1, borderRightColor: colors.border, backgroundColor: colors.background },
  brand: { color: colors.accent, fontSize: 15, fontWeight: "800", letterSpacing: 0.3, marginBottom: 12 },
  link: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8 },
  linkActive: { backgroundColor: colors.accentSoft },
  linkText: { color: colors.muted, fontSize: 14 },
  linkTextActive: { color: colors.accent, fontWeight: "700" },
  content: { flex: 1, backgroundColor: colors.background },
});

export default RootLayout;
