import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  RefreshCw,
  RotateCcw,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  formatAllBatchOutputForCopy,
  formatHostOutputForCopy,
  getRetryableHostIds,
  type BatchHostExecStatus,
  type BatchJobOverallStatus,
} from "../lib/batchExec";
import { sanitizeUserError } from "../lib/errorFormat";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { usePortusStore } from "../store/usePortusStore";
import { HostIconBadge } from "./HostIconBadge";

function getOverallTone(status: BatchJobOverallStatus): string {
  switch (status) {
    case "running":
      return "bg-sky-500/15 text-sky-600 dark:text-sky-300";
    case "success":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300";
    case "partial":
      return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
    case "timeout":
      return "bg-orange-500/15 text-orange-700 dark:text-orange-300";
    case "cancelled":
      return "bg-slate-500/15 text-slate-600 dark:text-slate-300";
    case "failed":
    default:
      return "bg-rose-500/15 text-rose-600 dark:text-rose-300";
  }
}

function getHostTone(status: BatchHostExecStatus): string {
  switch (status) {
    case "running":
    case "pending":
      return "bg-sky-500/15 text-sky-600 dark:text-sky-300";
    case "success":
      return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300";
    case "timeout":
      return "bg-orange-500/15 text-orange-700 dark:text-orange-300";
    case "cancelled":
      return "bg-slate-500/15 text-slate-600 dark:text-slate-300";
    case "failed":
    default:
      return "bg-rose-500/15 text-rose-600 dark:text-rose-300";
  }
}

