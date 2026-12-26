import { Tabs } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { DETAIL_ROUTES, NAV_ITEMS } from "@/lib/navigation";
import { colors } from "@/lib/theme";

const RootLayout = () => (
  <>
    <StatusBar style="light" />
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.text,
        headerShadowVisible: false,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      {NAV_ITEMS.map(({ name, label, href, tab }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{ title: label, href: tab ? href : null }}
        />
      ))}
      {DETAIL_ROUTES.map((name) => (
        <Tabs.Screen key={name} name={name} options={{ href: null }} />
      ))}
    </Tabs>
  </>
);

export default RootLayout;
