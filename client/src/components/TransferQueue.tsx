import React from "react";
import {
  AlertCircle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useI18n } from "../i18n";
import { usePortusStore } from "../store/usePortusStore";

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

export const TransferQueue: React.FC = () => {
  const { t } = useI18n();
  const transfers = usePortusStore((s) => s.transfers);
  const retryTransfer = usePortusStore((s) => s.retryTransfer);
  const clearCompletedTransfers = usePortusStore(
    (s) => s.clearCompletedTransfers
  );

  if (transfers.length === 0) return null;

  return (
    <div className="liquid-glass rounded-none border-x-0 border-b-0 px-4 py-2.5 shadow-none">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          {t("transfer.queueTitle", { count: transfers.length })}
        </span>
        <button
          type="button"
          onClick={clearCompletedTransfers}
          className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink"
        >
          <Trash2 className="h-3 w-3" />
          <span>{t("transfer.clearFinished")}</span>
        </button>
      </div>

      <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
        {transfers.map((item) => {
          const pct =
            item.totalBytes > 0
              ? Math.min(
                  100,
                  Math.round((item.bytesTransferred / item.totalBytes) * 100)
                )
              : item.status === "completed"
                ? 100
                : 0;

          return (
            <div
              key={item.transferId}
              className="liquid-glass-card flex items-center gap-3 rounded-2xl px-3 py-2 text-xs"
            >
              {item.direction === "upload" ? (
                <ArrowUpCircle className="h-4 w-4 shrink-0 text-brand-text" />
              ) : (
                <ArrowDownCircle className="h-4 w-4 shrink-0 text-emerald-500" />
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-ink">
                    {item.fileName}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-muted">
                    {formatBytes(item.bytesTransferred)}
                    {item.totalBytes > 0
                      ? ` / ${formatBytes(item.totalBytes)} (${pct}%)`
                      : ""}
                  </span>
                </div>

                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className={`h-full transition-all ${
                      item.status === "error"
                        ? "bg-rose-500"
                        : item.status === "completed"
                          ? "bg-emerald-500"
                          : "bg-brand"
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                {item.error && (
                  <div className="mt-1 truncate text-[10px] text-rose-500">
                    {item.error}
                  </div>
                )}
              </div>

              <div className="shrink-0">
                {item.status === "completed" ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                ) : item.status === "error" ? (
                  <button
                    type="button"
                    onClick={() => void retryTransfer(item)}
                    title={t("transfer.resumeTitle")}
                    className="flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-1 text-[10px] font-semibold text-rose-600 hover:bg-rose-500/25 dark:text-rose-300"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t("transfer.resume")}</span>
                  </button>
                ) : (
                  <span className="flex items-center gap-1 text-[10px] font-medium text-brand-text">
                    <AlertCircle className="hidden" />
                    {t("transfer.running")}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
