import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  Clock,
  Cloud,
  Eye,
  EyeOff,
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
  const settings = usePortusStore((s) => s.settings);
  const saveSettings = usePortusStore((s) => s.saveSettings);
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
    if (score <= 1) return { label: "Weak", pct: 25, color: "bg-rose-500" };
    if (score === 2) return { label: "Fair", pct: 50, color: "bg-amber-500" };
    if (score === 3) return { label: "Strong", pct: 75, color: "bg-sky-500" };
    return { label: "Excellent", pct: 100, color: "bg-emerald-500" };
  })();

  const handleAppearanceSave = async (patch: Partial<typeof settings>) => {
    try {
      await saveSettings({ ...settings, ...patch });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Failed to save settings",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleLockTimeoutChange = async (rawValue: string) => {
    const minutes = rawValue === "never" ? null : Number(rawValue);
    try {
      await setLockTimeout(minutes);
      pushToast({
        kind: "success",
        title: "Auto-lock preference updated",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Failed to update auto-lock",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleTestConnection = async () => {
    setConnStatus(null);
    if (!serverUrl.trim()) {
      setConnStatus({
        ok: false,
        text: "Please enter a Sync Server URL (e.g. https://sync.example.com or http://192.168.1.10:8080).",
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
        text: `Connected to ${res.serverUrl} (status: ${res.status}, db: ${res.db})`,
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
        title: "Signed in to E2EE Sync Server",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Sync authentication failed",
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
      setPwError("Current and new Master Passwords are required.");
      return;
    }
    if (newPw.length < 8) {
      setPwError("New Master Password must be at least 8 characters.");
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwError("New passwords do not match.");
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
        title: "Master password updated",
        message:
          "Your E2EE vault was re-encrypted with the new key and saved to the server.",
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
    pushToast({ kind: "info", title: "Disconnected from Sync Server" });
  };

  const handleRevokeDevice = async (deviceId: string) => {
    try {
      await syncRevokeDevice(deviceId);
      await refreshSyncState();
      pushToast({
        kind: "info",
        title: "Device access revoked",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Revoke failed",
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
        title: "Revoked device deleted",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Delete failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div>
          <h1 className="text-base font-semibold text-slate-100">Settings</h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {isTauri
              ? "Terminal appearance, session auto-lock, E2EE self-hosted sync, authorized devices, and self-hosted updater."
              : "Terminal appearance, session lock timeout, E2EE vault security, and authorized device management."}
          </p>
        </div>

        {/* Appearance Section */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Palette className="h-4 w-4 text-sky-400" />
            Terminal Appearance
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
                Font Family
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
                <option value="custom">Custom Font Family...</option>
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
                Font Size ({settings.fontSize}px)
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
                Scrollback Lines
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
              Font Preview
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
            Copy selected terminal text to clipboard automatically (Copy on
            Select)
          </label>
        </section>

        {/* Session & Auto-Lock */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <Clock className="mt-0.5 h-5 w-5 text-sky-400" />
              <div>
                <div className="text-sm font-semibold text-slate-100">
                  Session &amp; Auto-Lock
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  {isTauri
                    ? "Control when the local vault locks after inactivity or app exit."
                    : "Control page-refresh and inactivity lock timeout. Browser cookie login remains valid up to 7 days max before requiring full sign-in."}
                </p>
                {!isTauri && vaultStatus.sessionExpiresAt && (
                  <p className="mt-1 font-mono text-[11px] text-sky-300/90">
                    Cookie login valid until{" "}
                    {new Date(vaultStatus.sessionExpiresAt).toLocaleString()} (7-day
                    max cap)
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
                    ? "Never lock (stay unlocked across restarts)"
                    : "Never timeout (up to 7-day cookie max)"}
                </option>
                <option value="0">
                  {isTauri ? "Lock on app exit" : "Lock on page reload"}
                </option>
                <option value="5">5 minutes</option>
                <option value="15">15 minutes</option>
                <option value="30">30 minutes</option>
                <option value="60">1 hour</option>
                <option value="240">4 hours</option>
                <option value="1440">24 hours</option>
              </select>

              <button
                type="button"
                onClick={() => void lockVault()}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5 text-sky-400" />
                Lock Now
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
                Change Master Password
              </div>
              <button
                type="button"
                onClick={() => setShowPwFields((v) => !v)}
                className="flex items-center gap-1 rounded-md border border-slate-700 bg-[#0b0e14] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                {showPwFields ? (
                  <>
                    <EyeOff className="h-3 w-3" />
                    Hide
                  </>
                ) : (
                  <>
                    <Eye className="h-3 w-3" />
                    Show
                  </>
                )}
              </button>
            </div>

            {syncStatus.mustChangePassword && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <div className="font-semibold">
                    Temporary Master Password Active
                  </div>
                  <p className="mt-0.5 text-[11px] text-amber-300/90">
                    Your account is using an administrator-provisioned temporary
                    password. Please set a new personal Master Password now —
                    all vault records will be re-encrypted locally before upload.
                  </p>
                </div>
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Current Master Password
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={currentPw}
                    onChange={(e) => setCurrentPw(e.target.value)}
                    placeholder="Current password"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    New Master Password
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    Confirm New Password
                  </label>
                  <input
                    type={showPwFields ? "text" : "password"}
                    value={confirmNewPw}
                    onChange={(e) => setConfirmNewPw(e.target.value)}
                    placeholder="Re-enter new password"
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
                    <span>
                      Re-encrypts all vault hosts, keys, snippets &amp; tunnels
                      with a fresh Argon2id salt
                    </span>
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
                    ? "Re-encrypting Vault..."
                    : "Update Master Password"}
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
              E2EE Self-Hosted Sync Server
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
                  Sync Now
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </div>
            )}
          </div>

          {syncStatus.loggedIn ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-[#0b0e14] p-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">Account</span>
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
                  <span className="text-slate-500">Server</span>
                  <div className="mt-0.5 truncate font-mono text-slate-300">
                    {syncStatus.serverUrl}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Cursor / Live WS</span>
                  <div className="mt-0.5 font-mono text-slate-300">
                    #{syncStatus.serverCursor} •{" "}
                    <span
                      className={
                        syncStatus.wsConnected
                          ? "text-emerald-400"
                          : "text-amber-400"
                      }
                    >
                      {syncStatus.wsConnected ? "WS Connected" : "Polling"}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Authorized Devices ({devices.length})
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
                                This Device
                              </span>
                            )}
                            {dev.revoked && (
                              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                                Revoked
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                            {dev.platform} {dev.osVersion} • v{dev.appVersion} •
                            Last seen{" "}
                            {new Date(dev.lastSeenAt).toLocaleString()}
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
                          Revoke
                        </button>
                      )}
                      {dev.revoked && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDevice(dev.id)}
                          className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
                        >
                          <Trash2 className="h-3 w-3" />
                          Delete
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
                      placeholder="https://sync.example.com or http://192.168.1.10:8080"
                      className="flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                    />
                    <button
                      type="button"
                      disabled={testingConn || syncBusy}
                      onClick={() => void handleTestConnection()}
                      className="shrink-0 rounded-lg border border-slate-700 bg-[#161c2c] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1e263b] disabled:opacity-50"
                    >
                      {testingConn ? "Testing..." : "Test Connection"}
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
                  placeholder="operator@example.com"
                  className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder="Master password for E2EE derivation"
                  className="rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <ShieldAlert className="h-3.5 w-3.5 text-emerald-400" />
                  {isTauri
                    ? "Enter base server URL (saved permanently). Accounts are created by your administrator."
                    : "Accounts are created by your administrator. Device name is detected automatically."}
                </span>
                <button
                  type="submit"
                  disabled={syncBusy}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  {syncBusy ? "Connecting..." : "Sign In & Sync"}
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
                <ArrowUpCircle className="h-4 w-4 text-sky-400" />
                Updates &amp; About Portus
              </div>
              <div className="rounded-md border border-slate-800 bg-[#0b0e14] px-2.5 py-1 font-mono text-[11px] text-slate-300">
                v{platform?.appVersion ?? "0.2.4"} • {platform?.os ?? "desktop"}{" "}
                ({platform?.arch ?? "x86_64"})
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  Custom Self-Hosted Updater Server URL (optional)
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
                  Auto-check updates on desktop startup
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
              <span className="text-xs text-slate-400">
                {updater.statusMessage ||
                  "Signed updates verified with Ed25519 minisign public key."}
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
                {updater.checking ? "Checking..." : "Check for Updates"}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
