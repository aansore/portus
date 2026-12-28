export type OfflineReason =
  | "unreachable"
  | "timeout"
  | "auth_failed"
  | "network_offline";

export type ConflictSource = "pull" | "push_conflict";

export type ConflictDecision = "keep_local_bump" | "apply_remote" | "noop";

export interface ConflictInput {
  localDirty: boolean;
  localVersion: number;
  localDeleted?: boolean;
  localUpdatedAt: string;
  remoteVersion: number;
  remoteDeleted?: boolean;
  remoteUpdatedAt: string;
  source: ConflictSource;
}

export function classifyOfflineReason(
  errorOrMessage: unknown,
  httpStatus?: number | null,
  isNavigatorOnline?: boolean
): OfflineReason {
  if (isNavigatorOnline === false) {
    return "network_offline";
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return "auth_failed";
  }
  if (httpStatus === 408 || httpStatus === 504) {
    return "timeout";
  }

  const raw =
    errorOrMessage instanceof Error
      ? errorOrMessage.message
      : typeof errorOrMessage === "string"
        ? errorOrMessage
        : "";
  const lower = raw.toLowerCase();

  if (
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("deadline exceeded") ||
    lower.includes("abort")
  ) {
    return "timeout";
  }

  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("revoked") ||
    lower.includes("session expired") ||
    lower.includes("token expired") ||
    lower.includes("authentication failed") ||
    lower.includes("account is disabled") ||
    lower.includes("sign in with your email")
  ) {
    return "auth_failed";
  }

  return "unreachable";
}

export function shouldDegradeToOffline(syncStatus: {
  offline?: boolean;
  lastError?: string | null;
  configured?: boolean;
  loggedIn?: boolean;
  offlineReason?: OfflineReason | string | null;
}): boolean {
  if (syncStatus.offline) return true;
  if (syncStatus.configured && !syncStatus.loggedIn && syncStatus.offlineReason === "auth_failed") {
    return true;
  }
  if (syncStatus.configured && Boolean(syncStatus.lastError)) {
    return true;
  }
  return false;
}

function parseTimestampMs(ts: string): number {
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : NaN;
}

function timestampsEqual(a: string, b: string): boolean {
  const ta = parseTimestampMs(a);
  const tb = parseTimestampMs(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
    return ta === tb;
  }
  return a === b;
}

function remoteWinsLww(
  remoteVersion: number,
  remoteUpdatedAt: string,
  localVersion: number,
  localUpdatedAt: string
): boolean {
  if (remoteVersion !== localVersion) {
    return remoteVersion > localVersion;
  }
  const rt = parseTimestampMs(remoteUpdatedAt);
  const lt = parseTimestampMs(localUpdatedAt);
  if (!Number.isNaN(rt) && !Number.isNaN(lt)) {
    return rt >= lt;
  }
  return remoteUpdatedAt >= localUpdatedAt;
}

function localTimestampAtLeastRemote(
  localUpdatedAt: string,
  remoteUpdatedAt: string
): boolean {
  const lt = parseTimestampMs(localUpdatedAt);
  const rt = parseTimestampMs(remoteUpdatedAt);
  if (!Number.isNaN(lt) && !Number.isNaN(rt)) {
    return lt >= rt;
  }
  return localUpdatedAt >= remoteUpdatedAt;
}

export function resolveConflictStrategy(input: ConflictInput): ConflictDecision {
  if (input.localDirty) {
    if (input.source === "pull") {
      // Never overwrite unsynced local changes during an incremental pull.
      return "keep_local_bump";
    }
    // On push_conflict, preserve newer/concurrent local unsynced edits and re-push.
    if (localTimestampAtLeastRemote(input.localUpdatedAt, input.remoteUpdatedAt)) {
      return "keep_local_bump";
    }
    return "apply_remote";
  }

  if (
    !remoteWinsLww(
      input.remoteVersion,
      input.remoteUpdatedAt,
      input.localVersion,
      input.localUpdatedAt
    )
  ) {
    return "noop";
  }

  if (
    input.localVersion === input.remoteVersion &&
    Boolean(input.localDeleted) === Boolean(input.remoteDeleted) &&
    timestampsEqual(input.localUpdatedAt, input.remoteUpdatedAt)
  ) {
    return "noop";
  }

  return "apply_remote";
}
