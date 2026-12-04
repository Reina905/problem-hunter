export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "ph-theme";

/** Accepts only the two valid stored values; anything else means "no preference". */
export function parseStoredTheme(value: unknown): Theme | null {
  return value === "light" || value === "dark" ? value : null;
}

/** A stored preference always wins; otherwise the system value decides. */
export function resolveTheme(stored: Theme | null, systemPrefersDark: boolean): Theme {
  if (stored !== null) return stored;
  return systemPrefersDark ? "dark" : "light";
}

export function nextTheme(current: Theme): Theme {
  return current === "light" ? "dark" : "light";
}

export function toggleLabel(current: Theme): "Switch to dark theme" | "Switch to light theme" {
  return current === "light" ? "Switch to dark theme" : "Switch to light theme";
}
