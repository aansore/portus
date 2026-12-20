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
    <div className="border-t border-slate-800/90 bg-[#0e131d] px-4 py-2.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {t("transfer.queueTitle", { count: transfers.length })}
        </span>
        <button
          type="button"
          onClick={clearCompletedTransfers}
          className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
        >
          <Trash2 className="h-3 w-3" />
          {t("transfer.clearFinished")}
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
              className="flex items-center gap-3 rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-xs"
            >
              {item.direction === "upload" ? (
                <ArrowUpCircle className="h-4 w-4 shrink-0 text-sky-400" />
              ) : (
                <ArrowDownCircle className="h-4 w-4 shrink-0 text-emerald-400" />
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-slate-200">
                    {item.fileName}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-400">
                    {formatBytes(item.bytesTransferred)}
                    {item.totalBytes > 0
                      ? ` / ${formatBytes(item.totalBytes)} (${pct}%)`
                      : ""}
                  </span>
                </div>

                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full transition-all ${
                      item.status === "error"
                        ? "bg-rose-500"
                        : item.status === "completed"
                          ? "bg-emerald-500"
                          : "bg-sky-500"
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                {item.error && (
                  <div className="mt-1 truncate text-[10px] text-rose-300">
                    {item.error}
                  </div>
                )}
              </div>

              <div className="shrink-0">
                {item.status === "completed" ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : item.status === "error" ? (
                  <button
                    type="button"
                    onClick={() => void retryTransfer(item)}
                    title={t("transfer.resumeTitle")}
                    className="flex items-center gap-1 rounded bg-rose-500/20 px-2 py-1 text-[10px] font-medium text-rose-200 hover:bg-rose-500/30"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {t("transfer.resume")}
                  </button>
                ) : (
                  <span className="flex items-center gap-1 text-[10px] text-sky-300">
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
