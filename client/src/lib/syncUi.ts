import type { SyncStatus } from "../types/index.ts";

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
  if (syncStatus.offline || syncStatus.offlineReason === "auth_failed") {
    return "offline";
  }
  if (syncStatus.lastError) return "warning";
  if ((syncStatus.pendingChanges ?? 0) > 0) return "pending";
  if (syncStatus.loggedIn) return "synced";
  return "unconfigured";
}

export function getSyncButtonClasses(
  state: SyncButtonVisualState,
  variant: "solid" | "icon" | "sidebar" = "solid"
): string {
  const needsAttention =
    state === "offline" ||
    state === "warning" ||
    state === "pending" ||
    state === "syncing";

  if (variant === "sidebar") {
    if (state === "unconfigured") {
      return "border border-amber-500/45 bg-amber-400/20 text-amber-950 hover:bg-amber-400/30 dark:border-amber-400/40 dark:bg-amber-400/20 dark:text-amber-100 dark:hover:bg-amber-400/30";
    }
    return `border border-amber-500/80 bg-amber-400 text-slate-950 shadow-sm hover:bg-amber-300 active:bg-amber-500 dark:border-amber-300/70 dark:bg-amber-400 dark:text-slate-950 dark:hover:bg-amber-300 ${
      needsAttention ? "ring-2 ring-amber-500/35 dark:ring-amber-300/35" : ""
    }`;
  }

  return `border border-amber-500/80 bg-amber-400 text-slate-950 shadow-sm hover:bg-amber-300 active:bg-amber-500 dark:border-amber-300/70 dark:bg-amber-400 dark:text-slate-950 dark:hover:bg-amber-300 disabled:opacity-60 ${
    needsAttention ? "ring-2 ring-amber-500/35 dark:ring-amber-300/35" : ""
  }`;
}
