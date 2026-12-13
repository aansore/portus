import React, { useState } from "react";
import { Check, Copy, Download, FileCode, Upload, X } from "lucide-react";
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
  const refreshAllData = usePortusStore((s) => s.refreshAllData);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [tab, setTab] = useState<"import" | "export">("import");
  const [importText, setImportText] = useState("");
  const [exportText, setExportText] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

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
        title: "Export failed",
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
        title: `Imported ${res.importedCount} host(s)`,
        message:
          res.warnings.length > 0
            ? `${res.warnings.length} warning(s) reported.`
            : undefined,
      });
      if (res.warnings.length === 0 && res.importedCount > 0) {
        onClose();
      }
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Import failed",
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-slate-700/70 bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileCode className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              ~/.ssh/config Import &amp; Export
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-slate-800 px-5 pt-3">
          <div className="flex gap-4">
            <button
              type="button"
              onClick={() => setTab("import")}
              className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
                tab === "import"
                  ? "border-sky-400 text-sky-300"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              Import from ~/.ssh/config
            </button>
            <button
              type="button"
              onClick={() => void handleLoadExport()}
              className={`border-b-2 pb-2.5 text-xs font-semibold transition ${
                tab === "export"
                  ? "border-sky-400 text-sky-300"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              Export Vault to SSH Config
            </button>
          </div>
        </div>

        <div className="space-y-3 p-5">
          {tab === "import" ? (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  Paste OpenSSH config blocks (`Host`, `HostName`, `User`,
                  `Port`, `ProxyJump`, `IdentityFile`, `ForwardAgent`).
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#161c2c] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#1d2538]">
                  <Upload className="h-3.5 w-3.5" />
                  Load File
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
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] p-3 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              {warnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <div className="font-semibold">Import notices:</div>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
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
                  className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || !importText.trim()}
                  onClick={() => void handleImport()}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
                >
                  {busy ? "Importing..." : "Parse & Import Hosts"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">
                  Generated OpenSSH client configuration from your encrypted
                  vault hosts.
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#161c2c] px-2.5 py-1.5 text-xs text-slate-200 hover:bg-[#1d2538]"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadFile}
                    className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                </div>
              </div>
              <textarea
                readOnly
                rows={12}
                value={busy ? "Generating config..." : exportText}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] p-3 font-mono text-xs text-slate-200 outline-none"
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
