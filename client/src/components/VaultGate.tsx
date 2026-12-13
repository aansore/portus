import React, { useState } from "react";
import {
  CloudDownload,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { isTauriRuntime, syncCheckHealth, syncLogin } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";

export const VaultGate: React.FC = () => {
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const setupVault = usePortusStore((s) => s.setupVault);
  const unlockVault = usePortusStore((s) => s.unlockVault);
  const unlockVaultBiometric = usePortusStore((s) => s.unlockVaultBiometric);
  const refreshVaultStatus = usePortusStore((s) => s.refreshVaultStatus);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();
  const [mode, setMode] = useState<"local" | "sync">(isTauri ? "local" : "sync");
  const [masterPassword, setMasterPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [serverUrl, setServerUrl] = useState("");
  const [email, setEmail] = useState("");
  const [deviceName, setDeviceName] = useState(() =>
    typeof navigator !== "undefined" && navigator.platform
      ? `Portus (${navigator.platform})`
      : "Portus Workstation"
  );

  const [busy, setBusy] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connStatus, setConnStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isSetup = !vaultStatus.initialized;

  const passwordStrength = (() => {
    if (!masterPassword) return { label: "", pct: 0, color: "bg-slate-700" };
    let score = 0;
    if (masterPassword.length >= 8) score += 1;
    if (masterPassword.length >= 12) score += 1;
    if (/[A-Z]/.test(masterPassword) && /[a-z]/.test(masterPassword)) score += 1;
    if (/\d/.test(masterPassword) || /[^A-Za-z0-9]/.test(masterPassword))
      score += 1;
    if (score <= 1) return { label: "Weak", pct: 25, color: "bg-rose-500" };
    if (score === 2) return { label: "Fair", pct: 50, color: "bg-amber-500" };
    if (score === 3) return { label: "Strong", pct: 75, color: "bg-sky-500" };
    return { label: "Excellent", pct: 100, color: "bg-emerald-500" };
  })();

  const handleLocalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!masterPassword) {
      setError("Please enter your master password.");
      return;
    }
    if (isSetup) {
      if (masterPassword.length < 8) {
        setError("Master password should be at least 8 characters.");
        return;
      }
      if (masterPassword !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }
    setBusy(true);
    try {
      if (isSetup) {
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

  const handleBiometric = async () => {
    setError(null);
    setBusy(true);
    try {
      await unlockVaultBiometric();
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
      setError(
        "Please enter your Sync Server URL first (e.g. https://sync.example.com or http://192.168.1.10:8080)."
      );
      return;
    }
    setTestingConn(true);
    try {
      const res = await syncCheckHealth(serverUrl.trim());
      setServerUrl(res.serverUrl);
      setConnStatus({
        ok: true,
        text: `Connected (${res.serverUrl} • status: ${res.status}, db: ${res.db})`,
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
      setError(
        isTauri
          ? "Server URL, email, and master password are required."
          : "Email and master password are required."
      );
      return;
    }
    setBusy(true);
    try {
      await syncLogin(
        isTauri ? serverUrl.trim() : "",
        email.trim(),
        masterPassword,
        deviceName.trim() || (isTauri ? "Portus Device" : "Portus Web")
      );
      setMasterPassword("");
      await refreshVaultStatus();
      const latestSync = usePortusStore.getState().syncStatus;
      if (latestSync.mustChangePassword) {
        setActiveSection("settings");
        pushToast({
          kind: "warning",
          title: "Password change recommended",
          message:
            "You signed in with a temporary password. Please update your Master Password in Settings.",
        });
      } else {
        pushToast({
          kind: "success",
          title: isTauri
            ? "Vault restored from Sync Server"
            : "Signed in & E2EE vault unlocked",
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
      <div className="w-full max-w-md rounded-2xl border border-slate-800/90 bg-[#111622] p-6 shadow-2xl sm:p-7">
        {/* Header */}
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-slate-100">
            Portus Vault
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            {isTauri
              ? "Zero-knowledge SQLCipher + Argon2id local vault for SSH keys, hosts, and tunnels."
              : "Zero-knowledge end-to-end encrypted SSH & SFTP workspace. Keys are derived locally in your browser."}
          </p>
        </div>

        {/* Mode Switcher (Native Tauri builds only) */}
        {isTauri && (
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
              {isSetup ? "Create Vault" : "Unlock Vault"}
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
              Sync Server
            </button>
          </div>
        )}

        {isTauri && mode === "local" ? (
          <form onSubmit={handleLocalSubmit} className="mt-5 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Master Password
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  autoFocus
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder={
                    isSetup
                      ? "Choose a strong master passphrase"
                      : "Enter your master password"
                  }
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                  aria-label="Toggle password visibility"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {isSetup && masterPassword && (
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

            {isSetup && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Confirm Master Password
                </label>
                <input
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter master password"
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
              {isSetup ? "Initialize Encrypted Vault" : "Unlock Vault"}
            </button>

            {!isSetup &&
              vaultStatus.biometricAvailable &&
              vaultStatus.biometricEnabled && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBiometric()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#161c2c] px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-[#1d2538] disabled:opacity-60"
                >
                  <Fingerprint className="h-4 w-4 text-sky-400" />
                  Unlock with Biometrics
                </button>
              )}
          </form>
        ) : (
          <form onSubmit={handleSyncSubmit} className="mt-5 space-y-3.5">
            {isTauri && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Self-Hosted Sync Server URL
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
                      placeholder="https://sync.example.com or http://192.168.1.10:8080"
                      className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={testingConn || busy}
                    onClick={() => void handleTestConnection()}
                    className="shrink-0 rounded-lg border border-slate-700 bg-[#161c2c] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1e263b] disabled:opacity-50"
                  >
                    {testingConn ? "Testing..." : "Test Connection"}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Enter the base server URL only (do not append /health or
                  /api/v1).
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
                Email
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="email"
                  autoFocus={!isTauri}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@example.com"
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Master Password (never leaves {isTauri ? "device" : "browser"})
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type={showPassword ? "text" : "password"}
                  value={masterPassword}
                  onChange={(e) => setMasterPassword(e.target.value)}
                  placeholder="Used to derive E2EE key locally"
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] py-2.5 pl-9 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                  aria-label="Toggle password visibility"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Device Name
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Workstation Browser"
                className="w-full rounded-lg border border-slate-700/80 bg-[#0b0e14] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
              />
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
              {isTauri
                ? "Sign In & Pull Encrypted Vault"
                : "Sign In & Unlock Vault"}
            </button>

            <p className="pt-1 text-center text-[11px] text-slate-500">
              Accounts are created by your administrator.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};
