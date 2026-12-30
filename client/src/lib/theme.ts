import { useEffect, useState } from "react";
import type { TerminalCursorStyle, UiThemeMode } from "../types";

export const UI_THEME_STORAGE_KEY = "portus_ui_theme_mode";
export const LIGHT_CANVAS_HEX = "#f2f4f8";
export const DARK_CANVAS_HEX = "#090b10";

export interface ThemeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface PortusAndroidSystemBridge {
  setSystemBars?: (isDark: boolean, bgHex: string) => void;
  getSafeInsetsJson?: () => string;
  exitApp?: () => void;
}

export function getPortusAndroidSystem(): PortusAndroidSystemBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (
    window as unknown as {
      PortusAndroidSystem?: PortusAndroidSystemBridge;
    }
  ).PortusAndroidSystem;
}

export function syncAndroidSafeInsetsToDocument(): void {
  if (typeof document === "undefined") return;
  try {
    const raw = getPortusAndroidSystem()?.getSafeInsetsJson?.();
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<
      Record<"top" | "bottom" | "left" | "right", unknown>
    >;
    if (!parsed || typeof parsed !== "object") return;
    const style = document.documentElement.style;
    style.setProperty(
      "--portus-safe-top",
      `${Math.max(0, Number(parsed.top) || 0)}px`
    );
    style.setProperty(
      "--portus-safe-bottom",
      `${Math.max(0, Number(parsed.bottom) || 0)}px`
    );
    style.setProperty(
      "--portus-safe-left",
      `${Math.max(0, Number(parsed.left) || 0)}px`
    );
    style.setProperty(
      "--portus-safe-right",
      `${Math.max(0, Number(parsed.right) || 0)}px`
    );
  } catch {
    // Ignore bridge unavailability or malformed payloads
  }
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
  const isDark = resolved === "dark";
  const bgHex = isDark ? DARK_CANVAS_HEX : LIGHT_CANVAS_HEX;
  const root = document.documentElement;
  root.classList.toggle("dark", isDark);
  root.setAttribute("data-theme", resolved);
  root.style.backgroundColor = bgHex;
  if (document.body) {
    document.body.style.backgroundColor = bgHex;
  }

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", bgHex);
  }

  const appleMeta = document.querySelector(
    'meta[name="apple-mobile-web-app-status-bar-style"]'
  );
  if (appleMeta) {
    appleMeta.setAttribute("content", isDark ? "black-translucent" : "default");
  }

  try {
    getPortusAndroidSystem()?.setSystemBars?.(isDark, bgHex);
  } catch {
    // Ignore bridge unavailability
  }

  try {
    const tauriInternals =
      typeof window !== "undefined"
        ? (
            window as unknown as {
              __TAURI_INTERNALS__?: {
                invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__
        : undefined;
    if (typeof tauriInternals?.invoke === "function") {
      void tauriInternals.invoke("window_set_theme", { isDark }).catch(() => {});
    }
  } catch {
    // Ignore non-Tauri environments
  }
}

export function useResolvedUiTheme(): "light" | "dark" {
  const readCurrent = (): "light" | "dark" => {
    if (typeof document === "undefined") return "light";
    return document.documentElement.classList.contains("dark") ||
      document.documentElement.getAttribute("data-theme") === "dark"
      ? "dark"
      : "light";
  };

  const [resolved, setResolved] = useState<"light" | "dark">(readCurrent);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
      return;
    }
    setResolved(readCurrent());
    const observer = new MutationObserver(() => {
      setResolved(readCurrent());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  return resolved;
}
