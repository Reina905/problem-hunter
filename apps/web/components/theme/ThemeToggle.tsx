"use client";

import { useEffect, useState } from "react";
import { IconButton } from "../icon-button/IconButton";
import {
  THEME_STORAGE_KEY,
  nextTheme,
  parseStoredTheme,
  resolveTheme,
  toggleLabel,
  type Theme,
} from "../../lib/theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = theme;
}

function readStoredTheme(): Theme | null {
  try {
    return parseStoredTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

function readAppliedTheme(): Theme {
  return parseStoredTheme(document.documentElement.dataset.theme) ?? "light";
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    setTheme(readAppliedTheme());
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (event: MediaQueryListEvent) => {
      // A stored preference ignores system changes (Requirement 3.6).
      if (readStoredTheme() !== null) return;
      const next = resolveTheme(null, event.matches);
      applyTheme(next);
      setTheme(next);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  function onClick() {
    const next = nextTheme(readAppliedTheme());
    applyTheme(next);
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage unavailable: the choice applies for this page only.
    }
  }

  return (
    <IconButton
      icon={theme === "light" ? "moon" : "sun"}
      label={toggleLabel(theme)}
      onClick={onClick}
    />
  );
}
