"use client";

import { useEffect, useRef, useState } from "react";
import { THEME_STORAGE_KEY, toggleTheme, type ThemePreference } from "@/lib/theme/theme-preference";

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemePreference | null>(null);
  useEffect(() => {
    // Read the already-applied bootstrap choice without resetting the page theme.
    setTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
  }, []);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The browser does not scroll a field that is partly in view when it gets focus (a textarea
    // whose caret shows), so it can stay under this button. Scroll it clear: html has
    // scroll-padding-bottom for the button.
    const onFocusIn = (event: FocusEvent) => {
      const button = buttonRef.current;
      const target = event.target;
      if (!button || !(target instanceof Element) || target === button) return;
      const field = target.getBoundingClientRect();
      const own = button.getBoundingClientRect();
      if (field.bottom > own.top && field.top < own.bottom && field.right > own.left && field.left < own.right) {
        target.scrollIntoView({ block: "nearest" });
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  // Keep server and first hydration markup identical, without a misleading control.
  if (theme === null) return null;
  const onToggle = () => {
    const next = toggleTheme(theme);
    setTheme(next);
    document.documentElement.classList.toggle("dark", next === "dark");
    document.documentElement.style.colorScheme = next;
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* Keep in-memory choice. */ }
  };
  // The visible text is the name, and says what pressing it does from the current theme.
  // globals.css pads the page bottom so the button never covers the end of a page.
  return (
    <button ref={buttonRef} type="button" onClick={onToggle}
      className="fixed bottom-4 right-4 z-50 rounded-lg border border-pink-500 bg-neutral-950 px-4 py-3 text-sm font-semibold text-white shadow-lg hover:bg-neutral-800">
      {theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
    </button>
  );
}
