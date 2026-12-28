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
  Monitor,
  Moon,
  RefreshCw,
  Server,
  Sun,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  appSaveServerUrl,
  isTauriRuntime,
  syncCheckHealth,
  syncLogin,
  syncLogout,
} from "../lib/tauri";
import { normalizeUiThemeMode } from "../lib/theme";
import { usePortusStore } from "../store/usePortusStore";
import type { UiThemeMode } from "../types";
import { PortusLogo } from "./PortusLogo";

export const VaultGate: React.FC = () => {
  const { lang, t } = useI18n();
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const setUiTheme = usePortusStore((s) => s.setUiTheme);
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const settings = usePortusStore((s) => s.settings);
  const setupVault = usePortusStore((s) => s.setupVault);
  const unlockVault = usePortusStore((s) => s.unlockVault);
  const refreshVaultStatus = usePortusStore((s) => s.refreshVaultStatus);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const openMobileSettings = usePortusStore((s) => s.openMobileSettings);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();
  const uiThemeMode = normalizeUiThemeMode(settings.uiTheme);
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
    if (!masterPassword) return { label: "", pct: 0, color: "bg-slate-400" };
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
      return { label: t("auth.strengthStrong"), pct: 75, color: "bg-blue-500" };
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
        const isMobile =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(max-width: 767px)").matches;
        if (isMobile) {
          openMobileSettings("password");
        } else {
          setActiveSection("settings");
        }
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

  const themeOptions: Array<{
    id: UiThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "system", label: t("theme.system"), icon: Monitor },
    { id: "light", label: t("theme.light"), icon: Sun },
    { id: "dark", label: t("theme.dark"), icon: Moon },
  ];

  return (
    <div className="portus-canvas relative flex min-h-screen w-full items-center justify-center overflow-y-auto px-4 py-16">
      {/* Compact Theme & Language Switchers */}
      <div className="absolute right-4 top-[max(1.25rem,calc(var(--portus-safe-top)+0.875rem))] flex items-center gap-2 md:top-4">
        <div className="liquid-glass-pill flex items-center gap-0.5 rounded-full p-0.5">
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const active = uiThemeMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                title={opt.label}
                aria-label={opt.label}
                onClick={() => void setUiTheme(opt.id)}
                className={`rounded-full p-1.5 transition ${
                  active
                    ? "bg-brand text-white shadow-sm"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
        </div>

        <div className="liquid-glass-pill flex items-center gap-0.5 rounded-full p-0.5 text-[11px]">
          <Globe className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-ink-muted" />
          <button
            type="button"
            onClick={() => void setLanguage("en")}
            className={`rounded-full px-2.5 py-1 font-semibold transition ${
              lang === "en"
                ? "bg-brand text-white shadow-sm"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            EN
          </button>
          <button
            type="button"
            onClick={() => void setLanguage("zh")}
            className={`rounded-full px-2.5 py-1 font-semibold transition ${
              lang === "zh"
                ? "bg-brand text-white shadow-sm"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            中文
          </button>
        </div>
      </div>

      <div className="liquid-glass-modal w-full max-w-md rounded-3xl p-6 sm:p-8">
        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <PortusLogo className="h-14 w-14 shadow-md" />
          <h1 className="mt-4 text-xl font-bold tracking-tight text-ink">
            {t("auth.vaultTitle")}
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            {isTauri ? t("auth.nativeSubtitle") : t("auth.webSubtitle")}
          </p>
        </div>

        {reloginRequired && (
          <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              <div className="font-semibold">{t("auth.reauthRequired")}</div>
              <p className="mt-0.5 text-[11px] opacity-90">
                {vaultStatus.reloginReason || t("auth.reauthDefault")}
              </p>
            </div>
          </div>
        )}

        {/* Mode Switcher */}
        {isTauri && (!reloginRequired || !isSetup) && (
          <div className="mt-6 grid grid-cols-2 gap-1 rounded-full border border-line bg-surface-muted p-1">
            <button
              type="button"
              onClick={() => {
                setMode("local");
                setError(null);
                setConnStatus(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-full py-2 text-xs font-semibold transition ${
                mode === "local"
                  ? "bg-surface text-brand-text shadow-sm"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              <span>
                {isSetup ? t("auth.createVault") : t("auth.unlockVault")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("sync");
                setError(null);
                setConnStatus(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-full py-2 text-xs font-semibold transition ${
                mode === "sync"
                  ? "bg-surface text-brand-text shadow-sm"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              <CloudDownload className="h-3.5 w-3.5" />
              <span>{t("auth.syncServer")}</span>
            </button>
          </div>
        )}

        {(isTauri && (!reloginRequired || !isSetup) && mode === "local") || isWebSessionLocked ? (
          <form onSubmit={handleLocalSubmit} className="mt-5 space-y-4">
            {isWebSessionLocked && (
              <div className="rounded-xl border border-line bg-surface-muted px-3.5 py-2.5 text-xs">
                <div className="font-semibold text-ink">
                  {t("auth.signedInAs", {
                    name: syncStatus.email || "Web Operator",
                  })}
                </div>
                {vaultStatus.sessionExpiresAt && (
                  <div className="mt-0.5 text-[11px] text-ink-secondary">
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
              <label className="mb-1.5 block text-xs font-medium text-ink-secondary">
                {t("auth.masterPassword")}
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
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
                  className="w-full rounded-xl border border-line bg-surface-muted py-2.5 pl-9 pr-10 text-sm text-ink placeholder-ink-muted outline-none transition focus:border-brand"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted hover:text-ink"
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
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                    <div
                      className={`h-full transition-all ${passwordStrength.color}`}
                      style={{ width: `${passwordStrength.pct}%` }}
                    />
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-ink-muted">
                    <span>Argon2id + AES-256-GCM</span>
                    <span>{passwordStrength.label}</span>
                  </div>
                </div>
              )}
            </div>

            {isTauri && isSetup && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-ink-secondary">
                  {t("auth.confirmMasterPassword")}
                </label>
                <input
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t("auth.reenterMasterPassword")}
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2.5 text-sm text-ink placeholder-ink-muted outline-none transition focus:border-brand"
                />
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <Lock className="h-4 w-4" />
              )}
              <span>
                {isTauri && isSetup
                  ? t("auth.initVaultBtn")
                  : t("auth.unlockVault")}
              </span>
            </button>

            {isWebSessionLocked && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleWebSwitchAccount()}
                className="flex w-full items-center justify-center gap-2 rounded-full border border-line-strong bg-surface px-4 py-2 text-xs font-semibold text-ink-secondary transition hover:bg-surface-hover disabled:opacity-60"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>{t("auth.switchAccount")}</span>
              </button>
            )}
          </form>
        ) : (
          <form onSubmit={handleSyncSubmit} className="mt-5 space-y-3.5">
            {isTauri && (
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("auth.serverUrlLabel")}
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Server className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                    <input
                      type="url"
                      value={serverUrl}
                      onChange={(e) => {
                        setServerUrl(e.target.value);
                        setConnStatus(null);
                      }}
                      placeholder={t("auth.serverUrlPlaceholder")}
                      className="w-full rounded-xl border border-line bg-surface-muted py-2 pl-9 pr-3 text-sm text-ink placeholder-ink-muted outline-none focus:border-brand"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={testingConn || busy}
                    onClick={() => void handleTestConnection()}
                    className="shrink-0 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover disabled:opacity-50"
                  >
                    {testingConn
                      ? t("auth.testing")
                      : t("auth.testConnection")}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-ink-muted">
                  {t("auth.serverUrlHint")}
                </p>
                {connStatus && (
                  <div
                    className={`mt-2 break-words rounded-xl border px-3 py-1.5 text-[11px] ${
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

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("auth.email")}
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type="email"
                  autoFocus={!isTauri}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("auth.emailPlaceholder")}
                  className="w-full rounded-xl border border-line bg-surface-muted py-2.5 pl-9 pr-3 text-sm text-ink placeholder-ink-muted outline-none focus:border-brand"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("auth.masterPassword")}
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type={showPassword ? "text" : "password"}
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={t("auth.masterPwDerivePlaceholder")}
                  className="w-full rounded-xl border border-line bg-surface-muted py-2.5 pl-9 pr-10 text-sm text-ink placeholder-ink-muted outline-none focus:border-brand"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted hover:text-ink"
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
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-hover disabled:opacity-60"
            >
              {busy ? (
                <RefreshCw className="h-4 w-4 animate-spin" />
              ) : (
                <CloudDownload className="h-4 w-4" />
              )}
              <span>
                {busy ? t("auth.signingIn") : t("auth.signInAndPull")}
              </span>
            </button>

            <p className="pt-1 text-center text-[11px] text-ink-muted">
              {t("auth.adminCreatedHint")}
            </p>
          </form>
        )}
      </div>
    </div>
  );
};
