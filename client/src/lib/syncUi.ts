import type { SyncStatus } from "../types/index.ts";

export const SYNC_FAILURE_RETRY_COOLDOWN_MS = 30_000;

export type SyncButtonVisualState =
  | "syncing"
  | "offline"
  | "pending"
  | "warning"
  | "synced"
  | "unconfigured";

export function getSyncButtonState(
  syncStatus: Pick<
    SyncStatus,
    | "configured"
    | "loggedIn"
    | "syncing"
    | "offline"
    | "offlineReason"
    | "lastError"
    | "pendingChanges"
  >
): SyncButtonVisualState {
  if (syncStatus.syncing) return "syncing";
  if (syncStatus.offline || Boolean(syncStatus.offlineReason)) {
    return "offline";
  }
  if (syncStatus.lastError) return "warning";
  if ((syncStatus.pendingChanges ?? 0) > 0) return "pending";
  if (syncStatus.loggedIn) return "synced";
  return "unconfigured";
}

export function isSyncConnectionError(state: SyncButtonVisualState): boolean {
  return state === "offline" || state === "warning";
}

export function shouldDeferBackgroundSyncRetry(
  lastFailureAtMs: number,
  nowMs: number,
  cooldownMs = SYNC_FAILURE_RETRY_COOLDOWN_MS
): boolean {
  return (
    lastFailureAtMs > 0 &&
    nowMs >= lastFailureAtMs &&
    nowMs - lastFailureAtMs < cooldownMs
  );
}

export function getSyncButtonClasses(
  state: SyncButtonVisualState,
  variant: "solid" | "icon" | "sidebar" = "solid"
): string {
  if (isSyncConnectionError(state)) {
    return "border border-red-600/80 bg-red-600 text-white shadow-sm hover:bg-red-500 active:bg-red-700 dark:border-red-400/70 dark:bg-red-600 dark:text-white dark:hover:bg-red-500 ring-2 ring-red-500/35 dark:ring-red-400/35 disabled:opacity-60";
  }

  if (variant === "sidebar") {
    return "text-ink-secondary hover:bg-surface-hover";
  }
  if (variant === "icon") {
    return "liquid-glass-pill text-ink-secondary";
  }
  return "bg-brand text-white hover:bg-brand-hover disabled:opacity-50";
}
