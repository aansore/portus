import { normalizeLanguage } from "../i18n/core.ts";
import { normalizeCursorStyle, normalizeUiThemeMode } from "./theme.ts";
import type { AppSettings } from "../types/index.ts";

export const DEVICE_SETTINGS_STORAGE_KEY = "portus_web_device_settings_v1";

export interface DeviceSettingsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 26;

function normalizeFontSize(raw: unknown, fallback: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(num)));
}

export function normalizeAppSettings(
  raw: Partial<AppSettings> | null | undefined,
  defaults: AppSettings
): AppSettings {
  const src = raw && typeof raw === "object" ? raw : {};
  const vkb =
    Array.isArray(src.virtualKeyboardKeys) && src.virtualKeyboardKeys.length > 0
      ? src.virtualKeyboardKeys.filter((k): k is string => typeof k === "string" && k.length > 0)
      : defaults.virtualKeyboardKeys;
  const scrollbackNum = Number(src.scrollback);

  return {
    ...defaults,
    ...src,
    theme:
      typeof src.theme === "string" && src.theme.trim()
        ? src.theme.trim()
        : defaults.theme,
    fontFamily:
      typeof src.fontFamily === "string" && src.fontFamily.trim()
        ? src.fontFamily
        : defaults.fontFamily,
    fontSize: normalizeFontSize(src.fontSize, defaults.fontSize),
    copyOnSelect:
      typeof src.copyOnSelect === "boolean"
        ? src.copyOnSelect
        : defaults.copyOnSelect,
    scrollback:
      Number.isFinite(scrollbackNum) && scrollbackNum >= 500
        ? Math.min(100000, Math.round(scrollbackNum))
        : defaults.scrollback,
    customServerUrl:
      typeof src.customServerUrl === "string"
        ? src.customServerUrl
        : defaults.customServerUrl,
    customUpdaterUrl:
      typeof src.customUpdaterUrl === "string"
        ? src.customUpdaterUrl
        : defaults.customUpdaterUrl,
    autoCheckUpdates:
      typeof src.autoCheckUpdates === "boolean"
        ? src.autoCheckUpdates
        : defaults.autoCheckUpdates,
    virtualKeyboardKeys: vkb.length > 0 ? vkb : defaults.virtualKeyboardKeys,
    language: normalizeLanguage(src.language ?? defaults.language),
    cursorStyle: normalizeCursorStyle(src.cursorStyle ?? defaults.cursorStyle),
    uiTheme: normalizeUiThemeMode(src.uiTheme ?? defaults.uiTheme),
  };
}

export function readDeviceSettings(
  storage: DeviceSettingsStorageLike | null | undefined,
  defaults: AppSettings
): AppSettings {
  if (!storage) {
    return { ...defaults };
  }
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return normalizeAppSettings(parsed, defaults);
  } catch {
    return { ...defaults };
  }
}

export function writeDeviceSettings(
  storage: DeviceSettingsStorageLike | null | undefined,
  settings: AppSettings,
  defaults: AppSettings = settings
): AppSettings {
  const normalized = normalizeAppSettings(settings, defaults);
  if (!storage) return normalized;
  try {
    storage.setItem(DEVICE_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota or restricted webview errors
  }
  return normalized;
}
