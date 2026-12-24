import { Tabs } from "expo-router";

import { DETAIL_ROUTES, NAV_ITEMS } from "@/lib/navigation";

const RootLayout = () => (
  <Tabs>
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
);

export default RootLayout;
