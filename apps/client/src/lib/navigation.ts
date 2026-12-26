import type { Href } from "expo-router";

export type NavItem = {
  /** Route name as Expo Router sees it, relative to src/app */
  name: string;
  label: string;
  href: Href;
  /** Shown as a bottom tab on Android; everything shows in the web sidebar */
  tab: boolean;
};

export const NAV_ITEMS: readonly NavItem[] = [
  { name: "index", label: "Dashboard", href: "/", tab: true },
  { name: "chat/[threadId]", label: "Chat", href: "/chat/new", tab: true },
  { name: "research/index", label: "Research", href: "/research", tab: true },
  { name: "library/index", label: "Library", href: "/library", tab: true },
  { name: "knowledge/index", label: "Knowledge", href: "/knowledge", tab: false },
  { name: "prompts/index", label: "Prompts", href: "/prompts", tab: false },
  { name: "skills/index", label: "Skills", href: "/skills", tab: false },
  { name: "workflows/index", label: "Workflows", href: "/workflows", tab: false },
  { name: "evals/datasets/index", label: "Datasets", href: "/evals/datasets", tab: false },
  { name: "settings", label: "Settings", href: "/settings", tab: true },
];

/** Routes reached from other screens, never from the nav */
export const DETAIL_ROUTES = [
  "research/[runId]",
  "library/[docId]",
  "evals/experiments/[id]",
  "evals/experiments/compare",
  "history/[kind]/[id]",
] as const;
