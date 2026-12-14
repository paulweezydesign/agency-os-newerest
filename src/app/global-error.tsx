"use client";

import { Geist, Geist_Mono } from "next/font/google";
import { useEffect } from "react";
import "./globals.css";
import { ERROR_PAGE_TITLE, ErrorContent, type ErrorPageProps } from "./error";
import {
  DEFAULT_THEME,
  parseThemePreference,
  THEME_BOOTSTRAP_SCRIPT,
  THEME_STORAGE_KEY,
} from "@/lib/theme/theme-preference";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const applyStoredTheme = () => {
  let theme = DEFAULT_THEME;
  try {
    theme = parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    // Storage can be unavailable. Keep the default.
  }
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
};

// React does not run the bootstrap script when this page replaces the layout in the browser.
const StoredTheme = () => {
  useEffect(applyStoredTheme, []);
  return null;
};

// Loads the whole document again: the root layout that failed is part of what the server sends.
export const reloadPage = () => window.location.reload();

// Replaces the root layout when it fails, so it brings its own html, body and theme.
const GlobalErrorPage = ({ error }: ErrorPageProps) => (
  <html lang="en" className="dark" suppressHydrationWarning>
    <head>
      <title>{ERROR_PAGE_TITLE}</title>
      <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
    </head>
    <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      <StoredTheme />
      <ErrorContent digest={error.digest} retry={reloadPage} fullReload />
    </body>
  </html>
);

export default GlobalErrorPage;
