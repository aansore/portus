import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  Clock,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sun,
  Trash2,
} from "lucide-react";
import type { UpdaterController } from "../hooks/useUpdater";
import { useI18n } from "../i18n";
import { DataPortabilitySection } from "./DataPortabilitySection";
import { PortusLogo } from "./PortusLogo";
import {
  appSaveServerUrl,
  authChangePassword,
  isTauriRuntime,
  syncCheckHealth,
  syncDeleteDevice,
  syncLogin,
  syncLogout,
  syncRevokeDevice,
} from "../lib/tauri";
import { sanitizeUserError } from "../lib/errorFormat";
import { getSyncButtonClasses, getSyncButtonState } from "../lib/syncUi";
import { normalizeCursorStyle, normalizeUiThemeMode } from "../lib/theme";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  usePortusStore,
} from "../store/usePortusStore";
import {
  buildTerminalFontFamily,
  matchFontPreset,
  TERMINAL_FONT_PRESETS,
} from "../themes/terminalFonts";
import {
  getTerminalTheme,
  TERMINAL_THEME_LIST,
} from "../themes/terminalThemes";
import type { TerminalCursorStyle, UiThemeMode } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";

interface SettingsViewProps {
  updater: UpdaterController;
}

function readIsMobileViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(max-width: 767px)").matches;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ updater }) => {
  const { lang, t } = useI18n();
  const settings = usePortusStore((s) => s.settings);
  const saveSettings = usePortusStore((s) => s.saveSettings);
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const setUiTheme = usePortusStore((s) => s.setUiTheme);
  const setCursorStyle = usePortusStore((s) => s.setCursorStyle);
  const setFontSize = usePortusStore((s) => s.setFontSize);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const openMobileSettings = usePortusStore((s) => s.openMobileSettings);
  const mobileSettingsFocus = usePortusStore((s) => s.mobileSettingsFocus);
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const lockVault = usePortusStore((s) => s.lockVault);
  const setLockTimeout = usePortusStore((s) => s.setLockTimeout);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const devices = usePortusStore((s) => s.devices);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const refreshSyncState = usePortusStore((s) => s.refreshSyncState);
  const platform = usePortusStore((s) => s.platform);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();
  const [isMobile, setIsMobile] = useState<boolean>(readIsMobileViewport);
  const uiThemeMode = normalizeUiThemeMode(settings.uiTheme);
  const cursorStyle = normalizeCursorStyle(settings.cursorStyle);
  const activeTerminalTheme = getTerminalTheme(settings.theme);

  const [serverUrl, setServerUrl] = useState(
    syncStatus.serverUrl ||
      vaultStatus.savedServerUrl ||
      settings.customServerUrl ||
      ""
  );
  const [email, setEmail] = useState(syncStatus.email || "");
  const [masterPassword, setMasterPassword] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [customFontMode, setCustomFontMode] = useState(
    () => matchFontPreset(settings.fontFamily) === "custom"
  );

  // Change Master Password state
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmNewPw, setConfirmNewPw] = useState("");
  const [showPwFields, setShowPwFields] = useState(false);
  const [changingPw, setChangingPw] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  // Device Revoke/Delete confirmation state
  const [pendingDeviceAction, setPendingDeviceAction] = useState<{
    action: "revoke" | "delete";
    id: string;
    name: string;
  } | null>(null);
  const [deviceActionBusy, setDeviceActionBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);

  useEffect(() => {
    void refreshSyncState();
  }, [refreshSyncState]);

  useEffect(() => {
    const saved =
      syncStatus.serverUrl ||
      vaultStatus.savedServerUrl ||
      settings.customServerUrl ||
      "";
    if (saved && !serverUrl) {
      setServerUrl(saved);
    }
  }, [
    syncStatus.serverUrl,
    vaultStatus.savedServerUrl,
    settings.customServerUrl,
    serverUrl,
  ]);

  const newPwStrength = (() => {
    if (!newPw) return { label: "", pct: 0, color: "bg-slate-400" };
    let score = 0;
    if (newPw.length >= 8) score += 1;
    if (newPw.length >= 12) score += 1;
    if (/[A-Z]/.test(newPw) && /[a-z]/.test(newPw)) score += 1;
    if (/\d/.test(newPw) || /[^A-Za-z0-9]/.test(newPw)) score += 1;
    if (score <= 1)
      return { label: t("auth.strengthWeak"), pct: 25, color: "bg-rose-500" };
    if (score === 2)
      return { label: t("auth.strengthFair"), pct: 50, color: "bg-amber-500" };
    if (score === 3)
      return { label: t("auth.strengthStrong"), pct: 75, color: "bg-blue-500" };
    return {
      label: t("auth.strengthExcellent"),
      pct: 100,
      color: "bg-emerald-500",
    };
  })();

  const handleAppearanceSave = async (patch: Partial<typeof settings>) => {
    try {
      await saveSettings({ ...settings, ...patch });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.saveFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSelectLanguage = async (nextLang: "en" | "zh") => {
    if (nextLang === lang) return;
    await setLanguage(nextLang);
    pushToast({
      kind: "success",
      title:
        nextLang === "zh" ? "界面语言已切换为简体中文" : "Language updated to English",
    });
  };

  const handleLockTimeoutChange = async (rawValue: string) => {
    const minutes = rawValue === "never" ? null : Number(rawValue);
    try {
      await setLockTimeout(minutes);
      pushToast({
        kind: "success",
        title: t("settings.autoLockUpdated"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.autoLockFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTestConnection = async () => {
    setConnStatus(null);
    if (!serverUrl.trim()) {
      setConnStatus({
        ok: false,
        text: t("auth.errEnterServerUrl"),
      });
      return;
    }
    setTestingConn(true);
    try {
      const res = await syncCheckHealth(serverUrl.trim());
      setServerUrl(res.serverUrl);
      await appSaveServerUrl(res.serverUrl).catch(() => {});
      setConnStatus({
        ok: true,
        text: t("settings.connectedTo", {
          url: res.serverUrl,
          status: res.status,
          db: res.db,
        }),
      });
    } catch (err) {
      setConnStatus({
        ok: false,
        text: sanitizeUserError(err),
      });
    } finally {
      setTestingConn(false);
    }
  };

  const handleSyncAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((isTauri && !serverUrl.trim()) || !email.trim() || !masterPassword) {
      return;
    }
    setSyncBusy(true);
    try {
      const trimmedServer = serverUrl.trim();
      if (isTauri && trimmedServer) {
        await appSaveServerUrl(trimmedServer).catch(() => {});
      }
      await syncLogin(
        isTauri ? trimmedServer : "",
        email.trim(),
        masterPassword
      );
      if (isTauri) {
        await saveSettings({
          ...settings,
          customServerUrl: trimmedServer,
        });
      }
      await refreshSyncState();
      setMasterPassword("");
      pushToast({
        kind: "success",
        title: t("settings.syncSignedIn"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.syncAuthFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    if (!currentPw || !newPw) {
      setPwError(t("settings.pwRequired"));
      return;
    }
    if (newPw.length < 8) {
      setPwError(t("auth.errPwMinLen"));
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwError(t("auth.errPwMismatch"));
      return;
    }
    setChangingPw(true);
    try {
      await authChangePassword(currentPw, newPw);
      await refreshSyncState();
      setCurrentPw("");
      setNewPw("");
      setConfirmNewPw("");
      pushToast({
        kind: "success",
        title: t("settings.pwUpdatedTitle"),
        message: t("settings.pwUpdatedMsg"),
      });
    } catch (err) {
      setPwError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangingPw(false);
    }
  };

  const handleLogout = async () => {
    await syncLogout();
    await refreshSyncState();
    await usePortusStore.getState().refreshVaultStatus();
    pushToast({ kind: "info", title: t("settings.syncDisconnected") });
  };

  const handleRevokeDevice = async (deviceId: string) => {
    try {
      await syncRevokeDevice(deviceId);
      await refreshSyncState();
      pushToast({
        kind: "info",
        title: t("settings.revokeSuccess"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.revokeFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDeleteDevice = async (deviceId: string) => {
    try {
      await syncDeleteDevice(deviceId);
      await refreshSyncState();
      pushToast({
        kind: "info",
        title: t("settings.deleteSuccess"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.deleteFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const themeChoices: Array<{
    id: UiThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "system", label: t("theme.system"), icon: Monitor },
    { id: "light", label: t("theme.light"), icon: Sun },
    { id: "dark", label: t("theme.dark"), icon: Moon },
  ];

  const cursorChoices: Array<{
    id: TerminalCursorStyle;
    label: string;
    glyph: string;
  }> = [
    { id: "block", label: t("settings.cursorBlock"), glyph: "█" },
    { id: "underline", label: t("settings.cursorUnderline"), glyph: "▁" },
    { id: "bar", label: t("settings.cursorBar"), glyph: "│" },
  ];

  const handleConfirmDeviceAction = async () => {
    if (!pendingDeviceAction) return;
    setDeviceActionBusy(true);
    try {
      if (pendingDeviceAction.action === "revoke") {
        await handleRevokeDevice(pendingDeviceAction.id);
      } else {
        await handleDeleteDevice(pendingDeviceAction.id);
      }
      setPendingDeviceAction(null);
    } finally {
      setDeviceActionBusy(false);
    }
  };

  const showInterfacePersonalization = !isMobile;
  const showTerminalAppearance =
    !isMobile ||
    mobileSettingsFocus === "terminal" ||
    mobileSettingsFocus === "all";
  const showSessionAutoLock = !isMobile || mobileSettingsFocus === "session";
  const showSyncSection = !isMobile || mobileSettingsFocus === "sync";
  const showDataPortability = !isMobile || mobileSettingsFocus === "data";
  const showChangePassword = isMobile
    ? mobileSettingsFocus === "password"
    : syncStatus.loggedIn;
  const showAboutSection = isMobile
    ? mobileSettingsFocus === "about"
    : isTauri;

  const pageTitle = isMobile
    ? mobileSettingsFocus === "session"
      ? t("settings.sessionTitle")
      : mobileSettingsFocus === "sync"
        ? t("more.e2eeSync")
        : mobileSettingsFocus === "data"
          ? t("data.title")
          : mobileSettingsFocus === "password"
            ? t("settings.changePwTitle")
            : mobileSettingsFocus === "about"
              ? t("more.updatesAbout")
              : t("more.terminalAppearance")
    : t("settings.title");

  return (
    <div className="mobile-top-safe mobile-bottom-safe h-full overflow-y-auto px-4 sm:px-6 md:py-6">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Mobile Back Pill */}
        <div className="flex items-center md:hidden">
          <button
            type="button"
            onClick={() => setActiveSection("more")}
            className="liquid-glass-pill flex h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold text-ink"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>{t("nav.more")}</span>
          </button>
        </div>

        <div>
          <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
            {pageTitle}
          </h1>
          <p className="mt-0.5 text-xs text-ink-secondary">
            {isTauri
              ? t("settings.subtitleNative")
              : t("settings.subtitleWeb")}
          </p>
        </div>

        {/* Interface Theme Section (Desktop & Web only; mobile uses inline More switch) */}
        {showInterfacePersonalization && (
          <section className="liquid-glass-card rounded-3xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                  <Palette className="h-[18px] w-[18px]" />
                </span>
                <div>
                  <div className="text-sm font-bold text-ink">
                    {t("theme.label")}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    {t("theme.description")}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 rounded-full border border-line bg-surface-muted p-1">
                {themeChoices.map((choice) => {
                  const Icon = choice.icon;
                  const active = uiThemeMode === choice.id;
                  return (
                    <button
                      key={choice.id}
                      type="button"
                      onClick={() => void setUiTheme(choice.id)}
                      className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        active
                          ? "bg-brand text-white shadow-sm"
                          : "text-ink-secondary hover:text-ink"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{choice.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {/* Language Section (Desktop & Web only; mobile uses inline More switch) */}
        {showInterfacePersonalization && (
          <section className="liquid-glass-card rounded-3xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-300">
                  <Globe className="h-[18px] w-[18px]" />
                </span>
                <div>
                  <div className="text-sm font-bold text-ink">
                    {t("settings.languageTitle")}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    {t("settings.languageDesc")}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 rounded-full border border-line bg-surface-muted p-1">
                <button
                  type="button"
                  onClick={() => void handleSelectLanguage("en")}
                  className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                    lang === "en"
                      ? "bg-brand text-white shadow-sm"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  {t("settings.langEn")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSelectLanguage("zh")}
                  className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                    lang === "zh"
                      ? "bg-brand text-white shadow-sm"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  {t("settings.langZh")}
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Terminal Appearance & Cursor Section */}
        {showTerminalAppearance && (
        <section className="liquid-glass-card space-y-4 rounded-3xl p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <Palette className="h-4 w-4 text-brand-text" />
            <span>{t("settings.appearanceTitle")}</span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {TERMINAL_THEME_LIST.map((preset) => {
              const selected =
                settings.theme.toLowerCase() === preset.id ||
                settings.theme.toLowerCase() === preset.name.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => void handleAppearanceSave({ theme: preset.id })}
                  className={`flex flex-col rounded-2xl border p-3 text-left transition ${
                    selected
                      ? "border-brand bg-brand-soft"
                      : "border-line bg-surface-muted/50 hover:border-line-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-bold text-ink">
                      {preset.name}
                    </span>
                    <div className="flex shrink-0 gap-1">
                      <span
                        className="h-3 w-3 rounded-full border border-black/15 dark:border-white/20"
                        style={{ backgroundColor: preset.theme.background }}
                      />
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: preset.theme.green }}
                      />
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: preset.theme.blue }}
                      />
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: preset.theme.red }}
                      />
                    </div>
                  </div>
                  <span className="mt-1 text-[11px] text-ink-secondary">
                    {preset.description}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Cursor Style 3-way selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-muted/50 p-3.5">
            <div>
              <div className="text-xs font-bold text-ink">
                {t("settings.cursorStyle")}
              </div>
              <div className="mt-0.5 text-[11px] text-ink-secondary">
                {t("settings.cursorStyleDesc")}
              </div>
            </div>
            <div className="flex items-center gap-1 rounded-full border border-line bg-surface p-1 shadow-sm">
              {cursorChoices.map((choice) => {
                const active = cursorStyle === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    onClick={() => void setCursorStyle(choice.id)}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? "bg-brand text-white shadow-sm"
                        : "text-ink-secondary hover:text-ink"
                    }`}
                  >
                    <span className="font-mono text-sm leading-none">
                      {choice.glyph}
                    </span>
                    <span>{choice.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("settings.fontFamily")}
              </label>
              <select
                value={
                  customFontMode ? "custom" : matchFontPreset(settings.fontFamily)
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "custom") {
                    setCustomFontMode(true);
                    return;
                  }
                  setCustomFontMode(false);
                  const preset = TERMINAL_FONT_PRESETS.find(
                    (p) => p.id === val
                  );
                  if (preset) {
                    void handleAppearanceSave({ fontFamily: preset.family });
                  }
                }}
                className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
              >
                {TERMINAL_FONT_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label} ({preset.badge})
                  </option>
                ))}
                <option value="custom">{t("settings.customFontOption")}</option>
              </select>

              {(customFontMode ||
                matchFontPreset(settings.fontFamily) === "custom") && (
                <input
                  type="text"
                  value={settings.fontFamily}
                  onChange={(e) =>
                    void handleAppearanceSave({ fontFamily: e.target.value })
                  }
                  placeholder='"JetBrains Mono", monospace'
                  className="mt-2 w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                />
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("settings.fontSize", { size: settings.fontSize })}
              </label>
              <input
                type="range"
                min={MIN_TERMINAL_FONT_SIZE}
                max={MAX_TERMINAL_FONT_SIZE}
                value={settings.fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="mt-2.5 w-full accent-blue-600"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("settings.scrollback")}
              </label>
              <input
                type="number"
                min={500}
                max={100000}
                step={500}
                value={settings.scrollback}
                onChange={(e) =>
                  void handleAppearanceSave({
                    scrollback: Math.max(500, Number(e.target.value) || 5000),
                  })
                }
                className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
              />
            </div>
          </div>

          {/* Live Font & Blinking Cursor Preview */}
          <div
            className="rounded-xl border border-line px-4 py-3 transition-colors"
            style={{
              backgroundColor: activeTerminalTheme.theme.background ?? "#0f172a",
              color: activeTerminalTheme.theme.foreground ?? "#f1f5f9",
            }}
          >
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider opacity-60">
              {t("settings.fontPreview")}
            </div>
            <div
              className="flex items-center truncate"
              style={{
                fontFamily: buildTerminalFontFamily(settings.fontFamily),
                fontSize: `${settings.fontSize}px`,
              }}
            >
              <span>ssh ops@prod-01:~$ 0O1lI []{"{}"} =&gt; ~/portus&nbsp;</span>
              <span
                aria-hidden="true"
                className={`portus-cursor-preview inline-block align-middle ${
                  cursorStyle === "block"
                    ? "h-[1.15em] w-[0.6em]"
                    : cursorStyle === "underline"
                      ? "mt-[0.85em] h-[2px] w-[0.65em]"
                      : "h-[1.15em] w-[2px]"
                }`}
                style={{
                  backgroundColor: activeTerminalTheme.theme.cursor ?? "#38bdf8",
                }}
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
            <input
              type="checkbox"
              checked={settings.copyOnSelect}
              onChange={(e) =>
                void handleAppearanceSave({ copyOnSelect: e.target.checked })
              }
              className="accent-blue-600"
            />
            <span>{t("settings.copyOnSelect")}</span>
          </label>
        </section>
        )}

        {/* Session & Auto-Lock */}
        {showSessionAutoLock && (
        <section className="liquid-glass-card space-y-4 rounded-3xl p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <Clock className="h-[18px] w-[18px]" />
              </span>
              <div>
                <div className="text-sm font-bold text-ink">
                  {t("settings.sessionTitle")}
                </div>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  {isTauri
                    ? t("settings.sessionDescNative")
                    : t("settings.sessionDescWeb")}
                </p>
                {!isTauri && vaultStatus.sessionExpiresAt && (
                  <p className="mt-1 font-mono text-[11px] text-brand-text">
                    {t("settings.cookieValidUntil", {
                      date: new Date(
                        vaultStatus.sessionExpiresAt
                      ).toLocaleString(),
                    })}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={
                  vaultStatus.lockTimeoutMinutes === null ||
                  vaultStatus.lockTimeoutMinutes === undefined
                    ? "never"
                    : String(vaultStatus.lockTimeoutMinutes)
                }
                onChange={(e) => void handleLockTimeoutChange(e.target.value)}
                className="rounded-full border border-line bg-surface-muted px-3.5 py-1.5 text-xs font-medium text-ink outline-none focus:border-brand"
              >
                <option value="never">
                  {isTauri
                    ? t("settings.lockNeverNative")
                    : t("settings.lockNeverWeb")}
                </option>
                <option value="0">
                  {isTauri
                    ? t("settings.lockExitNative")
                    : t("settings.lockReloadWeb")}
                </option>
                <option value="5">{t("settings.lock5m")}</option>
                <option value="15">{t("settings.lock15m")}</option>
                <option value="30">{t("settings.lock30m")}</option>
                <option value="60">{t("settings.lock1h")}</option>
                <option value="240">{t("settings.lock4h")}</option>
                <option value="1440">{t("settings.lock24h")}</option>
              </select>

              <button
                type="button"
                onClick={() => void lockVault()}
                className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 py-1.5 text-xs font-semibold text-ink transition hover:bg-surface-hover"
              >
                <Lock className="h-3.5 w-3.5 text-brand-text" />
                <span>{t("settings.lockNow")}</span>
              </button>
            </div>
          </div>

          {syncStatus.loggedIn && (
            <div className="border-t border-line pt-4">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                {t("settings.authorizedDevices", { count: devices.length })}
              </div>
              <div className="space-y-2">
                {devices.map((dev) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-muted/50 px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {dev.platform === "android" || dev.platform === "ios" ? (
                        <Smartphone className="h-4 w-4 shrink-0 text-brand-text" />
                      ) : (
                        <Laptop className="h-4 w-4 shrink-0 text-brand-text" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-semibold text-ink">
                            {dev.name}
                          </span>
                          {dev.isCurrent && (
                            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-semibold text-brand-text">
                              {t("settings.thisDevice")}
                            </span>
                          )}
                          {dev.revoked && (
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                              {t("settings.revoked")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
                          {dev.platform} {dev.osVersion} • v{dev.appVersion} •{" "}
                          {t("settings.lastSeen", {
                            date: new Date(dev.lastSeenAt).toLocaleString(),
                          })}
                        </div>
                      </div>
                    </div>

                    {!dev.revoked && !dev.isCurrent && (
                      <button
                        type="button"
                        onClick={() =>
                          setPendingDeviceAction({
                            action: "revoke",
                            id: dev.id,
                            name: dev.name,
                          })
                        }
                        className="flex shrink-0 items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t("settings.revoke")}</span>
                      </button>
                    )}
                    {dev.revoked && (
                      <button
                        type="button"
                        onClick={() =>
                          setPendingDeviceAction({
                            action: "delete",
                            id: dev.id,
                            name: dev.name,
                          })
                        }
                        className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-surface px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t("common.delete")}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
        )}

        {/* Change Master Password (Sync Account) */}
        {showChangePassword && (
          <section className="liquid-glass-card space-y-4 rounded-3xl p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-ink">
                <KeyRound className="h-4 w-4 text-brand-text" />
                <span>{t("settings.changePwTitle")}</span>
              </div>
              {syncStatus.loggedIn && (
                <button
                  type="button"
                  onClick={() => setShowPwFields((v) => !v)}
                  className="flex items-center gap-1 rounded-full border border-line bg-surface-muted px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink"
                >
                  {showPwFields ? (
                    <>
                      <EyeOff className="h-3 w-3" />
                      <span>{t("common.hide")}</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" />
                      <span>{t("common.show")}</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {!syncStatus.loggedIn ? (
              <div className="space-y-3 rounded-2xl border border-line bg-surface-muted/60 p-4 text-xs text-ink-secondary">
                <p>{t("settings.changePwSignInRequired")}</p>
                <button
                  type="button"
                  onClick={() => openMobileSettings("sync")}
                  className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  <span>{t("more.e2eeSync")}</span>
                </button>
              </div>
            ) : (
              <>
                {syncStatus.mustChangePassword && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    <div>
                      <div className="font-semibold">
                        {t("settings.tempPwActive")}
                      </div>
                      <p className="mt-0.5 text-[11px] opacity-90">
                        {t("settings.tempPwDesc")}
                      </p>
                    </div>
                  </div>
                )}

                <form onSubmit={handleChangePassword} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-ink-secondary">
                        {t("settings.currentPw")}
                      </label>
                      <input
                        type={showPwFields ? "text" : "password"}
                        value={currentPw}
                        onChange={(e) => setCurrentPw(e.target.value)}
                        placeholder={t("settings.currentPwPlaceholder")}
                        className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-ink-secondary">
                        {t("settings.newPw")}
                      </label>
                      <input
                        type={showPwFields ? "text" : "password"}
                        value={newPw}
                        onChange={(e) => setNewPw(e.target.value)}
                        placeholder={t("settings.newPwPlaceholder")}
                        className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-ink-secondary">
                        {t("settings.confirmNewPw")}
                      </label>
                      <input
                        type={showPwFields ? "text" : "password"}
                        value={confirmNewPw}
                        onChange={(e) => setConfirmNewPw(e.target.value)}
                        placeholder={t("settings.confirmNewPwPlaceholder")}
                        className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                      />
                    </div>
                  </div>

                  {newPw && (
                    <div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                        <div
                          className={`h-full transition-all ${newPwStrength.color}`}
                          style={{ width: `${newPwStrength.pct}%` }}
                        />
                      </div>
                      <div className="mt-1 flex justify-between text-[11px] text-ink-muted">
                        <span>{t("settings.reencryptHint")}</span>
                        <span>{newPwStrength.label}</span>
                      </div>
                    </div>
                  )}

                  {pwError && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                      {pwError}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={changingPw}
                      className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:opacity-50"
                    >
                      {changingPw && (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>
                        {changingPw
                          ? t("settings.reencryptingBtn")
                          : t("settings.updatePwBtn")}
                      </span>
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        )}

        {/* E2EE Self-Hosted Sync Server */}
        {showSyncSection && (
        <section className="liquid-glass-card space-y-4 rounded-3xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-ink">
              <Cloud
                className={`h-4 w-4 ${
                  syncStatus.offline ||
                  syncStatus.offlineReason ||
                  syncStatus.lastError
                    ? "text-red-500"
                    : "text-emerald-500"
                }`}
              />
              <span>{t("settings.syncTitle")}</span>
            </div>
            {(syncStatus.loggedIn || syncStatus.configured) && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={syncStatus.syncing}
                  onClick={() => void triggerSyncNow()}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${getSyncButtonClasses(
                    getSyncButtonState(syncStatus),
                    "solid"
                  )}`}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      syncStatus.syncing ? "animate-spin" : ""
                    }`}
                  />
                  <span>
                    {syncStatus.syncing
                      ? t("nav.syncing")
                      : syncStatus.offline
                        ? t("offline.retrySyncBtn")
                        : t("settings.syncNow")}
                  </span>
                </button>
                {syncStatus.loggedIn && (
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="flex items-center gap-1 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>{t("settings.signOut")}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {(syncStatus.loggedIn || syncStatus.configured) && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface-muted/60 p-3.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <span className="text-ink-muted">{t("settings.account")}</span>
                  <div className="mt-0.5 flex items-center gap-2 font-semibold text-ink">
                    <span className="truncate">
                      {syncStatus.email || t("nav.localOnly")}
                    </span>
                    {syncStatus.role && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          syncStatus.role === "admin"
                            ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                            : "bg-surface text-ink-secondary"
                        }`}
                      >
                        {syncStatus.role}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <span className="text-ink-muted">{t("settings.server")}</span>
                  <div className="mt-0.5 truncate font-mono text-ink-secondary">
                    {syncStatus.serverUrl || "—"}
                  </div>
                </div>
                <div>
                  <span className="text-ink-muted">{t("settings.cursorWs")}</span>
                  <div className="mt-0.5 font-mono text-ink-secondary">
                    #{syncStatus.serverCursor} •{" "}
                    <span
                      className={
                        syncStatus.offline ||
                        syncStatus.offlineReason ||
                        syncStatus.lastError
                          ? "text-red-600 dark:text-red-400"
                          : syncStatus.wsConnected
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-amber-600 dark:text-amber-400"
                      }
                    >
                      {syncStatus.offline
                        ? t("offline.badge")
                        : syncStatus.wsConnected
                          ? t("settings.wsConnected")
                          : t("settings.polling")}
                    </span>
                  </div>
                </div>
                <div>
                  <span className="text-ink-muted">{t("settings.lastSyncedLabel")}</span>
                  <div className="mt-0.5 font-mono text-ink-secondary">
                    {syncStatus.lastSyncedAt
                      ? new Date(syncStatus.lastSyncedAt).toLocaleString()
                      : t("offline.neverSynced")}
                    {(syncStatus.pendingChanges ?? 0) > 0 && (
                      <span
                        className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          syncStatus.offline ||
                          syncStatus.offlineReason ||
                          syncStatus.lastError
                            ? "bg-red-500/15 text-red-600 dark:text-red-300"
                            : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {t("offline.pendingChanges", {
                          count: syncStatus.pendingChanges ?? 0,
                        })}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {!syncStatus.loggedIn && (
            <form onSubmit={handleSyncAuth} className="space-y-3">
              {isTauri && (
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={serverUrl}
                      onChange={(e) => {
                        setServerUrl(e.target.value);
                        setConnStatus(null);
                      }}
                      placeholder={t("auth.serverUrlPlaceholder")}
                      className="flex-1 rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                    />
                    <button
                      type="button"
                      disabled={testingConn || syncBusy}
                      onClick={() => void handleTestConnection()}
                      className="shrink-0 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover disabled:opacity-50"
                    >
                      {testingConn
                        ? t("auth.testing")
                        : t("auth.testConnection")}
                    </button>
                  </div>
                  {connStatus && (
                    <div
                      className={`break-words rounded-xl border px-3 py-1.5 text-[11px] ${
                        connStatus.ok
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300"
                      }`}
                    >
                      {connStatus.text}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("auth.emailPlaceholder")}
                  className="rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
                <input
                  type="password"
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={t("auth.masterPwDerivePlaceholder")}
                  className="rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                  <ShieldAlert className="h-3.5 w-3.5 text-emerald-500" />
                  <span>
                    {isTauri
                      ? t("settings.syncHintNative")
                      : t("settings.syncHintWeb")}
                  </span>
                </span>
                <button
                  type="submit"
                  disabled={syncBusy}
                  className="rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {syncBusy
                    ? t("settings.connecting")
                    : t("settings.signInAndSync")}
                </button>
              </div>
            </form>
          )}
        </section>
        )}

        {/* Cross-platform Data Import & Export */}
        {showDataPortability && <DataPortabilitySection />}

        {/* Custom Updater & About */}
        {showAboutSection && (
          <section className="liquid-glass-card space-y-4 rounded-3xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 text-sm font-bold text-ink">
                <PortusLogo className="h-7 w-7 shrink-0" />
                <span>
                  {isTauri ? t("settings.updaterTitle") : t("more.updatesAbout")}
                </span>
              </div>
              <div className="rounded-full border border-line bg-surface-muted px-3 py-1 font-mono text-[11px] font-medium text-ink-secondary">
                v{platform?.appVersion ?? "0.3.7"} •{" "}
                {platform?.os ?? (isTauri ? "desktop" : "web")} (
                {platform?.arch ?? (isTauri ? "x86_64" : "browser")})
              </div>
            </div>

            {isTauri ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={settings.autoCheckUpdates}
                      onChange={(e) =>
                        void handleAppearanceSave({
                          autoCheckUpdates: e.target.checked,
                        })
                      }
                      className="accent-blue-600"
                    />
                    <span>{t("settings.autoCheckUpdates")}</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                  <span className="text-xs text-ink-secondary">
                    {updater.statusMessage || t("settings.updaterVerifyNote")}
                  </span>
                  <button
                    type="button"
                    disabled={updater.checking}
                    onClick={() =>
                      void updater.checkForUpdates({ silent: false })
                    }
                    className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 py-2 text-xs font-semibold text-ink shadow-sm hover:bg-surface-hover disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${
                        updater.checking ? "animate-spin" : ""
                      }`}
                    />
                    <span>
                      {updater.checking
                        ? t("settings.checkingUpdates")
                        : t("settings.checkUpdates")}
                    </span>
                  </button>
                </div>
              </>
            ) : (
              <p className="text-xs text-ink-secondary">
                {t("settings.subtitleWeb")}
              </p>
            )}
          </section>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeviceAction)}
        title={
          pendingDeviceAction?.action === "revoke"
            ? t("confirm.revokeDeviceTitle")
            : t("confirm.deleteDeviceTitle")
        }
        message={
          pendingDeviceAction?.action === "revoke"
            ? t("confirm.revokeDeviceMessage", {
                name: pendingDeviceAction?.name ?? "",
              })
            : t("confirm.deleteDeviceMessage", {
                name: pendingDeviceAction?.name ?? "",
              })
        }
        confirmLabel={
          pendingDeviceAction?.action === "revoke"
            ? t("settings.revoke")
            : t("common.delete")
        }
        cancelLabel={t("common.cancel")}
        tone={pendingDeviceAction?.action === "revoke" ? "warning" : "danger"}
        loading={deviceActionBusy}
        onConfirm={handleConfirmDeviceAction}
        onCancel={() => {
          if (!deviceActionBusy) setPendingDeviceAction(null);
        }}
      />
    </div>
  );
};
