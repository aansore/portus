import React from "react";
import { CloudOff, KeyRound, RefreshCw, WifiOff } from "lucide-react";
import { useI18n } from "../i18n";
import { sanitizeUserError } from "../lib/errorFormat";
import { shouldDegradeToOffline } from "../lib/offlineSync";
import { getSyncButtonClasses, getSyncButtonState } from "../lib/syncUi";
import { usePortusStore } from "../store/usePortusStore";

interface OfflineStatusBannerProps {
  compact?: boolean;
  onReauthClick?: () => void;
  className?: string;
}

export const OfflineStatusBanner: React.FC<OfflineStatusBannerProps> = ({
  compact = false,
  onReauthClick,
  className = "",
}) => {
  const { t } = useI18n();
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const openMobileSettings = usePortusStore((s) => s.openMobileSettings);

  if (!shouldDegradeToOffline(syncStatus)) {
    return null;
  }

  const reason = syncStatus.offlineReason ?? "unreachable";
  const isAuthFailed = reason === "auth_failed";
  const pendingChanges = syncStatus.pendingChanges ?? 0;
  const btnState = getSyncButtonState(syncStatus);
  const errorDetail = syncStatus.lastError?.trim()
    ? sanitizeUserError(syncStatus.lastError)
    : "";

  const reasonText =
    reason === "timeout"
      ? t("offline.reasonTimeout")
      : reason === "auth_failed"
        ? t("offline.reasonAuthFailed")
        : reason === "network_offline"
          ? t("offline.reasonNetworkOffline")
          : t("offline.reasonUnreachable");

  const lastSyncLabel = syncStatus.lastSyncedAt
    ? t("offline.lastSynced", {
        time: new Date(syncStatus.lastSyncedAt).toLocaleString(),
      })
    : t("offline.neverSynced");

  const handleReauth = () => {
    if (onReauthClick) {
      onReauthClick();
      return;
    }
    const isMobile =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 767px)").matches;
    if (isMobile) {
      openMobileSettings("sync");
    } else {
      setActiveSection("settings");
    }
  };

  return (
    <div
      role="status"
      data-testid="offline-status-banner"
      className={`rounded-2xl border border-red-500/40 bg-red-500/12 text-red-950 dark:text-red-100 ${
        compact ? "px-3 py-2.5" : "px-4 py-3"
      } ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {reason === "network_offline" ? (
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          ) : (
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          )}
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-bold">{t("offline.badge")}</span>
              {pendingChanges > 0 && (
                <span className="rounded-full bg-red-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-red-900 dark:text-red-200">
                  {t("offline.pendingChanges", { count: pendingChanges })}
                </span>
              )}
            </div>
            <p className="text-[11px] leading-snug text-red-900/90 dark:text-red-200/90">
              {reasonText} · {lastSyncLabel}
            </p>
            {errorDetail && errorDetail !== reasonText && (
              <p className="break-words text-[10px] leading-snug text-red-800/85 dark:text-red-200/80">
                {t("offline.failureDetail", { reason: errorDetail })}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isAuthFailed && (
            <button
              type="button"
              onClick={handleReauth}
              className="inline-flex items-center gap-1 rounded-full border border-red-500/45 bg-red-500/15 px-3 py-1.5 text-[11px] font-semibold text-red-950 transition hover:bg-red-500/25 dark:text-red-100"
            >
              <KeyRound className="h-3 w-3" />
              <span>{t("offline.reauthBtn")}</span>
            </button>
          )}
          <button
            type="button"
            disabled={syncStatus.syncing}
            onClick={() => void triggerSyncNow()}
            className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-semibold transition ${getSyncButtonClasses(
              btnState,
              "solid"
            )}`}
          >
            <RefreshCw
              className={`h-3 w-3 ${syncStatus.syncing ? "animate-spin" : ""}`}
            />
            <span>
              {syncStatus.syncing ? t("nav.syncing") : t("offline.retrySyncBtn")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
