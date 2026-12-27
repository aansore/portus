import type { TerminalCursorStyle, UiThemeMode } from "../types";

export const UI_THEME_STORAGE_KEY = "portus_ui_theme_mode";

export interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeUiThemeMode(raw: unknown): UiThemeMode {
  if (raw === "light" || raw === "dark" || raw === "system") {
    return raw;
  }
  return "system";
}

export function normalizeCursorStyle(raw: unknown): TerminalCursorStyle {
  if (raw === "block" || raw === "underline" || raw === "bar") {
    return raw;
  }
  return "block";
}

export function resolveUiTheme(
  mode: UiThemeMode,
  systemPrefersDark: boolean
): "light" | "dark" {
  if (mode === "light" || mode === "dark") {
    return mode;
  }
  return systemPrefersDark ? "dark" : "light";
}

export function readCachedUiThemeMode(
  storage: ThemeStorageLike | null | undefined
): UiThemeMode {
  if (!storage) return "system";
  try {
    return normalizeUiThemeMode(storage.getItem(UI_THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeCachedUiThemeMode(
  storage: ThemeStorageLike | null | undefined,
  mode: UiThemeMode
): void {
  if (!storage) return;
  try {
    storage.setItem(UI_THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore restricted storage environments
  }
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyUiThemeToDocument(resolved: "light" | "dark"): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.setAttribute("data-theme", resolved);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute(
      "content",
      resolved === "dark" ? "#0e131d" : "#f3f5f9"
    );
  }
}
