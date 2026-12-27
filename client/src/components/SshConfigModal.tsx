import React, { useEffect, useState } from "react";
import { Check, Copy, Download, FileCode, Upload, X } from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { sshConfigExport, sshConfigImport } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";

interface SshConfigModalProps {
  open: boolean;
  onClose: () => void;
}

export const SshConfigModal: React.FC<SshConfigModalProps> = ({
  open,
  onClose,
}) => {
  const { t } = useI18n();
  const refreshAllData = usePortusStore((s) => s.refreshAllData);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [tab, setTab] = useState<"import" | "export">("import");
  const [importText, setImportText] = useState("");
  const [exportText, setExportText] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const id = pushBackOverlay(onClose);
    return () => popBackOverlay(id);
  }, [open, onClose]);

  if (!open) return null;

  const handleLoadExport = async () => {
    setTab("export");
    setBusy(true);
    try {
      const content = await sshConfigExport();
      setExportText(content);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sshConfig.exportTab"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!importText.trim()) return;
    setBusy(true);
    setWarnings([]);
    try {
      const res = await sshConfigImport(importText);
      setWarnings(res.warnings || []);
      await refreshAllData();
      pushToast({
        kind: "success",
        title: t("sshConfig.importedToast", { count: res.importedCount }),
        message:
          res.warnings.length > 0 ? res.warnings.join(" ") : undefined,
      });
      if (res.warnings.length === 0 && res.importedCount > 0) {
        onClose();
      }
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sshConfig.importTab"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(exportText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadFile = () => {
    const blob = new Blob([exportText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "portus_ssh_config";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
      <div className="liquid-glass-modal w-full max-w-2xl overflow-hidden rounded-3xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileCode className="h-4 w-4 text-brand-text" />
            <h2 className="text-sm font-bold text-ink">
              {t("sshConfig.title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-line px-5 pt-3">
          <div className="flex gap-4">
            <button
              type="button"
              onClick={() => setTab("import")}
              className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
                tab === "import"
                  ? "border-brand text-brand-text"
                  : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              {t("sshConfig.importTab")}
            </button>
            <button
              type="button"
              onClick={() => void handleLoadExport()}
              className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
                tab === "export"
                  ? "border-brand text-brand-text"
                  : "border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              {t("sshConfig.exportTab")}
            </button>
          </div>
        </div>

        <div className="space-y-3 p-5">
          {tab === "import" ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-ink-secondary">
                  {t("sshConfig.importDesc")}
                </span>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-line-strong bg-surface-muted px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover">
                  <Upload className="h-3.5 w-3.5" />
                  <span>{t("sftp.uploadFiles")}</span>
                  <input
                    type="file"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
              <textarea
                rows={11}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder={`Host prod-edge\n  HostName 198.51.100.20\n  User ops\n  Port 22\n  ForwardAgent yes`}
                className="w-full rounded-xl border border-line bg-surface-muted p-3 font-mono text-xs text-ink outline-none focus:border-brand"
              />
              {warnings.length > 0 && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                  <ul className="list-disc space-y-0.5 pl-4">
                    {warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-full border border-line bg-surface-muted px-4 py-2 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  disabled={busy || !importText.trim()}
                  onClick={() => void handleImport()}
                  className="rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
                >
                  {busy ? t("common.loading") : t("sshConfig.importBtn")}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface-muted px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-hover"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copied ? t("common.copied") : t("sshConfig.exportCopy")}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadFile}
                  className="flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t("sshConfig.exportDownload")}</span>
                </button>
              </div>
              <textarea
                readOnly
                rows={12}
                value={busy ? t("common.loading") : exportText}
                className="w-full rounded-xl border border-line bg-surface-muted p-3 font-mono text-xs text-ink outline-none"
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
