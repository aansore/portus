import React, { useEffect } from "react";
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
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";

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

  const isVisible = Boolean(modalOpen && updateInfo && updateInfo.available);

  useEffect(() => {
    if (!isVisible) return;
    const id = pushBackOverlay(() => setModalOpen(false));
    return () => popBackOverlay(id);
  }, [isVisible, setModalOpen]);

  if (!isVisible || !updateInfo) {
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
      <div className="liquid-glass-modal w-full max-w-lg rounded-3xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
              <ArrowUpCircle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink">
                {t("updater.availableTitle")}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-ink-secondary">
                {updateInfo.currentVersion && (
                  <span className="font-mono">v{updateInfo.currentVersion}</span>
                )}
                <span>→</span>
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono font-semibold text-emerald-600 dark:text-emerald-300">
                  v{updateInfo.version}
                </span>
                {updateInfo.pubDate && (
                  <span className="text-ink-muted">
                    • {new Date(updateInfo.pubDate).toLocaleDateString()}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
            aria-label={t("updater.closeDialog")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
              {t("updater.releaseNotes")}
            </div>
            <div className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-muted p-3 font-mono text-xs leading-relaxed text-ink">
              {updateInfo.notes?.trim() || t("updater.defaultNotes")}
            </div>
          </div>

          {(installing || progress) && (
            <div className="space-y-2 rounded-xl border border-line bg-surface-muted p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 font-semibold text-ink">
                  {isReady ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                      {t("updater.verifiedReady")}
                    </>
                  ) : progress?.status === "error" ? (
                    <>
                      <AlertTriangle className="h-4 w-4 text-rose-500" />
                      {t("updater.downloadError")}
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-brand-text" />
                      {t("updater.downloading")}
                    </>
                  )}
                </span>
                <span className="font-mono tabular-nums text-ink-secondary">
                  {progress
                    ? progress.total
                      ? `${formatBytes(progress.downloaded)} / ${formatBytes(
                          progress.total
                        )} (${pct ?? 0}%)`
                      : formatBytes(progress.downloaded)
                    : ""}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress?.status === "error"
                      ? "bg-rose-500"
                      : isReady
                        ? "bg-emerald-500"
                        : "bg-brand"
                  }`}
                  style={{
                    width: `${pct !== null ? pct : installing ? 45 : 0}%`,
                  }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-line px-5 py-3.5">
          <button
            type="button"
            onClick={() => setModalOpen(false)}
            className="rounded-full border border-line bg-surface-muted px-4 py-2 text-xs font-semibold text-ink-secondary transition hover:bg-surface-hover"
          >
            {t("updater.later")}
          </button>
          {isReady ? (
            <button
              type="button"
              onClick={() => void restartNow()}
              className="flex items-center gap-2 rounded-full bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t("updater.restartNow")}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={installing}
              onClick={() => void downloadAndInstall()}
              className="flex items-center gap-2 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5" />
              <span>
                {installing
                  ? t("updater.downloadingBtn")
                  : t("updater.downloadInstall")}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
