import React, { useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileJson,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useI18n } from "../i18n";
import { isTauriRuntime, vaultExportSaveFile, vaultImportAtomic } from "../lib/tauri";
import {
  buildEncryptedExportEnvelope,
  buildPlaintextExportPayload,
  buildVaultImportPlan,
  decryptEncryptedImport,
  formatExportFilename,
  inspectRawImportText,
  MAX_IMPORT_FILE_BYTES,
  MIN_EXPORT_PASSPHRASE_LENGTH,
  preflightImportPayload,
  type ImportConflictStrategy,
  type ImportPreflightReport,
  type PortusEncryptedExportEnvelope,
  type PortusPlainExportPayload,
} from "../lib/vaultPortability";
import { usePortusStore } from "../store/usePortusStore";

function triggerBrowserDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DataPortabilitySection: React.FC = () => {
  const { t } = useI18n();
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const keys = usePortusStore((s) => s.keys);
  const snippets = usePortusStore((s) => s.snippets);
  const tunnels = usePortusStore((s) => s.tunnels);
  const settings = usePortusStore((s) => s.settings);
  const platform = usePortusStore((s) => s.platform);
  const refreshAllData = usePortusStore((s) => s.refreshAllData);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [tab, setTab] = useState<"export" | "import">("export");

  // Export state
  const [exportMode, setExportMode] = useState<"encrypted" | "plaintext">("encrypted");
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState("");
  const [includeSnippets, setIncludeSnippets] = useState(true);
  const [includeTunnels, setIncludeTunnels] = useState(true);
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Import state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [lockedEnvelope, setLockedEnvelope] =
    useState<PortusEncryptedExportEnvelope | null>(null);
  const [lockedMeta, setLockedMeta] = useState<{
    schemaVersion: number;
    exportedAt: string;
    appVersion: string;
    includesSecrets: boolean;
  } | null>(null);
  const [decryptPassphrase, setDecryptPassphrase] = useState("");
  const [decryptBusy, setDecryptBusy] = useState(false);
  const [importPayload, setImportPayload] = useState<PortusPlainExportPayload | null>(
    null
  );
  const [importWasEncrypted, setImportWasEncrypted] = useState(false);
  const [preflight, setPreflight] = useState<ImportPreflightReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<ImportConflictStrategy>("merge");
  const [applySettings, setApplySettings] = useState(false);
  const [importBusy, setImportBusy] = useState(false);

  const buildSnapshot = () => ({
    hosts,
    groups,
    keys,
    snippets,
    tunnels,
    settings,
  });

  const generateExportJson = async (): Promise<{
    filename: string;
    json: string;
  }> => {
    const input = {
      vault: buildSnapshot(),
      appVersion: platform?.appVersion ?? "0.3.5",
      includeSnippets,
      includeTunnels,
      includeSettings,
      includeSecrets: exportMode === "encrypted" ? includeSecrets : false,
    };

    if (exportMode === "encrypted") {
      if (exportPassphrase.length < MIN_EXPORT_PASSPHRASE_LENGTH) {
        throw new Error(t("data.passphraseTooShort"));
      }
      if (exportPassphrase !== exportPassphraseConfirm) {
        throw new Error(t("data.passphraseMismatch"));
      }
      const envelope = await buildEncryptedExportEnvelope(input, exportPassphrase);
      return {
        filename: formatExportFilename(true),
        json: JSON.stringify(envelope, null, 2),
      };
    }

    const payload = buildPlaintextExportPayload(input);
    return {
      filename: formatExportFilename(false),
      json: JSON.stringify(payload, null, 2),
    };
  };

  const handleExportDownload = async () => {
    setExportError(null);
    setExportBusy(true);
    try {
      const { filename, json } = await generateExportJson();
      if (isTauriRuntime()) {
        const savedPath = await vaultExportSaveFile(filename, json);
        if (savedPath) {
          pushToast({
            kind: "success",
            title: t("data.exportSuccess"),
            message: t("data.exportSavedAt", { path: savedPath }),
          });
        }
      } else {
        triggerBrowserDownload(filename, json);
        pushToast({
          kind: "success",
          title: t("data.exportSuccess"),
          message: t("data.exportDownloaded", { filename }),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setExportError(msg);
      pushToast({
        kind: "error",
        title: t("data.exportFailed"),
        message: msg,
      });
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportCopy = async () => {
    setExportError(null);
    setExportBusy(true);
    try {
      const { json } = await generateExportJson();
      await navigator.clipboard.writeText(json);
      pushToast({
        kind: "success",
        title: t("data.exportCopied"),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setExportError(msg);
      pushToast({
        kind: "error",
        title: t("data.exportFailed"),
        message: msg,
      });
    } finally {
      setExportBusy(false);
    }
  };

  const resetImportState = () => {
    setLockedEnvelope(null);
    setLockedMeta(null);
    setDecryptPassphrase("");
    setImportPayload(null);
    setImportWasEncrypted(false);
    setPreflight(null);
    setImportError(null);
    setPasteText("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const inspectRawText = (rawText: string, byteSize?: number) => {
    setImportError(null);
    setLockedEnvelope(null);
    setLockedMeta(null);
    setImportPayload(null);
    setPreflight(null);
    setImportWasEncrypted(false);

    try {
      const inspected = inspectRawImportText(rawText, byteSize);
      if (inspected.kind === "encrypted_locked") {
        setLockedEnvelope(inspected.envelope);
        setLockedMeta(inspected.meta);
        return;
      }
      const report = preflightImportPayload(
        inspected.payload,
        buildSnapshot(),
        false
      );
      setImportPayload(inspected.payload);
      setImportWasEncrypted(false);
      setPreflight(report);
      setApplySettings(report.hasSettings);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setImportError(t("data.fileTooLarge"));
      e.target.value = "";
      return;
    }
    try {
      const text = await file.text();
      inspectRawText(text, file.size);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDecrypt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lockedEnvelope) return;
    setImportError(null);
    setDecryptBusy(true);
    try {
      const payload = await decryptEncryptedImport(
        lockedEnvelope,
        decryptPassphrase
      );
      const report = preflightImportPayload(payload, buildSnapshot(), true);
      setLockedEnvelope(null);
      setLockedMeta(null);
      setDecryptPassphrase("");
      setImportPayload(payload);
      setImportWasEncrypted(true);
      setPreflight(report);
      setApplySettings(report.hasSettings);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setImportError(msg);
      pushToast({
        kind: "error",
        title: t("data.decryptFailed"),
        message: msg,
      });
    } finally {
      setDecryptBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!importPayload || !preflight?.valid) return;
    setImportError(null);
    setImportBusy(true);
    try {
      const plan = buildVaultImportPlan(importPayload, buildSnapshot(), strategy, {
        applySettings,
      });
      const report = await vaultImportAtomic(plan.bundle);
      await refreshAllData();
      pushToast({
        kind: "success",
        title: t("data.importSuccess"),
        message: t("data.importSuccessMsg", {
          hosts: report.hostsWritten,
          groups: report.groupsWritten,
          snippets: report.snippetsWritten,
          tunnels: report.tunnelsWritten,
          keys: report.keysWritten,
        }),
      });
      resetImportState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setImportError(`${t("data.importFailedRollback")}: ${msg}`);
      pushToast({
        kind: "error",
        title: t("data.importFailedRollback"),
        message: msg,
      });
    } finally {
      setImportBusy(false);
    }
  };

  const excluded = preflight?.excludedSecrets;
  const hasAnyExcluded = Boolean(
    excluded &&
      (excluded.sshKeysOmitted > 0 ||
        excluded.hostPasswordsOmitted > 0 ||
        excluded.proxyPasswordsOmitted > 0 ||
        excluded.certificatesOmitted > 0)
  );

  return (
    <section
      data-testid="data-portability-section"
      className="liquid-glass-card space-y-4 rounded-3xl p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 text-teal-600 dark:text-teal-300">
            <FileJson className="h-[18px] w-[18px]" />
          </span>
          <div>
            <div className="text-sm font-bold text-ink">{t("data.title")}</div>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {t("data.subtitle")}
            </p>
          </div>
        </div>

        <div className="flex rounded-full border border-line bg-surface-muted p-1">
          {(["export", "import"] as const).map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                tab === id
                  ? "bg-brand text-white shadow-sm"
                  : "text-ink-secondary hover:text-ink"
              }`}
            >
              {id === "export" ? (
                <Download className="h-3.5 w-3.5" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>{id === "export" ? t("data.tabExport") : t("data.tabImport")}</span>
            </button>
          ))}
        </div>
      </div>

      {tab === "export" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => {
                setExportMode("encrypted");
                setExportError(null);
              }}
              className={`flex flex-col rounded-2xl border p-3.5 text-left transition ${
                exportMode === "encrypted"
                  ? "border-brand bg-brand-soft"
                  : "border-line bg-surface-muted/50 hover:border-line-strong"
              }`}
            >
              <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <Lock className="h-3.5 w-3.5 text-emerald-500" />
                {t("data.modeEncrypted")}
              </span>
              <span className="mt-1 text-[11px] text-ink-secondary">
                {t("data.modeEncryptedDesc")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setExportMode("plaintext");
                setIncludeSecrets(false);
                setExportError(null);
              }}
              className={`flex flex-col rounded-2xl border p-3.5 text-left transition ${
                exportMode === "plaintext"
                  ? "border-amber-500/70 bg-amber-500/12"
                  : "border-line bg-surface-muted/50 hover:border-line-strong"
              }`}
            >
              <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                {t("data.modePlaintext")}
              </span>
              <span className="mt-1 text-[11px] text-ink-secondary">
                {t("data.modePlaintextDesc")}
              </span>
            </button>
          </div>

          {exportMode === "plaintext" && (
            <div
              role="alert"
              data-testid="plaintext-export-warning"
              className="flex items-start gap-2.5 rounded-2xl border border-amber-500/45 bg-amber-500/12 p-3.5 text-xs text-amber-950 dark:text-amber-100"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <div className="space-y-0.5">
                <div className="font-bold">{t("data.plaintextWarningTitle")}</div>
                <p className="text-[11px] leading-relaxed opacity-90">
                  {t("data.plaintextWarningDesc")}
                </p>
              </div>
            </div>
          )}

          {exportMode === "encrypted" && (
            <div className="space-y-3 rounded-2xl border border-line bg-surface-muted/50 p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("data.passphraseLabel")}
                  </label>
                  <input
                    type="password"
                    value={exportPassphrase}
                    onChange={(e) => setExportPassphrase(e.target.value)}
                    placeholder={t("data.passphrasePlaceholder")}
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("data.passphraseConfirmLabel")}
                  </label>
                  <input
                    type="password"
                    value={exportPassphraseConfirm}
                    onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                    placeholder={t("data.passphraseConfirmPlaceholder")}
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
              </div>
              <label className="flex items-start gap-2 text-xs text-ink-secondary">
                <input
                  type="checkbox"
                  checked={includeSecrets}
                  onChange={(e) => setIncludeSecrets(e.target.checked)}
                  className="mt-0.5 accent-blue-600"
                />
                <span>
                  <span className="font-medium text-ink">
                    {t("data.includeSecretsEncrypted")}
                  </span>
                  <span className="block text-[11px] text-ink-muted">
                    {t("data.includeSecretsNote")}
                  </span>
                </span>
              </label>
            </div>
          )}

          <div className="space-y-2 rounded-2xl border border-line bg-surface-muted/40 p-3.5 text-xs">
            <div className="font-semibold text-ink">{t("data.scopeTitle")}</div>
            <label className="flex items-center gap-2 text-ink-secondary">
              <input type="checkbox" checked disabled className="accent-blue-600" />
              <span>
                {t("data.scopeCore")} ({hosts.length} / {groups.length})
              </span>
            </label>
            <label className="flex items-center gap-2 text-ink-secondary">
              <input
                type="checkbox"
                checked={includeSnippets}
                onChange={(e) => setIncludeSnippets(e.target.checked)}
                className="accent-blue-600"
              />
              <span>
                {t("data.scopeSnippets")} ({snippets.length})
              </span>
            </label>
            <label className="flex items-center gap-2 text-ink-secondary">
              <input
                type="checkbox"
                checked={includeTunnels}
                onChange={(e) => setIncludeTunnels(e.target.checked)}
                className="accent-blue-600"
              />
              <span>
                {t("data.scopeTunnels")} ({tunnels.length})
              </span>
            </label>
            <label className="flex items-center gap-2 text-ink-secondary">
              <input
                type="checkbox"
                checked={includeSettings}
                onChange={(e) => setIncludeSettings(e.target.checked)}
                className="accent-blue-600"
              />
              <span>{t("data.scopeSettings")}</span>
            </label>
          </div>

          {exportError && (
            <div className="break-words rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
              {exportError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={exportBusy}
              onClick={() => void handleExportCopy()}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{t("data.copyJsonBtn")}</span>
            </button>
            <button
              type="button"
              disabled={exportBusy}
              onClick={() => void handleExportDownload()}
              className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:opacity-50"
            >
              {exportBusy ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span>{exportBusy ? t("data.exporting") : t("data.exportBtn")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-xs text-ink-secondary">{t("data.importHint")}</p>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json,.portus"
              onChange={(e) => void handleFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("data.chooseFileBtn")}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPasteBox((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 py-2 text-xs font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
            >
              {t("data.pasteToggle")}
            </button>
            {(lockedEnvelope || importPayload || importError) && (
              <button
                type="button"
                onClick={resetImportState}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-muted px-3 py-2 text-xs font-semibold text-ink-secondary hover:text-ink"
              >
                {t("data.clearImportBtn")}
              </button>
            )}
          </div>

          {showPasteBox && (
            <div className="space-y-2 rounded-2xl border border-line bg-surface-muted/40 p-3">
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={t("data.pastePlaceholder")}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 font-mono text-[11px] text-ink outline-none focus:border-brand"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => inspectRawText(pasteText)}
                  className="rounded-full bg-brand px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
                >
                  {t("data.inspectBtn")}
                </button>
              </div>
            </div>
          )}

          {lockedEnvelope && lockedMeta && (
            <form
              onSubmit={(e) => void handleDecrypt(e)}
              className="space-y-3 rounded-2xl border border-brand/35 bg-brand-soft/60 p-4"
            >
              <div className="flex items-start gap-2.5">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-brand-text" />
                <div>
                  <div className="text-xs font-bold text-ink">
                    {t("data.encryptedLockedTitle")}
                  </div>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {t("data.encryptedLockedDesc", {
                      version: lockedMeta.schemaVersion,
                      date: lockedMeta.exportedAt
                        ? new Date(lockedMeta.exportedAt).toLocaleString()
                        : "—",
                    })}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="password"
                  value={decryptPassphrase}
                  onChange={(e) => setDecryptPassphrase(e.target.value)}
                  placeholder={t("data.decryptPassphraseLabel")}
                  className="min-w-[180px] flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
                <button
                  type="submit"
                  disabled={decryptBusy || !decryptPassphrase}
                  className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {decryptBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {decryptBusy ? t("data.decrypting") : t("data.decryptBtn")}
                  </span>
                </button>
              </div>
            </form>
          )}

          {preflight && (
            <div className="space-y-3 rounded-2xl border border-line bg-surface-muted/50 p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-ink">{t("data.preflightTitle")}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary">
                    {t("data.schemaVersion", { version: preflight.schemaVersion })}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      preflight.checksumValid
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    {preflight.checksumValid ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <AlertTriangle className="h-3 w-3" />
                    )}
                    {preflight.checksumValid
                      ? t("data.checksumValid")
                      : t("data.checksumInvalid")}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      preflight.includesSecrets
                        ? "bg-amber-400/25 text-amber-900 dark:text-amber-200"
                        : "bg-surface text-ink-secondary"
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {preflight.includesSecrets
                      ? t("data.secretsIncludedBadge")
                      : t("data.secretsExcludedBadge")}
                  </span>
                  {importWasEncrypted && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-semibold text-brand-text">
                      <Lock className="h-3 w-3" />
                      E2EE
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {(
                  [
                    [t("data.labelGroups"), preflight.counts.groups],
                    [t("data.labelHosts"), preflight.counts.hosts],
                    [t("data.labelSnippets"), preflight.counts.snippets],
                    [t("data.labelTunnels"), preflight.counts.tunnels],
                    [t("data.labelKeys"), preflight.counts.sshKeys],
                  ] as const
                ).map(([label, c]) => (
                  <div
                    key={label}
                    className="rounded-xl border border-line bg-surface px-3 py-2"
                  >
                    <div className="text-[11px] font-semibold text-ink">{label}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                      {t("data.countSummary", {
                        total: c.total,
                        added: c.added,
                        conflicts: c.conflicts,
                      })}
                    </div>
                  </div>
                ))}
                <div className="rounded-xl border border-line bg-surface px-3 py-2">
                  <div className="text-[11px] font-semibold text-ink">
                    {t("data.labelTags")} / {t("data.labelSettings")}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                    {preflight.tagsCount} ·{" "}
                    {preflight.hasSettings
                      ? t("data.settingsIncluded")
                      : t("data.settingsExcluded")}
                  </div>
                </div>
              </div>

              {hasAnyExcluded && excluded && (
                <div className="text-[11px] text-ink-muted">
                  {t("data.excludedSecretsSummary", {
                    keys: excluded.sshKeysOmitted,
                    hostPw: excluded.hostPasswordsOmitted,
                    proxyPw: excluded.proxyPasswordsOmitted,
                    certs: excluded.certificatesOmitted,
                  })}
                </div>
              )}

              {preflight.warnings.map((w, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200"
                >
                  {w}
                </div>
              ))}

              {preflight.errors.map((err, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-300"
                >
                  {err}
                </div>
              ))}

              {preflight.valid && (
                <>
                  <div className="space-y-2 border-t border-line pt-3">
                    <div className="font-semibold text-ink">
                      {t("data.strategyTitle")}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {(
                        [
                          ["skip", t("data.strategySkip"), t("data.strategySkipDesc")],
                          [
                            "overwrite",
                            t("data.strategyOverwrite"),
                            t("data.strategyOverwriteDesc"),
                          ],
                          ["merge", t("data.strategyMerge"), t("data.strategyMergeDesc")],
                        ] as const
                      ).map(([id, label, desc]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setStrategy(id)}
                          className={`rounded-xl border p-2.5 text-left transition ${
                            strategy === id
                              ? "border-brand bg-brand-soft"
                              : "border-line bg-surface hover:border-line-strong"
                          }`}
                        >
                          <div className="text-xs font-bold text-ink">{label}</div>
                          <div className="mt-0.5 text-[10px] leading-snug text-ink-secondary">
                            {desc}
                          </div>
                        </button>
                      ))}
                    </div>

                    {preflight.hasSettings && (
                      <label className="flex items-center gap-2 pt-1 text-[11px] text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={applySettings}
                          onChange={(e) => setApplySettings(e.target.checked)}
                          className="accent-blue-600"
                        />
                        <span>{t("data.applySettingsOpt")}</span>
                      </label>
                    )}
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() => void handleConfirmImport()}
                      className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:opacity-50"
                    >
                      {importBusy ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {importBusy
                          ? t("data.importing")
                          : t("data.confirmImportBtn")}
                      </span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {importError && (
            <div className="break-words rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
              {importError}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