export const BatchExecResultModal: React.FC = () => {
  const { t } = useI18n();
  const job = usePortusStore((s) => s.batchExecJob);
  const open = usePortusStore((s) => s.batchExecModalOpen);
  const setOpen = usePortusStore((s) => s.setBatchExecModalOpen);
  const cancelJob = usePortusStore((s) => s.cancelSnippetBatchExec);
  const retryJob = usePortusStore((s) => s.retrySnippetBatchExec);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const id = pushBackOverlay(() => setOpen(false));
    return () => popBackOverlay(id);
  }, [open, setOpen]);

  useEffect(() => {
    if (!job || job.hosts.length === 0) {
      setSelectedHostId(null);
      return;
    }
    setSelectedHostId((prev) =>
      prev && job.hosts.some((h) => h.hostId === prev)
        ? prev
        : job.hosts[0].hostId
    );
  }, [job]);

  const counts = useMemo(() => {
    const out = {
      total: 0,
      running: 0,
      success: 0,
      failed: 0,
      timeout: 0,
      cancelled: 0,
    };
    if (!job) return out;
    out.total = job.hosts.length;
    for (const h of job.hosts) {
      if (h.status === "running" || h.status === "pending") out.running += 1;
      else if (h.status === "success") out.success += 1;
      else if (h.status === "timeout") out.timeout += 1;
      else if (h.status === "cancelled") out.cancelled += 1;
      else out.failed += 1;
    }
    return out;
  }, [job]);

  if (!open || !job) return null;

  const isRunning = job.status === "running";
  const retryFailedIds = getRetryableHostIds(job, "failed");
  const activeHost =
    job.hosts.find((h) => h.hostId === selectedHostId) ?? job.hosts[0] ?? null;

  const overallLabel = (() => {
    switch (job.status) {
      case "running":
        return t("snippets.batchRunning");
      case "success":
        return t("snippets.batchCompleted");
      case "partial":
        return t("snippets.batchPartial");
      case "timeout":
        return t("snippets.batchTimeout");
      case "cancelled":
        return t("snippets.batchCancelled");
      case "failed":
      default:
        return t("snippets.batchFailed");
    }
  })();

  const hostStatusLabel = (status: BatchHostExecStatus) => {
    switch (status) {
      case "running":
      case "pending":
        return t("snippets.batchHostStatusRunning");
      case "success":
        return t("snippets.batchHostStatusSuccess");
      case "timeout":
        return t("snippets.batchHostStatusTimeout");
      case "cancelled":
        return t("snippets.batchHostStatusCancelled");
      case "failed":
      default:
        return t("snippets.batchHostStatusFailed");
    }
  };

  const handleCopy = (text: string) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        pushToast({ kind: "success", title: t("snippets.batchCopied") });
      })
      .catch(() => {});
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 backdrop-blur-md dark:bg-black/65 sm:p-5"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="liquid-glass-modal flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="h-4 w-4 shrink-0 text-brand-text" />
              <h2 className="truncate text-sm font-bold text-ink">
                {t("snippets.outputTitle", { name: job.snippetName })}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${getOverallTone(
                  job.status
                )}`}
              >
                {isRunning && <RefreshCw className="h-3 w-3 animate-spin" />}
                {job.status === "success" && (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                {job.status === "partial" && (
                  <AlertTriangle className="h-3 w-3" />
                )}
                {job.status === "timeout" && <Clock className="h-3 w-3" />}
                {(job.status === "failed" || job.status === "cancelled") && (
                  <XCircle className="h-3 w-3" />
                )}
                <span>{overallLabel}</span>
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
              <span>
                {t("snippets.batchSelectedCount", { count: counts.total })}
              </span>
              <span>•</span>
              <span className="text-emerald-600 dark:text-emerald-300">
                {t("snippets.batchHostStatusSuccess")}: {counts.success}
              </span>
              {counts.failed > 0 && (
                <>
                  <span>•</span>
                  <span className="text-rose-600 dark:text-rose-300">
                    {t("snippets.batchHostStatusFailed")}: {counts.failed}
                  </span>
                </>
              )}
              {counts.timeout > 0 && (
                <>
                  <span>•</span>
                  <span className="text-orange-600 dark:text-orange-300">
                    {t("snippets.batchHostStatusTimeout")}: {counts.timeout}
                  </span>
                </>
              )}
              {counts.cancelled > 0 && (
                <>
                  <span>•</span>
                  <span>
                    {t("snippets.batchHostStatusCancelled")}: {counts.cancelled}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={t("snippets.batchClose")}
            className="shrink-0 rounded-lg p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Running Banner */}
        {isRunning && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-sky-500/10 px-5 py-2.5 text-xs text-sky-700 dark:text-sky-200">
            <div className="flex items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              <span className="font-semibold">
                {t("snippets.batchRunningBanner", { count: counts.total })}
              </span>
            </div>
            <span className="text-[11px] opacity-85">
              {t("snippets.batchCloseBgNote")}
            </span>
          </div>
        )}

        {/* Global Error Banner */}
        {job.globalError && !isRunning && (
          <div className="flex items-start gap-2 border-b border-line bg-rose-500/10 px-5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="portus-selectable min-w-0 break-words">
              {sanitizeUserError(job.globalError)}
            </div>
          </div>
        )}

        {/* Command Preview & Copy All */}
        <div className="flex items-center gap-2 border-b border-line bg-surface-muted/40 px-5 py-2">
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
            {t("snippets.batchCommandLabel")}
          </span>
          <code className="portus-selectable min-w-0 flex-1 truncate font-mono text-[11px] text-ink">
            {job.renderedCommand}
          </code>
          <button
            type="button"
            onClick={() => handleCopy(formatAllBatchOutputForCopy(job))}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
          >
            <Copy className="h-3 w-3" />
            <span>{t("snippets.batchCopyAll")}</span>
          </button>
        </div>

        {/* Body: Host List + Active Host Output */}
        <div className="grid min-h-[260px] flex-1 grid-cols-1 overflow-hidden md:grid-cols-[240px_1fr]">
          {/* Host List */}
          <div className="max-h-44 overflow-y-auto border-b border-line p-2.5 md:max-h-none md:border-b-0 md:border-r">
            <div className="space-y-1">
              {job.hosts.map((entry) => {
                const selected = activeHost?.hostId === entry.hostId;
                return (
                  <button
                    key={entry.hostId}
                    type="button"
                    onClick={() => setSelectedHostId(entry.hostId)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                      selected
                        ? "bg-brand-soft text-brand-text"
                        : "hover:bg-surface-hover text-ink"
                    }`}
                  >
                    <HostIconBadge
                      icon={entry.icon}
                      seed={entry.hostId || entry.hostName}
                      size="xs"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold">
                        {entry.hostName}
                      </div>
                      {entry.hostname && (
                        <div className="truncate font-mono text-[10px] text-ink-muted">
                          {entry.hostname}
                        </div>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${getHostTone(
                        entry.status
                      )}`}
                    >
                      {entry.status === "running" || entry.status === "pending" ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        hostStatusLabel(entry.status)
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active Host Output */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
            {activeHost ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <HostIconBadge
                      icon={activeHost.icon}
                      seed={activeHost.hostId || activeHost.hostName}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-ink">
                        {activeHost.hostName}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                        <span
                          className={`rounded-full px-2 py-0.5 font-semibold ${getHostTone(
                            activeHost.status
                          )}`}
                        >
                          {hostStatusLabel(activeHost.status)}
                        </span>
                        {activeHost.exitCode != null && (
                          <span className="font-mono">
                            {t("snippets.exitCode", {
                              code: activeHost.exitCode,
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(formatHostOutputForCopy(activeHost))
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-3 py-1 text-[11px] font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
                  >
                    <Copy className="h-3 w-3" />
                    <span>{t("snippets.batchCopyOutput")}</span>
                  </button>
                </div>

                {activeHost.status === "running" ||
                activeHost.status === "pending" ? (
                  <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface-muted/60 p-6 text-xs text-ink-secondary">
                    <RefreshCw className="h-4 w-4 animate-spin text-brand-text" />
                    <span>{t("snippets.batchHostStatusRunning")}...</span>
                  </div>
                ) : (
                  <>
                    {activeHost.error && (
                      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                        <span className="portus-selectable break-words font-mono text-[11px]">
                          {activeHost.error}
                        </span>
                      </div>
                    )}

                    {activeHost.stdout && (
                      <pre className="portus-selectable overflow-x-auto whitespace-pre-wrap rounded-2xl border border-line bg-surface-muted p-3 font-mono text-[11px] leading-relaxed text-ink">
                        {activeHost.stdout}
                      </pre>
                    )}

                    {activeHost.stderr && (
                      <pre className="portus-selectable overflow-x-auto whitespace-pre-wrap rounded-2xl border border-rose-500/25 bg-rose-500/5 p-3 font-mono text-[11px] leading-relaxed text-rose-700 dark:text-rose-300">
                        {activeHost.stderr}
                      </pre>
                    )}

                    {!activeHost.stdout &&
                      !activeHost.stderr &&
                      !activeHost.error && (
                        <div className="rounded-2xl border border-dashed border-line p-6 text-center text-xs text-ink-muted">
                          {t("snippets.batchNoOutput")}
                        </div>
                      )}
                  </>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">
          <div className="text-[11px] text-ink-muted">
            {isRunning ? t("snippets.batchCloseBgNote") : ""}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isRunning ? (
              <button
                type="button"
                onClick={cancelJob}
                className="rounded-full border border-rose-500/40 bg-rose-500/10 px-4 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
              >
                {t("snippets.batchCancel")}
              </button>
            ) : (
              <>
                {retryFailedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void retryJob("failed")}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-4 py-1.5 text-xs font-semibold text-amber-700 transition hover:bg-amber-500/25 dark:text-amber-300"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>
                      {t("snippets.batchRetryFailed", {
                        count: retryFailedIds.length,
                      })}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void retryJob("all")}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{t("snippets.batchRetryAll")}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-hover"
            >
              {t("snippets.batchClose")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
