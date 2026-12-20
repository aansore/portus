import type { AppLanguage } from "../types";
import { en, type TranslationKey } from "./en.ts";
import { zh } from "./zh.ts";

export type { AppLanguage, TranslationKey };

export const LANGUAGE_STORAGE_KEY = "portus_lang";

export function normalizeLanguage(raw?: string | null): AppLanguage {
  if (!raw) return "en";
  const lower = raw.trim().toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-") || lower.startsWith("zh_")) return "zh";
  return "en";
}

export function detectInitialLanguage(): AppLanguage {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (saved === "zh" || saved === "en") return saved;
    }
  } catch {
    // ignore storage errors
  }
  try {
    if (typeof navigator !== "undefined" && navigator.language) {
      return normalizeLanguage(navigator.language);
    }
  } catch {
    // ignore navigator errors
  }
  return "en";
}

export function persistLanguagePreference(lang: AppLanguage): void {
  const normalized = normalizeLanguage(lang);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, normalized);
    }
  } catch {
    // ignore storage errors
  }
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.lang = normalized === "zh" ? "zh-CN" : "en";
    }
  } catch {
    // ignore DOM errors
  }
}

export function translate(
  lang: AppLanguage,
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  const dict = lang === "zh" ? zh : en;
  const template = dict[key] ?? en[key] ?? key;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

let activeStoreLanguage: AppLanguage = detectInitialLanguage();

export function setActiveStoreLanguage(lang: AppLanguage): void {
  activeStoreLanguage = normalizeLanguage(lang);
}

export function getActiveStoreLanguage(): AppLanguage {
  return activeStoreLanguage;
}

export function tStore(
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  return translate(activeStoreLanguage, key, params);
}
