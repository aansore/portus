import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CloudDownload,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  appSaveServerUrl,
  isTauriRuntime,
  syncCheckHealth,
  syncLogin,
  syncLogout,
} from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";

export const VaultGate: React.FC = () => {
  const { lang, t } = useI18n();
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const settings = usePortusStore((s) => s.settings);
  const setupVault = usePortusStore((s) => s.setupVault);
  const unlockVault = usePortusStore((s) => s.unlockVault);
  const refreshVaultStatus = usePortusStore((s) => s.refreshVaultStatus);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();
  const reloginRequired = Boolean(vaultStatus.reloginRequired);
  const isWebSessionLocked =
    !isTauri && vaultStatus.initialized && !vaultStatus.unlocked && !reloginRequired;

  const [mode, setMode] = useState<"local" | "sync">(
    !isTauri || reloginRequired ? "sync" : "local"
  );
  const [masterPassword, setMasterPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [serverUrl, setServerUrl] = useState(
    () =>
      vaultStatus.savedServerUrl ||
      syncStatus.serverUrl ||
      settings.customServerUrl ||
      ""
  );
  const [email, setEmail] = useState(() => syncStatus.email || "");

  const [busy, setBusy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved =
      vaultStatus.savedServerUrl ||
      syncStatus.serverUrl ||
      settings.customServerUrl ||
      "";
    if (saved && !serverUrl) {
      setServerUrl(saved);
    }
  }, [
    vaultStatus.savedServerUrl,
    syncStatus.serverUrl,
    settings.customServerUrl,
    serverUrl,
  ]);

  useEffect(() => {
    if (reloginRequired) {
      setMode("sync");
    }
  }, [reloginRequired]);

  const isSetup = !vaultStatus.initialized;

  const passwordStrength = (() => {
    if (!masterPassword) return { label: "", pct: 0, color: "bg-slate-700" };
    let score = 0;
    if (masterPassword.length >= 8) score += 1;
    if (masterPassword.length >= 12) score += 1;
    if (/[A-Z]/.test(masterPassword) && /[a-z]/.test(masterPassword)) score += 1;
    if (/\d/.test(masterPassword) || /[^A-Za-z0-9]/.test(masterPassword))
      score += 1;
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

  const handleLocalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!masterPassword) {
      setError(t("auth.errEnterMasterPw"));
      return;
    }
    if (isTauri && isSetup) {
      if (masterPassword.length < 8) {
        setError(t("auth.errPwMinLen"));
        return;
      }
      if (masterPassword !== confirmPassword) {
        setError(t("auth.errPwMismatch"));
        return;
      }
    }
    setBusy(true);
    try {
      if (isTauri && isSetup) {
        await setupVault(masterPassword);
      } else {
        await unlockVault(masterPassword);
      }
      setMasterPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleWebSwitchAccount = async () => {
    setError(null);
    setBusy(true);
    try {
      await syncLogout();
      setMasterPassword("");
      await refreshVaultStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setError(null);
    setConnStatus(null);
    if (!serverUrl.trim()) {
      setError(t("auth.errEnterServerUrl"));
      return;
    }
    setTestingConn(true);
    try {
      const res = await syncCheckHealth(serverUrl.trim());
      setServerUrl(res.serverUrl);
      await appSaveServerUrl(res.serverUrl).catch(() => {});
      setConnStatus({
        ok: true,
        text: t("auth.connectedStatus", {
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

  const handleSyncSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if ((isTauri && !serverUrl.trim()) || !email.trim() || !masterPassword) {
      setError(isTauri ? t("auth.errFieldsNative") : t("auth.errFieldsWeb"));
      return;
    }
    setBusy(true);
    try {
      const trimmedServer = serverUrl.trim();
      if (isTauri && trimmedServer) {
        await appSaveServerUrl(trimmedServer).catch(() => {});
      }
      await syncLogin(isTauri ? trimmedServer : "", email.trim(), masterPassword);
      setMasterPassword("");
      await refreshVaultStatus();
      const latestSync = usePortusStore.getState().syncStatus;
      if (latestSync.mustChangePassword) {
        setActiveSection("settings");
        pushToast({
          kind: "warning",
          title: t("auth.pwChangeRecommended"),
          message: t("auth.pwChangeTempMsg"),
        });
      } else {
        pushToast({
          kind: "success",
          title: isTauri ? t("auth.vaultRestored") : t("auth.webSignedIn"),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-screen w-full items-center justify-center overflow-y-auto bg-[#0b0e14] px-4 py-8">
      {/* Compact Language Switcher */}
      <div className="absolute right-4 top-4 flex items-center gap-1 rounded-lg border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
        <Globe className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-slate-400" />
        <button
          type="button"
          onClick={() => void setLanguage("en")}
          className={`rounded-md px-2 py-1 font-medium transition ${
            lang === "en"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          EN
        </button>
        <button
          type="button"
          onClick={() => void setLanguage("zh")}
          className={`rounded-md px-2 py-1 font-medium transition ${
            lang === "zh"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          中文
        </button>
      </div>

      <div className="w-full max-w-md rounded-2xl border border-slate-800/90 bg-[#111622] p-6 shadow-2xl sm:p-7">
        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-slate-100">
            {t("auth.vaultTitle")}
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            {isTauri ? t("auth.nativeSubtitle") : t("auth.webSubtitle")}
          </p>
        </div>

        {reloginRequired && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <div className="font-semibold">{t("auth.reauthRequired")}</div>
              <p className="mt-0.5 text-[11px] text-amber-200/90">
                {vaultStatus.reloginReason || t("auth.reauthDefault")}
              </p>
            </div>
          </div>
        )}

        {/* Mode Switcher */}
        {isTauri && !reloginRequired && (
          <div className="mt-6 grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-[#0b0e14] p-1">
            <button
              type="button"
              onClick={() => {
                setMode("local");
                setError(null);
                setConnStatus(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
                mode === "local"
                  ? "bg-[#1a2234] text-slate-100 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              {isSetup ? t("auth.createVault") : t("auth.unlockVault")}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("sync");
                setError(null);
                setConnStatus(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
                mode === "sync"
                  ? "bg-[#1a2234] text-slate-100 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <CloudDownload className="h-3.5 w-3.5" />
              {t("auth.syncServer")}
            </button>
          </div>
        )}

        {(isTauri && !reloginRequired && mode === "local") || isWebSessionLocked ? (
          <form onSubmit={handleLocalSubmit} className="mt-5 space-y-4">
            {isWebSessionLocked && (
              <div className="rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2.5 text-xs">
                <div className="font-medium text-slate-200">
                  {t("auth.signedInAs", {
                    name: syncStatus.email || "Web Operator",
                  })}
                </div>
                {vaultStatus.sessionExpiresAt && (
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {t("auth.cookieValidUntil", {
                      date: new Date(
                        vaultStatus.sessionExpiresAt
                      ).toLocaleString(),
                    })}
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t("auth.masterPassword")}
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  autoFocus
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={
                    isTauri && isSetup
                      ? t("auth.chooseStrongPassword")
                      : t("auth.enterMasterPassword")
                  }
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                  aria-label={t("auth.togglePasswordVisibility")}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {isTauri && isSetup && masterPassword && (
                <div className="mt-2">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all ${passwordStrength.color}`}
                      style={{ width: `${passwordStrength.pct}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-slate-400">
                    <span>Argon2id + AES-256-GCM</span>
                    <span>{passwordStrength.label}</span>
                  </div>
                </div>
              )}
            </div>

            {isTauri && isSetup && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  {t("auth.confirmMasterPassword")}
                </label>
                <input
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t("auth.reenterMasterPassword")}
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] px-3 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-sky-500"
                />
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              {isTauri && isSetup
                ? t("auth.initVaultBtn")
                : t("auth.unlockVault")}
            </button>

            {isWebSessionLocked && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleWebSwitchAccount()}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#161c2c] px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-[#1e263b] disabled:opacity-60"
              >
                <LogOut className="h-3.5 w-3.5" />
                {t("auth.switchAccount")}
              </button>
            )}
          </form>
        ) : (
          <form onSubmit={handleSyncSubmit} className="mt-5 space-y-3.5">
            {isTauri && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {t("auth.serverUrlLabel")}
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Server className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                    <input
                      type="url"
                      value={serverUrl}
                      onChange={(e) => {
                        setServerUrl(e.target.value);
                        setConnStatus(null);
                      }}
                      placeholder={t("auth.serverUrlPlaceholder")}
                      className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={testingConn || busy}
                    onClick={() => void handleTestConnection()}
                    className="shrink-0 rounded-lg border border-slate-700 bg-[#161c2c] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1e263b] disabled:opacity-50"
                  >
                    {testingConn
                      ? t("auth.testing")
                      : t("auth.testConnection")}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  {t("auth.serverUrlHint")}
                </p>
                {connStatus && (
                  <div
                    className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] break-words ${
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

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("auth.email")}
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="email"
                  autoFocus={!isTauri}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("auth.emailPlaceholder")}
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("auth.masterPassword")}
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={t("auth.masterPwDerivePlaceholder")}
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                  aria-label={t("auth.togglePasswordVisibility")}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {busy ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <CloudDownload className="h-4 w-4" />
              )}
              {busy ? t("auth.signingIn") : t("auth.signInAndPull")}
            </button>

            <p className="pt-1 text-center text-[11px] text-slate-500">
              {t("auth.adminCreatedHint")}
            </p>
          </form>
        )}
      </div>
    </div>
  );
};
