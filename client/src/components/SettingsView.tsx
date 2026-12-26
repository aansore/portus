import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Cloud,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Palette,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Trash2,
} from "lucide-react";
import type { UpdaterController } from "../hooks/useUpdater";
import { useI18n } from "../i18n";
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
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  usePortusStore,
} from "../store/usePortusStore";
import {
  matchFontPreset,
  TERMINAL_FONT_PRESETS,
} from "../themes/terminalFonts";
import { TERMINAL_THEME_LIST } from "../themes/terminalThemes";

interface SettingsViewProps {
  updater: UpdaterController;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ updater }) => {
  const { lang, t } = useI18n();
  const settings = usePortusStore((s) => s.settings);
  const saveSettings = usePortusStore((s) => s.saveSettings);
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const setFontSize = usePortusStore((s) => s.setFontSize);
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
    if (!newPw) return { label: "", pct: 0, color: "bg-slate-700" };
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
      return { label: t("auth.strengthStrong"), pct: 75, color: "bg-sky-500" };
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
        text: err instanceof Error ? err.message : String(err),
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

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-base font-semibold text-slate-100">
            {t("settings.title")}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {isTauri
              ? t("settings.subtitleNative")
              : t("settings.subtitleWeb")}
          </p>
        </div>

        {/* Language Section */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Globe className="mt-0.5 h-5 w-5 text-sky-400" />
              <div>
                <div className="text-sm font-semibold text-slate-100">
                  {t("settings.languageTitle")}
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  {t("settings.languageDesc")}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0b0e14] p-1">
              <button
                type="button"
                onClick={() => void handleSelectLanguage("en")}
                className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition ${
                  lang === "en"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                }`}
              >
                {t("settings.langEn")}
              </button>
              <button
                type="button"
                onClick={() => void handleSelectLanguage("zh")}
                className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition ${
                  lang === "zh"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                }`}
              >
                {t("settings.langZh")}
              </button>
            </div>
          </div>
        </section>

        {/* Appearance Section */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Palette className="h-4 w-4 text-sky-400" />
            {t("settings.appearanceTitle")}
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
                  className={`flex flex-col rounded-xl border p-3 text-left transition ${
                    selected
                      ? "border-sky-500 bg-sky-500/10"
                      : "border-slate-800 bg-[#0b0e14] hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-100">
                      {preset.name}
                    </span>
                    <div className="flex gap-1">
                      <span
                        className="h-3 w-3 rounded-full border border-white/15"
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
                  <span className="mt-1 text-[11px] text-slate-400">
                    {preset.description}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-slate-300">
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
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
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
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t("settings.fontSize", { size: settings.fontSize })}
              </label>
              <input
                type="range"
                min={MIN_TERMINAL_FONT_SIZE}
                max={MAX_TERMINAL_FONT_SIZE}
                value={settings.fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="mt-2 w-full accent-sky-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-300">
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
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#0b0e14] px-3.5 py-2.5">
            <div className="mb-1 text-[10px] uppercase tracking-wider text-slate-500">
              {t("settings.fontPreview")}
            </div>
            <div
              className="truncate text-slate-200"
              style={{
                fontFamily: settings.fontFamily,
                fontSize: `${settings.fontSize}px`,
              }}
            >
              ssh ops@prod-01:~$ 0O1lI []{"{}"} =&gt; != ~/portus
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={settings.copyOnSelect}
              onChange={(e) =>
                void handleAppearanceSave({ copyOnSelect: e.target.checked })
              }
              className="accent-sky-500"
            />
            {t("settings.copyOnSelect")}
          </label>
        </section>

        {/* Session & Auto-Lock */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <Clock className="mt-0.5 h-5 w-5 text-sky-400" />
              <div>
                <div className="text-sm font-semibold text-slate-100">
                  {t("settings.sessionTitle")}
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  {isTauri
                    ? t("settings.sessionDescNative")
                    : t("settings.sessionDescWeb")}
                </p>
                {!isTauri && vaultStatus.sessionExpiresAt && (
                  <p className="mt-1 font-mono text-[11px] text-sky-300/90">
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
                className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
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
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5 text-sky-400" />
                {t("settings.lockNow")}
              </button>
            </div>
          </div>
        </section>

        {/* Change Master Password (Sync Account) */}
        {syncStatus.loggedIn && (
          <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <KeyRound className="h-4 w-4 text-sky-400" />
                {t("settings.changePwTitle")}
              </div>
              <button
                type="button"
                onClick={() => setShowPwFields((v) => !v)}
                className="flex items-center gap-1 rounded-md border border-slate-700 bg-[#0b0e14] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                {showPwFields ? (
                  <>
                    <EyeOff className="h-3 w-3" />
                    {t("common.hide")}
                  </>
                ) : (
                  <>
                    <Eye className="h-3 w-3" />
                    {t("common.show")}
                  </>
                )}
              </button>
            </div>

            {syncStatus.mustChangePassword && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <div className="font-semibold">
                    {t("settings.tempPwActive")}
                  </div>
                  <p className="mt-0.5 text-[11px] text-amber-300/90">
                    {t("settings.tempPwDesc")}
                  </p>
                </div>
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("settings.currentPw")}
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    placeholder={t("settings.currentPwPlaceholder")}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("settings.newPw")}
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    placeholder={t("settings.newPwPlaceholder")}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("settings.confirmNewPw")}
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={confirmNewPw}
                    onChange={(e) => setConfirmNewPw(e.target.value)}
                    placeholder={t("settings.confirmNewPwPlaceholder")}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              {newPw && (
                <div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all ${newPwStrength.color}`}
                      style={{ width: `${newPwStrength.pct}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-slate-400">
                    <span>{t("settings.reencryptHint")}</span>
                    <span>{newPwStrength.label}</span>
                  </div>
                </div>
              )}

              {pwError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {pwError}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={changingPw}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                >
                  {changingPw && (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  )}
                  {changingPw
                    ? t("settings.reencryptingBtn")
                    : t("settings.updatePwBtn")}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* E2EE Self-Hosted Sync Server */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cloud className="h-4 w-4 text-emerald-400" />
              {t("settings.syncTitle")}
            </div>
            {syncStatus.loggedIn && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={syncStatus.syncing}
                  onClick={() => void triggerSyncNow()}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      syncStatus.syncing ? "animate-spin" : ""
                    }`}
                  />
                  {t("settings.syncNow")}
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {t("settings.signOut")}
                </button>
              </div>
            )}
          </div>

          {syncStatus.loggedIn ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-[#0b0e14] p-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">{t("settings.account")}</span>
                  <div className="mt-0.5 flex items-center gap-2 font-medium text-slate-200">
                    <span className="truncate">{syncStatus.email}</span>
                    {syncStatus.role && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          syncStatus.role === "admin"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {syncStatus.role}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">{t("settings.server")}</span>
                  <div className="mt-0.5 truncate font-mono text-slate-300">
                    {syncStatus.serverUrl}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">{t("settings.cursorWs")}</span>
                  <div className="mt-0.5 font-mono text-slate-300">
                    #{syncStatus.serverCursor} •{" "}
                    <span
                      className={
                        syncStatus.wsConnected
                          ? "text-emerald-400"
                          : "text-amber-400"
                      }
                    >
                      {syncStatus.wsConnected
                        ? t("settings.wsConnected")
                        : t("settings.polling")}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  {t("settings.authorizedDevices", { count: devices.length })}
                </div>
                <div className="space-y-2">
                  {devices.map((dev) => (
                    <div
                      key={dev.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2.5 text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {dev.platform === "android" || dev.platform === "ios" ? (
                          <Smartphone className="h-4 w-4 shrink-0 text-sky-400" />
                        ) : (
                          <Laptop className="h-4 w-4 shrink-0 text-sky-400" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-slate-100">
                              {dev.name}
                            </span>
                            {dev.isCurrent && (
                              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                                {t("settings.thisDevice")}
                              </span>
                            )}
                            {dev.revoked && (
                              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                                {t("settings.revoked")}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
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
                          onClick={() => void handleRevokeDevice(dev.id)}
                          className="flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3 w-3" />
                          {t("settings.revoke")}
                        </button>
                      )}
                      {dev.revoked && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDevice(dev.id)}
                          className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
                        >
                          <Trash2 className="h-3 w-3" />
                          {t("common.delete")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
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
                      className="flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                    />
                    <button
                      type="button"
                      disabled={testingConn || syncBusy}
                      onClick={() => void handleTestConnection()}
                      className="shrink-0 rounded-lg border border-slate-700 bg-[#161c2c] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1e263b] disabled:opacity-50"
                    >
                      {testingConn
                        ? t("auth.testing")
                        : t("auth.testConnection")}
                    </button>
                  </div>
                  {connStatus && (
                    <div
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] break-words ${
                        connStatus.ok
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-rose-500/30 bg-rose-500/10 text-rose-300"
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
                  className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={t("auth.masterPwDerivePlaceholder")}
                  className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldAlert className="h-3.5 w-3.5 text-emerald-400" />
                  {isTauri
                    ? t("settings.syncHintNative")
                    : t("settings.syncHintWeb")}
                </span>
                <button
                  type="submit"
                  disabled={syncBusy}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {syncBusy
                    ? t("settings.connecting")
                    : t("settings.signInAndSync")}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Custom Updater & About (Native Tauri only) */}
        {isTauri && (
          <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <PortusLogo className="h-5 w-5 shrink-0" />
                {t("settings.updaterTitle")}
              </div>
              <div className="rounded-md border border-slate-800 bg-[#0b0e14] px-2.5 py-1 font-mono text-[11px] text-slate-300">
                v{platform?.appVersion ?? "0.2.6"} • {platform?.os ?? "desktop"}{" "}
                ({platform?.arch ?? "x86_64"})
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("settings.customUpdaterLabel")}
                </label>
                <input
                  type="url"
                  value={settings.customUpdaterUrl}
                  onChange={(e) =>
                    void handleAppearanceSave({
                      customUpdaterUrl: e.target.value,
                    })
                  }
                  placeholder="https://updates.example.com"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex items-end justify-between gap-3">
                <label className="flex items-center gap-2 pb-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={settings.autoCheckUpdates}
                    onChange={(e) =>
                      void handleAppearanceSave({
                        autoCheckUpdates: e.target.checked,
                      })
                    }
                    className="accent-sky-500"
                  />
                  {t("settings.autoCheckUpdates")}
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
              <span className="text-xs text-slate-400">
                {updater.statusMessage || t("settings.updaterVerifyNote")}
              </span>
              <button
                type="button"
                disabled={updater.checking}
                onClick={() => void updater.checkForUpdates({ silent: false })}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#161c2c] px-3.5 py-2 text-xs font-semibold text-slate-100 hover:bg-[#1e263b] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    updater.checking ? "animate-spin" : ""
                  }`}
                />
                {updater.checking
                  ? t("settings.checkingUpdates")
                  : t("settings.checkUpdates")}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
