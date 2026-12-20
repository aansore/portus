import { useCallback } from "react";
import { usePortusStore } from "../store/usePortusStore";
import {
  type AppLanguage,
  detectInitialLanguage,
  getActiveStoreLanguage,
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
  persistLanguagePreference,
  setActiveStoreLanguage,
  translate,
  type TranslationKey,
  tStore,
} from "./core";

export {
  type AppLanguage,
  detectInitialLanguage,
  getActiveStoreLanguage,
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
  persistLanguagePreference,
  setActiveStoreLanguage,
  translate,
  type TranslationKey,
  tStore,
};

export function useI18n() {
  const lang = usePortusStore((s) => s.settings.language);
  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(lang, key, params),
    [lang]
  );
  return { lang, t };
}
