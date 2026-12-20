import React from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  RefreshCw,
  X,
} from "lucide-react";
import type { UpdaterController } from "../hooks/useUpdater";
import { useI18n } from "../i18n";

interface UpdateModalProps {
  updater: UpdaterController;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({ updater }) => {
  const { t } = useI18n();
  const {
    modalOpen,
    setModalOpen,
    updateInfo,
    progress,
    installing,
    error,
    downloadAndInstall,
    restartNow,
  } = updater;

  if (!modalOpen || !updateInfo || !updateInfo.available) {
    return null;
  }

  const pct =
    progress?.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : progress?.status === "ready"
        ? 100
        : null;

  const isReady = progress?.status === "ready";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-xl border border-slate-700/60 bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
              <ArrowUpCircle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                {t("updater.availableTitle")}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                {updateInfo.currentVersion && (
                  <span className="font-mono">v{updateInfo.currentVersion}</span>
                )}
                <span>→</span>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono font-medium text-emerald-300">
                  v{updateInfo.version}
                </span>
                {updateInfo.pubDate && (
                  <span className="text-slate-500">
                    • {new Date(updateInfo.pubDate).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            aria-label={t("updater.closeDialog")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <div className="mb-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">
              {t("updater.releaseNotes")}
            </div>
            <div className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-[#0b0e14] p-3 font-mono text-xs leading-relaxed text-slate-300">
              {updateInfo.notes?.trim() || t("updater.defaultNotes")}
            </div>
          </div>

          {(installing || progress) && (
            <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0b0e14] p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-medium text-slate-200">
                  {isReady ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      {t("updater.verifiedReady")}
                    </>
                  ) : progress?.status === "error" ? (
                    <>
                      <AlertTriangle className="h-4 w-4 text-rose-400" />
                      {t("updater.downloadError")}
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      {t("updater.downloading")}
                    </>
                  )}
                </span>
                <span className="font-mono tabular-nums text-slate-400">
                  {progress
                    ? progress.total
                      ? `${formatBytes(progress.downloaded)} / ${formatBytes(
                          progress.total
                        )} (${pct ?? 0}%)`
                      : formatBytes(progress.downloaded)
                    : ""}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress?.status === "error"
                      ? "bg-rose-500"
                      : isReady
                        ? "bg-emerald-500"
                        : "bg-sky-500"
                  }`}
                  style={{
                    width: `${pct !== null ? pct : installing ? 45 : 0}%`,
                  }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 px-5 py-3.5">
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            {t("updater.later")}
          </button>
          {isReady ? (
            <button
              type="button"
              onClick={() => void restartNow()}
              className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t("updater.restartNow")}
            </button>
          ) : (
            <button
              type="button"
              disabled={installing}
              onClick={() => void downloadAndInstall()}
              className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              {installing
                ? t("updater.downloadingBtn")
                : t("updater.downloadInstall")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
