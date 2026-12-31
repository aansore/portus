import { detectInitialLanguage } from "../i18n/core";
import {
  readDeviceSettings,
  writeDeviceSettings,
} from "./deviceSettings";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  DEFAULT_KDF_PARAMS,
  decryptB64,
  deriveNewUserKdfCredentials,
  deriveVaultKeysAsync,
  encryptB64,
  randomBytes,
  randomUuid,
  utf8ToBytes,
} from "./webCrypto";
import {
  classifyOfflineReason,
  resolveConflictStrategy,
  type OfflineReason,
} from "./offlineSync";
import {
  clearEncryptedOfflineVault,
  loadEncryptedOfflineVault,
  saveEncryptedOfflineVault,
  type OfflineVaultEntryWire,
} from "./webOfflineCache";
import type {
  AppSettings,
  AuthRevokedEvent,
  ConnectionHistory,
  Host,
  HostGroup,
  KdfParams,
  KeyDeployResult,
  PlatformInfo,
  PortForwardRule,
  ServerHealth,
  SftpListResult,
  SftpOpenResult,
  SftpProgressEvent,
  Snippet,
  SnippetExecHostResult,
  SshConfigImportResult,
  SshKey,
  SyncDevice,
  SyncResult,
  SyncStatus,
  SyncUpdatedEvent,
  TerminalDataEvent,
  TerminalSessionInfo,
  TerminalStatusEvent,
  TerminalStatusState,
  TunnelStats,
  UpdateInfo,
  VaultImportBundle,
  VaultImportReport,
  VaultStatus,
} from "../types";

const APP_VERSION = "0.3.7";
export const MAX_CONNECTION_HISTORY_ITEMS = 15;
const FETCH_TIMEOUT_MS = 10_000;

const WEB_SESSION_KEY = "portus_web_session_v1";
const WEB_LOCK_TIMEOUT_KEY = "portus_web_lock_timeout_minutes_v1";
const WEB_WK_COOKIE = "portus_web_wk";
const WEB_CANARY_PLAINTEXT = "portus-web-canary-v1";
const WEB_CANARY_AAD = "web-vault-canary";
const WEB_WRAP_AAD = "web-session-wrap-v1";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const DEFAULT_VIRTUAL_KEYS = [
  "Esc",
  "Tab",
  "Ctrl",
  "Alt",
  "Up",
  "Down",
  "Left",
  "Right",
  "|",
  "/",
  "~",
  "-",
  "_",
  "Home",
  "End",
];

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "tokyo-night",
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: 14,
  copyOnSelect: false,
  scrollback: 5000,
  customServerUrl: "",
  autoCheckUpdates: true,
  virtualKeyboardKeys: DEFAULT_VIRTUAL_KEYS,
  language: detectInitialLanguage(),
  cursorStyle: "block",
  uiTheme: "system",
};

type SyncItemType =
  | "host"
  | "group"
  | "key"
  | "snippet"
  | "port_forward"
  | "history"
  | "setting";

interface SyncEntry<T> {
  entity: T;
  version: number;
  deleted: boolean;
  updatedAt: string;
  dirty: boolean;
}

interface SyncPushItemWire {
  id: string;
  item_type: SyncItemType;
  ciphertext: string;
  nonce: string;
  version: number;
  deleted: boolean;
  updated_at: string;
}

interface SyncItemWithCursorWire extends SyncPushItemWire {
  server_cursor: number;
}

interface KdfParamsResponseWire {
  kdf_salt: string;
  kdf_params: KdfParams;
}

interface AuthResponseWire {
  user_id: string;
  device_id: string;
  email?: string;
  display_name?: string;
  role?: string;
  must_change_password?: boolean;
  kdf_salt: string;
  kdf_params: KdfParams;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_expires_at?: string | null;
}

interface RefreshResponseWire {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  session_expires_at?: string | null;
}

interface ServerDeviceWire {
  id: string;
  name: string;
  platform: string;
  os_version: string;
  app_version: string;
  last_seen_at: string;
  created_at: string;
  revoked: boolean;
  is_current: boolean;
}

interface WrappedWebKey {
  nonceB64: string;
  ciphertextB64: string;
}

interface PersistedWebSession {
  email: string;
  userId: string;
  deviceId: string;
  deviceName: string;
  role: string;
  displayName: string;
  mustChangePassword: boolean;
  kdfSalt: string;
  kdfParams: KdfParams;
  canaryNonce: string;
  canaryCiphertext: string;
  sessionExpiresAt: string;
  lastActivityAt: string;
  wrappedSyncKey?: WrappedWebKey | null;
}

export interface WebSshTarget {
  hostId: string;
  name: string;
  hostname: string;
  port: number;
  username: string;
  authType: string;
  password: string;
  privateKey: string;
  passphrase: string;
  certificate: string;
  proxyType: string;
  proxyHost: string;
  proxyPort: number;
  proxyUsername: string;
  proxyPassword: string;
  jumpChain: WebSshTarget[];
}

interface ActiveSshSession {
  sessionId: string;
  hostId: string;
  ws: WebSocket;
  connectedAtMs: number;
  historyId: string;
  closedByClient: boolean;
  terminalErrorEmitted: boolean;
  terminalDisconnectedEmitted: boolean;
}

interface WebSessionState {
  unlocked: boolean;
  email: string | null;
  userId: string | null;
  deviceId: string | null;
  deviceName: string | null;
  role: string | null;
  displayName: string | null;
  mustChangePassword: boolean;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiresAtMs: number;
  sessionExpiresAt: string | null;
  reloginRequired: boolean;
  reloginReason: string | null;
  kdfSalt: string | null;
  kdfParams: KdfParams | null;
  syncEncKey: Uint8Array | null;
  serverCursor: number;
  lastSyncedAt: string | null;
  syncing: boolean;
  wsConnected: boolean;
  lastError: string | null;
  offline: boolean;
  offlineReason: OfflineReason | null;

  hosts: Map<string, SyncEntry<Host>>;
  groups: Map<string, SyncEntry<HostGroup>>;
  keys: Map<string, SyncEntry<SshKey>>;
  snippets: Map<string, SyncEntry<Snippet>>;
  tunnels: Map<string, SyncEntry<PortForwardRule>>;
  setting: SyncEntry<AppSettings> | null;
  history: Map<string, SyncEntry<ConnectionHistory>>;
}

const state: WebSessionState = {
  unlocked: false,
  email: null,
  userId: null,
  deviceId: null,
  deviceName: null,
  role: null,
  displayName: null,
  mustChangePassword: false,
  accessToken: null,
  refreshToken: null,
  tokenExpiresAtMs: 0,
  sessionExpiresAt: null,
  reloginRequired: false,
  reloginReason: null,
  kdfSalt: null,
  kdfParams: null,
  syncEncKey: null,
  serverCursor: 0,
  lastSyncedAt: null,
  syncing: false,
  wsConnected: false,
  lastError: null,
  offline: false,
  offlineReason: null,
  hosts: new Map(),
  groups: new Map(),
  keys: new Map(),
  snippets: new Map(),
  tunnels: new Map(),
  setting: null,
  history: new Map(),
};

// ============================================================================
// Event Hub (Contract B compatible for non-Tauri Web runtime)
// ============================================================================

type ListenerCallback<T> = (payload: T) => void;
const webListeners = new Map<string, Set<ListenerCallback<unknown>>>();

export function emitWebEvent<T>(eventName: string, payload: T): void {
  const callbacks = webListeners.get(eventName);
  if (!callbacks) return;
  for (const cb of callbacks) {
    try {
      cb(payload);
    } catch {
      // ignore listener errors
    }
  }
}

export function listenWebEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): () => void {
  let set = webListeners.get(eventName);
  if (!set) {
    set = new Set();
    webListeners.set(eventName, set);
  }
  const wrapped = handler as ListenerCallback<unknown>;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}

// ============================================================================
// Helpers, Persistent Web Session Storage & Token Management
// ============================================================================

const sshSessions = new Map<string, ActiveSshSession>();
const activeSftpIds = new Set<string>();
let refreshInFlight: Promise<string> | null = null;
let syncQueue: Promise<unknown> = Promise.resolve();
let syncWs: WebSocket | null = null;
let syncWsReconnectTimer: number | null = null;
const WEB_SYNC_RETRY_DELAY_MS = 30_000;
const WEB_SYNC_RETRY_MAX_MS = 120_000;
let syncWsBackoffMs = WEB_SYNC_RETRY_DELAY_MS;
let syncWsGeneration = 0;
let syncWsHadConnection = false;

function getOfflineStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function serializeMapForOffline<T>(map: Map<string, SyncEntry<T>>): OfflineVaultEntryWire<T>[] {
  const out: OfflineVaultEntryWire<T>[] = [];
  for (const [id, entry] of map.entries()) {
    out.push({
      id,
      entity: entry.entity,
      version: entry.version,
      deleted: entry.deleted,
      updatedAt: entry.updatedAt,
      dirty: entry.dirty,
    });
  }
  return out;
}

function hydrateMapFromOffline<T>(
  map: Map<string, SyncEntry<T>>,
  entries: OfflineVaultEntryWire[]
): void {
  map.clear();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || !entry.entity) continue;
    map.set(entry.id, {
      entity: entry.entity as T,
      version: typeof entry.version === "number" ? entry.version : 1,
      deleted: Boolean(entry.deleted),
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : nowIso(),
      dirty: Boolean(entry.dirty),
    });
  }
}

function persistOfflineVaultSnapshot(): void {
  if (!state.unlocked || !state.syncEncKey) return;
  saveEncryptedOfflineVault(getOfflineStorage(), state.syncEncKey, {
    version: 1,
    serverCursor: state.serverCursor,
    lastSyncedAt: state.lastSyncedAt,
    hosts: serializeMapForOffline(state.hosts),
    groups: serializeMapForOffline(state.groups),
    keys: serializeMapForOffline(state.keys),
    snippets: serializeMapForOffline(state.snippets),
    tunnels: serializeMapForOffline(state.tunnels),
    history: serializeMapForOffline(state.history),
  });
}

function hydrateOfflineVaultSnapshot(encKey: Uint8Array): boolean {
  const snap = loadEncryptedOfflineVault(getOfflineStorage(), encKey);
  if (!snap) return false;
  state.serverCursor = snap.serverCursor;
  state.lastSyncedAt = snap.lastSyncedAt;
  hydrateMapFromOffline(state.hosts, snap.hosts);
  hydrateMapFromOffline(state.groups, snap.groups);
  hydrateMapFromOffline(state.keys, snap.keys);
  hydrateMapFromOffline(state.snippets, snap.snippets);
  hydrateMapFromOffline(state.tunnels, snap.tunnels);
  hydrateMapFromOffline(state.history, snap.history);
  return true;
}

function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") {
    return true;
  }
  return navigator.onLine;
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<Response> {
  if (init.signal) {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`));
  }, timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function enterWebOfflineMode(reason: OfflineReason, message: string, clearTokens = false): void {
  if (clearTokens) {
    state.accessToken = null;
    state.refreshToken = null;
    state.tokenExpiresAtMs = 0;
  }
  state.syncing = false;
  state.wsConnected = false;
  state.offline = true;
  state.offlineReason = reason;
  state.lastError = message;
  emitSyncStatus();
}

function buildSyncStatusSnapshot(): SyncStatus {
  const persisted = readPersistedWebSession();
  return {
    configured: state.unlocked || Boolean(persisted),
    loggedIn: state.unlocked && Boolean(state.accessToken),
    serverUrl: getOriginUrl(),
    email: state.email ?? persisted?.email ?? null,
    deviceId: state.deviceId ?? persisted?.deviceId ?? null,
    deviceName: state.deviceName ?? persisted?.deviceName ?? null,
    role: state.role ?? persisted?.role ?? null,
    displayName: state.displayName ?? persisted?.displayName ?? null,
    mustChangePassword: state.unlocked
      ? state.mustChangePassword
      : Boolean(persisted?.mustChangePassword),
    lastSyncedAt: state.lastSyncedAt,
    serverCursor: state.serverCursor,
    syncing: state.syncing,
    wsConnected: state.wsConnected,
    lastError: state.lastError,
    offline: state.offline,
    offlineReason: state.offlineReason,
    pendingChanges: state.unlocked ? collectDirtyItems().length : 0,
  };
}

function emitSyncStatus(): void {
  emitWebEvent<SyncStatus>("sync:status", buildSyncStatusSnapshot());
}

function nowIso(): string {
  return new Date().toISOString();
}

function getOriginUrl(): string {
  if (typeof window === "undefined") return "";
  return window.location.origin;
}

function getWsOrigin(): string {
  const origin = getOriginUrl();
  return origin.replace(/^http/i, "ws");
}

function getLockTimeoutMinutes(): number | null {
  try {
    const raw = localStorage.getItem(WEB_LOCK_TIMEOUT_KEY);
    if (!raw || raw === "never") return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return null;
    return parsed <= 0 ? 0 : Math.floor(parsed);
  } catch {
    return null;
  }
}

function saveLockTimeoutMinutes(minutes: number | null): void {
  try {
    if (minutes === null || minutes === undefined) {
      localStorage.setItem(WEB_LOCK_TIMEOUT_KEY, "never");
    } else {
      const val = minutes <= 0 ? 0 : Math.floor(minutes);
      localStorage.setItem(WEB_LOCK_TIMEOUT_KEY, String(val));
    }
  } catch {
    // ignore storage errors
  }
}

function getCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${name}=`;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

function setWrapKeyCookie(b64Key: string, expiresIso: string): void {
  if (typeof document === "undefined") return;
  const expMs = Date.parse(expiresIso);
  const expiresUtc = Number.isFinite(expMs)
    ? new Date(expMs).toUTCString()
    : new Date(Date.now() + SEVEN_DAYS_MS).toUTCString();
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  document.cookie = `${WEB_WK_COOKIE}=${encodeURIComponent(
    b64Key
  )}; Path=/; Expires=${expiresUtc}; SameSite=Lax${secure}`;
}

function clearWrapKeyCookie(): void {
  if (typeof document === "undefined") return;
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  document.cookie = `${WEB_WK_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secure}`;
}

function readPersistedWebSession(): PersistedWebSession | null {
  try {
    const raw = localStorage.getItem(WEB_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedWebSession;
    if (!parsed || !parsed.email || !parsed.kdfSalt || !parsed.sessionExpiresAt) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedWebSession(sess: PersistedWebSession): void {
  try {
    localStorage.setItem(WEB_SESSION_KEY, JSON.stringify(sess));
  } catch {
    // ignore storage quota errors
  }
}

function clearPersistedWebSession(): void {
  clearWrapKeyCookie();
  try {
    localStorage.removeItem(WEB_SESSION_KEY);
  } catch {
    // ignore
  }
}

function wrapSyncKeyForReload(
  syncEncKey: Uint8Array,
  sessionExpiresAt: string
): WrappedWebKey | null {
  if (getLockTimeoutMinutes() === 0) {
    clearWrapKeyCookie();
    return null;
  }
  const wk = randomBytes(32);
  const { ciphertext, nonce } = encryptB64(
    wk,
    syncEncKey,
    utf8ToBytes(WEB_WRAP_AAD)
  );
  setWrapKeyCookie(bytesToBase64(wk), sessionExpiresAt);
  wk.fill(0);
  return { nonceB64: nonce, ciphertextB64: ciphertext };
}

function defaultDeviceName(): string {
  if (typeof navigator === "undefined") return "Web Browser";
  const ua = navigator.userAgent || "";
  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = "Opera";
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  let os = "";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";
  else if (navigator.platform) os = navigator.platform;

  return os ? `${browser} on ${os}` : `Portus Web (${browser})`;
}

function clearSessionData(): void {
  syncWsHadConnection = false;
  stopSyncWs();
  for (const sess of sshSessions.values()) {
    sess.closedByClient = true;
    try {
      if (sess.ws.readyState === WebSocket.OPEN) {
        sess.ws.send(JSON.stringify({ type: "close" }));
      }
      sess.ws.close();
    } catch {
      // ignore
    }
  }
  sshSessions.clear();
  activeSftpIds.clear();

  if (state.syncEncKey) {
    state.syncEncKey.fill(0);
  }
  state.unlocked = false;
  state.email = null;
  state.userId = null;
  state.deviceId = null;
  state.deviceName = null;
  state.role = null;
  state.displayName = null;
  state.mustChangePassword = false;
  state.accessToken = null;
  state.refreshToken = null;
  state.tokenExpiresAtMs = 0;
  state.sessionExpiresAt = null;
  state.kdfSalt = null;
  state.kdfParams = null;
  state.syncEncKey = null;
  state.serverCursor = 0;
  state.lastSyncedAt = null;
  state.syncing = false;
  state.wsConnected = false;
  state.lastError = null;
  state.offline = false;
  state.offlineReason = null;
  state.hosts.clear();
  state.groups.clear();
  state.keys.clear();
  state.snippets.clear();
  state.tunnels.clear();
  state.setting = null;
  state.history.clear();
}

function forceWebRelogin(reason: string): void {
  clearEncryptedOfflineVault(getOfflineStorage());
  clearPersistedWebSession();
  clearSessionData();
  state.reloginRequired = true;
  state.reloginReason = reason;
  state.offline = true;
  state.offlineReason = "auth_failed";
  state.lastError = reason;
  emitWebEvent<AuthRevokedEvent>("auth:revoked", { reason });
}

async function parseErrorMessage(resp: Response, context: string): Promise<string> {
  const text = await resp.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed?.error) return parsed.error;
      if (parsed?.message) return parsed.message;
    } catch {
      // ignore non-JSON body
    }
    const condensed = text.replace(/\s+/g, " ").trim().slice(0, 220);
    if (condensed) return `${context} (${resp.status}): ${condensed}`;
  }
  return `${context} failed with HTTP ${resp.status}`;
}

async function refreshAccessToken(): Promise<string> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const rt = state.refreshToken;
    let resp: Response;
    try {
      resp = await fetchWithTimeout("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "same-origin",
        headers: rt ? { "Content-Type": "application/json" } : undefined,
        body: rt ? JSON.stringify({ refresh_token: rt }) : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (state.unlocked) {
        enterWebOfflineMode(classifyOfflineReason(msg, null, isBrowserOnline()), msg, false);
      }
      throw new Error(msg);
    }
    if (!resp.ok) {
      const msg = await parseErrorMessage(resp, "Session refresh");
      if (resp.status === 401 || resp.status === 403) {
        const degradedMsg =
          "This device session was revoked or expired. Working offline with cached data — sign in again to sync.";
        if (state.unlocked) {
          enterWebOfflineMode("auth_failed", degradedMsg, true);
        } else {
          forceWebRelogin(
            "This device session was revoked or expired. Please sign in with your email and master password."
          );
        }
      } else if (state.unlocked) {
        enterWebOfflineMode(classifyOfflineReason(msg, resp.status, isBrowserOnline()), msg, false);
      }
      throw new Error(msg);
    }
    const data = (await resp.json()) as RefreshResponseWire;
    state.accessToken = data.access_token;
    state.refreshToken = data.refresh_token;
    state.tokenExpiresAtMs = Date.now() + Math.max(30, data.expires_in) * 1000;
    state.offline = false;
    state.offlineReason = null;
    if (data.session_expires_at) {
      state.sessionExpiresAt = data.session_expires_at;
    }
    const persisted = readPersistedWebSession();
    if (persisted) {
      if (data.session_expires_at) {
        persisted.sessionExpiresAt = data.session_expires_at;
      }
      persisted.lastActivityAt = nowIso();
      writePersistedWebSession(persisted);
    }
    return data.access_token;
  })();

  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

export async function ensureFreshAccessToken(): Promise<string> {
  if (!state.accessToken) {
    return refreshAccessToken();
  }
  if (state.tokenExpiresAtMs > 0 && Date.now() >= state.tokenExpiresAtMs - 30_000) {
    return refreshAccessToken();
  }
  return state.accessToken;
}

export async function webApiRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  if (!path.startsWith("/api/v1/") && path !== "/health") {
    throw new Error(`Invalid API path: ${path}`);
  }
  let token = state.accessToken;
  if (!token) {
    token = await refreshAccessToken();
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    let payload: string | undefined;
    if (body !== undefined && body !== null) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    let resp: Response;
    try {
      resp = await fetchWithTimeout(path, {
        method: method.toUpperCase(),
        credentials: "same-origin",
        headers,
        body: payload,
        signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (state.unlocked) {
        enterWebOfflineMode(classifyOfflineReason(msg, null, isBrowserOnline()), msg, false);
      }
      throw new Error(msg);
    }

    if (resp.status === 401) {
      if (attempt === 0) {
        token = await refreshAccessToken();
        continue;
      }
      const msg =
        "Session expired or device revoked. Working offline with cached data — sign in again to sync.";
      if (state.unlocked) {
        enterWebOfflineMode("auth_failed", msg, true);
      } else {
        forceWebRelogin(
          "Session expired or device revoked. Please sign in with your email and master password."
        );
      }
      throw new Error(msg);
    }

    if (!resp.ok) {
      const msg = await parseErrorMessage(resp, `${method} ${path}`);
      if (
        resp.status === 403 &&
        !path.startsWith("/api/v1/admin") &&
        msg.toLowerCase().includes("account is disabled")
      ) {
        const disabledMsg = "Your account has been disabled by an administrator.";
        if (state.unlocked) {
          enterWebOfflineMode("auth_failed", disabledMsg, true);
        } else {
          forceWebRelogin(disabledMsg);
        }
      }
      throw new Error(msg);
    }

    if (resp.status === 204) {
      return null as T;
    }
    const raw = await resp.text();
    if (!raw.trim()) {
      return null as T;
    }
    return JSON.parse(raw) as T;
  }

  throw new Error("Authentication failed after token refresh.");
}

// ============================================================================
// Sync WebSocket Listener
// ============================================================================

function stopSyncWs(): void {
  syncWsGeneration += 1;
  if (syncWsReconnectTimer !== null) {
    window.clearTimeout(syncWsReconnectTimer);
    syncWsReconnectTimer = null;
  }
  if (syncWs) {
    try {
      syncWs.close();
    } catch {
      // ignore
    }
    syncWs = null;
  }
  state.wsConnected = false;
  emitSyncStatus();
}

function scheduleSyncWsReconnect(gen: number): void {
  if (
    gen !== syncWsGeneration ||
    !state.unlocked ||
    !state.accessToken ||
    state.reloginRequired
  ) {
    return;
  }
  if (syncWsReconnectTimer !== null) {
    window.clearTimeout(syncWsReconnectTimer);
  }
  const delay = syncWsBackoffMs;
  syncWsBackoffMs = Math.min(WEB_SYNC_RETRY_MAX_MS, syncWsBackoffMs * 2);
  syncWsReconnectTimer = window.setTimeout(() => {
    syncWsReconnectTimer = null;
    if (
      gen === syncWsGeneration &&
      state.unlocked &&
      state.accessToken &&
      !state.reloginRequired
    ) {
      void startSyncWs();
    }
  }, delay);
}

async function startSyncWs(): Promise<void> {
  stopSyncWs();
  if (!state.unlocked || !state.accessToken || state.reloginRequired) return;

  const gen = syncWsGeneration;
  let token: string;
  try {
    token = await ensureFreshAccessToken();
  } catch {
    scheduleSyncWsReconnect(gen);
    return;
  }
  if (gen !== syncWsGeneration || !state.unlocked || state.reloginRequired) return;

  const wsUrl = `${getWsOrigin()}/api/v1/sync/ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);
  syncWs = ws;

  ws.onopen = () => {
    if (gen !== syncWsGeneration) {
      ws.close();
      return;
    }
    syncWsBackoffMs = WEB_SYNC_RETRY_DELAY_MS;
    state.wsConnected = true;
    emitSyncStatus();
    if (syncWsHadConnection) {
      void webSyncNow().catch(() => {});
    }
    syncWsHadConnection = true;
  };

  ws.onmessage = (evt) => {
    if (gen !== syncWsGeneration) return;
    try {
      const msg = JSON.parse(String(evt.data)) as {
        type?: string;
        reason?: string;
        server_cursor?: number;
        from_device_id?: string;
      };
      if (msg.type === "session_revoked") {
        const human =
          msg.reason === "account_revoked"
            ? "Your account was disabled or revoked. Working offline with cached data — sign in again to sync."
            : "This device was revoked. Working offline with cached data — sign in again to sync.";
        enterWebOfflineMode("auth_failed", human, true);
        stopSyncWs();
        return;
      }
      if (
        msg.type === "sync_available" &&
        msg.from_device_id &&
        msg.from_device_id !== state.deviceId
      ) {
        void webSyncNow().catch(() => {});
      }
    } catch {
      // ignore malformed ws frame
    }
  };

  ws.onclose = (ev) => {
    if (gen !== syncWsGeneration) return;
    state.wsConnected = false;
    syncWs = null;
    if (ev.code === 4001) {
      const human = ev.reason
        ? `Session revoked (${ev.reason}). Working offline with cached data — sign in again to sync.`
        : "This device was revoked. Working offline with cached data — sign in again to sync.";
      enterWebOfflineMode("auth_failed", human, true);
      return;
    }
    emitSyncStatus();
    scheduleSyncWsReconnect(gen);
  };

  ws.onerror = () => {
    if (gen !== syncWsGeneration) return;
    state.wsConnected = false;
    emitSyncStatus();
  };
}

// ============================================================================
// Sync Engine (Push Dirty -> Pull Incremental -> LWW Decrypt)
// ============================================================================

// Conflict resolution lives in ./offlineSync.ts (resolveConflictStrategy).

function getMapForType(
  itemType: SyncItemType
): Map<string, SyncEntry<unknown>> | null {
  switch (itemType) {
    case "host":
      return state.hosts as Map<string, SyncEntry<unknown>>;
    case "group":
      return state.groups as Map<string, SyncEntry<unknown>>;
    case "key":
      return state.keys as Map<string, SyncEntry<unknown>>;
    case "snippet":
      return state.snippets as Map<string, SyncEntry<unknown>>;
    case "port_forward":
      return state.tunnels as Map<string, SyncEntry<unknown>>;
    case "history":
      return state.history as Map<string, SyncEntry<unknown>>;
    default:
      return null;
  }
}

function pruneWebHistory(now: string, markDirty: boolean): void {
  const activeHistory = Array.from(state.history.entries())
    .filter(([, entry]) => !entry.deleted)
    .sort((a, b) =>
      b[1].entity.connectedAt.localeCompare(a[1].entity.connectedAt)
    );
  if (activeHistory.length <= MAX_CONNECTION_HISTORY_ITEMS) return;
  for (const [oldId, oldEntry] of activeHistory.slice(
    MAX_CONNECTION_HISTORY_ITEMS
  )) {
    state.history.set(oldId, {
      entity: { ...oldEntry.entity, updatedAt: now },
      version: oldEntry.version + 1,
      deleted: true,
      updatedAt: now,
      dirty: markDirty,
    });
  }
}

function applyRemoteItem(
  itemType: SyncItemType,
  id: string,
  plaintextJson: string | null,
  version: number,
  deleted: boolean,
  updatedAt: string,
  fromPushConflict = false
): boolean {
  // Per-device preferences are strictly local and never overwritten by sync.
  if (itemType === "setting") {
    return false;
  }

  const map = getMapForType(itemType);
  if (!map) {
    // Forward-compatibility: skip unknown future item types.
    return false;
  }

  const existing = map.get(id);
  if (existing) {
    const decision = resolveConflictStrategy({
      localDirty: existing.dirty,
      localVersion: existing.version,
      localDeleted: existing.deleted,
      localUpdatedAt: existing.updatedAt,
      remoteVersion: version,
      remoteDeleted: deleted,
      remoteUpdatedAt: updatedAt,
      source: fromPushConflict ? "push_conflict" : "pull",
    });
    if (decision === "keep_local_bump") {
      existing.version = Math.max(existing.version, version) + 1;
      existing.dirty = true;
      return false;
    }
    if (decision === "noop") {
      return false;
    }
  }

  if (deleted) {
    const parsed = plaintextJson ? (JSON.parse(plaintextJson) as Record<string, unknown>) : null;
    map.set(id, {
      entity: parsed ?? existing?.entity ?? ({ id, updatedAt } as unknown),
      version,
      deleted: true,
      updatedAt,
      dirty: false,
    });
    return true;
  }

  if (!plaintextJson) {
    throw new Error(`Missing plaintext JSON for ${itemType}:${id}`);
  }
  const parsed = JSON.parse(plaintextJson) as Record<string, unknown>;
  parsed.updatedAt = updatedAt;
  map.set(id, {
    entity: parsed,
    version,
    deleted: false,
    updatedAt,
    dirty: false,
  });
  if (itemType === "history") {
    pruneWebHistory(nowIso(), false);
  }
  return true;
}

function collectDirtyItems(): Array<{
  id: string;
  itemType: SyncItemType;
  plaintextJson: string;
  version: number;
  deleted: boolean;
  updatedAt: string;
}> {
  const dirty: Array<{
    id: string;
    itemType: SyncItemType;
    plaintextJson: string;
    version: number;
    deleted: boolean;
    updatedAt: string;
  }> = [];

  const collectFromMap = <T>(itemType: SyncItemType, map: Map<string, SyncEntry<T>>) => {
    for (const [id, entry] of map.entries()) {
      if (!entry.dirty) continue;
      dirty.push({
        id,
        itemType,
        plaintextJson: JSON.stringify(entry.entity),
        version: entry.version,
        deleted: entry.deleted,
        updatedAt: entry.updatedAt,
      });
    }
  };

  collectFromMap("host", state.hosts);
  collectFromMap("group", state.groups);
  collectFromMap("key", state.keys);
  collectFromMap("snippet", state.snippets);
  collectFromMap("port_forward", state.tunnels);
  collectFromMap("history", state.history);

  return dirty;
}

function markDirtyEntriesSynced(
  pushedMeta: Array<{ id: string; itemType: SyncItemType; version: number }>,
  acceptedIds: string[]
): void {
  const accepted = new Set(acceptedIds);
  for (const meta of pushedMeta) {
    if (!accepted.has(meta.id)) continue;
    const map = getMapForType(meta.itemType);
    const entry = map?.get(meta.id);
    if (entry && entry.version === meta.version) {
      entry.dirty = false;
    }
  }
}

async function performSyncCycle(): Promise<SyncResult> {
  if (!state.unlocked || !state.syncEncKey) {
    throw new Error("Vault is locked.");
  }
  const encKey = state.syncEncKey;
  state.syncing = true;
  state.lastError = null;
  emitSyncStatus();

  try {
    let pushedCount = 0;
    let pulledCount = 0;
    let conflictsResolved = 0;
    let serverCursor = state.serverCursor;

    // 1. Push dirty items (with at most 1 bounded follow-up pass if a conflict kept local edit)
    for (let pass = 0; pass < 2; pass++) {
      const dirty = collectDirtyItems();
      if (dirty.length === 0) break;

      const pushItems: SyncPushItemWire[] = [];
      const pushedMeta: Array<{ id: string; itemType: SyncItemType; version: number }> = [];

      for (const rec of dirty) {
        const aad = utf8ToBytes(`${rec.itemType}:${rec.id}`);
        const { ciphertext, nonce } = encryptB64(
          encKey,
          utf8ToBytes(rec.plaintextJson),
          aad
        );
        pushedMeta.push({
          id: rec.id,
          itemType: rec.itemType,
          version: rec.version,
        });
        pushItems.push({
          id: rec.id,
          item_type: rec.itemType,
          ciphertext,
          nonce,
          version: rec.version,
          deleted: rec.deleted,
          updated_at: rec.updatedAt,
        });
      }

      const pushResp = await webApiRequest<{
        accepted: string[];
        conflicts: SyncItemWithCursorWire[];
        server_cursor: number;
      }>("POST", "/api/v1/sync/push", { items: pushItems });

      const accepted = pushResp.accepted ?? [];
      const passPushed = accepted.length;
      pushedCount += passPushed;
      markDirtyEntriesSynced(pushedMeta, accepted);

      let keptLocalDirty = false;
      for (const conflict of pushResp.conflicts ?? []) {
        const aad = utf8ToBytes(`${conflict.item_type}:${conflict.id}`);
        const plaintext = conflict.ciphertext
          ? bytesToUtf8(decryptB64(encKey, conflict.nonce, conflict.ciphertext, aad))
          : null;
        if (
          applyRemoteItem(
            conflict.item_type,
            conflict.id,
            plaintext,
            conflict.version,
            conflict.deleted,
            conflict.updated_at,
            true
          )
        ) {
          conflictsResolved += 1;
        } else {
          keptLocalDirty = true;
        }
      }

      if (
        (pushResp.conflicts?.length ?? 0) === 0 &&
        pushResp.server_cursor === serverCursor + passPushed
      ) {
        serverCursor = pushResp.server_cursor;
      }

      if (!keptLocalDirty || pass === 1) {
        break;
      }
    }

    // 2. Pull remote items since serverCursor
    while (true) {
      const pullResp = await webApiRequest<{
        items: SyncItemWithCursorWire[];
        server_cursor: number;
        has_more: boolean;
      }>("GET", `/api/v1/sync/pull?since=${serverCursor}&limit=200`);

      for (const item of pullResp.items ?? []) {
        const aad = utf8ToBytes(`${item.item_type}:${item.id}`);
        const plaintext = item.ciphertext
          ? bytesToUtf8(decryptB64(encKey, item.nonce, item.ciphertext, aad))
          : null;
        if (
          applyRemoteItem(
            item.item_type,
            item.id,
            plaintext,
            item.version,
            item.deleted,
            item.updated_at,
            false
          )
        ) {
          pulledCount += 1;
        }
      }

      if (pullResp.server_cursor > serverCursor) {
        serverCursor = pullResp.server_cursor;
      }
      if (!pullResp.has_more) {
        break;
      }
    }

    const syncedAt = nowIso();
    state.serverCursor = serverCursor;
    state.lastSyncedAt = syncedAt;
    state.syncing = false;
    state.offline = false;
    state.offlineReason = null;
    state.lastError = null;
    persistOfflineVaultSnapshot();

    const result: SyncResult = {
      pushed: pushedCount,
      pulled: pulledCount,
      conflictsResolved,
      serverCursor,
      syncedAt,
    };
    emitSyncStatus();
    emitWebEvent<SyncUpdatedEvent>("sync:updated", result);
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.syncing = false;
    state.offline = true;
    state.offlineReason = classifyOfflineReason(msg, null, isBrowserOnline());
    state.lastError = msg;
    persistOfflineVaultSnapshot();
    emitSyncStatus();
    throw err;
  }
}

function enqueueSync<T>(fn: () => Promise<T>): Promise<T> {
  const next = syncQueue.then(fn, fn);
  syncQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

// ============================================================================
// Vault & Auth Public API
// ============================================================================

export async function webVaultStatus(): Promise<VaultStatus> {
  const persisted = readPersistedWebSession();
  const exp = state.sessionExpiresAt ?? persisted?.sessionExpiresAt ?? null;
  const validSession = Boolean(
    persisted &&
      (!exp || Number.isNaN(Date.parse(exp)) || Date.parse(exp) > Date.now())
  );
  return {
    initialized: (state.unlocked || validSession) && !state.reloginRequired,
    unlocked: state.unlocked,
    savedServerUrl: getOriginUrl(),
    lockTimeoutMinutes: getLockTimeoutMinutes(),
    reloginRequired: state.reloginRequired,
    reloginReason: state.reloginReason,
    sessionExpiresAt: exp,
  };
}

export async function webVaultTouchActivity(): Promise<void> {
  const persisted = readPersistedWebSession();
  if (!persisted) return;
  persisted.lastActivityAt = nowIso();
  writePersistedWebSession(persisted);
}

export async function webVaultSetLockTimeout(
  minutes: number | null
): Promise<VaultStatus> {
  const normalized =
    minutes === null || minutes === undefined
      ? null
      : minutes <= 0
      ? 0
      : Math.floor(minutes);
  saveLockTimeoutMinutes(normalized);
  const persisted = readPersistedWebSession();
  if (persisted) {
    if (normalized === 0) {
      clearWrapKeyCookie();
      persisted.wrappedSyncKey = null;
    } else if (state.unlocked && state.syncEncKey) {
      persisted.wrappedSyncKey = wrapSyncKeyForReload(
        state.syncEncKey,
        persisted.sessionExpiresAt
      );
    }
    persisted.lastActivityAt = nowIso();
    writePersistedWebSession(persisted);
  }
  return webVaultStatus();
}

export async function webVaultLock(): Promise<VaultStatus> {
  const persisted = readPersistedWebSession();
  if (persisted) {
    clearWrapKeyCookie();
    persisted.wrappedSyncKey = null;
    writePersistedWebSession(persisted);
  }
  clearSessionData();
  return webVaultStatus();
}

async function restoreWebSessionAndSyncInBackground(
  persisted: PersistedWebSession,
  hasOfflineCache: boolean
): Promise<void> {
  if (!state.unlocked) return;
  const activeKey = state.syncEncKey;
  let refResp: Response | null = null;
  let refreshErrMsg: string | null = null;
  let refreshStatus: number | null = null;
  try {
    refResp = await fetchWithTimeout("/api/v1/auth/refresh", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!refResp.ok) {
      refreshStatus = refResp.status;
      refreshErrMsg = await parseErrorMessage(refResp, "Session restore");
    }
  } catch (err) {
    refreshErrMsg =
      err instanceof Error ? err.message : "Failed to reach Portus server.";
  }

  // Bail out if user locked or switched accounts while refresh was in flight.
  if (!state.unlocked || state.syncEncKey !== activeKey) return;

  if (!refResp || !refResp.ok) {
    const reason = classifyOfflineReason(
      refreshErrMsg,
      refreshStatus,
      isBrowserOnline()
    );
    const degradedMsg =
      reason === "auth_failed"
        ? "This device session was revoked or expired. Working offline with cached data — sign in again to sync."
        : refreshErrMsg || "Server unreachable. Working offline with cached data.";
    if (!hasOfflineCache && reason === "auth_failed") {
      forceWebRelogin(
        "This device session was revoked or expired. Please sign in with your email and master password."
      );
      return;
    }
    enterWebOfflineMode(reason, degradedMsg, true);
    return;
  }

  const refData = (await refResp.json()) as RefreshResponseWire;
  if (!state.unlocked || state.syncEncKey !== activeKey) return;
  const sessionExp = refData.session_expires_at || persisted.sessionExpiresAt;

  state.accessToken = refData.access_token;
  state.refreshToken = refData.refresh_token;
  state.tokenExpiresAtMs = Date.now() + Math.max(30, refData.expires_in) * 1000;
  state.sessionExpiresAt = sessionExp;
  state.offline = false;
  state.offlineReason = null;
  state.lastError = null;

  persisted.sessionExpiresAt = sessionExp;
  persisted.lastActivityAt = nowIso();
  writePersistedWebSession(persisted);
  emitSyncStatus();

  await webSyncRefreshProfile().catch(() => {});
  if (state.unlocked && state.accessToken && state.syncEncKey === activeKey) {
    await webSyncNow().catch(() => {});
    void startSyncWs();
  }
}

export async function webVaultTryAutoUnlock(): Promise<VaultStatus> {
  const persisted = readPersistedWebSession();
  const activeExp = state.sessionExpiresAt ?? persisted?.sessionExpiresAt ?? null;
  if (activeExp) {
    const activeExpMs = Date.parse(activeExp);
    if (Number.isFinite(activeExpMs) && activeExpMs <= Date.now()) {
      forceWebRelogin("Your 7-day web session has expired. Please sign in again.");
      return webVaultStatus();
    }
  }
  if (state.unlocked) {
    await webVaultTouchActivity();
    return webVaultStatus();
  }
  if (!persisted) {
    return webVaultStatus();
  }
  const expMs = Date.parse(persisted.sessionExpiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    forceWebRelogin("Your 7-day web session has expired. Please sign in again.");
    return webVaultStatus();
  }

  const timeout = getLockTimeoutMinutes();
  if (timeout === 0) {
    clearWrapKeyCookie();
    persisted.wrappedSyncKey = null;
    writePersistedWebSession(persisted);
    return webVaultStatus();
  }
  if (typeof timeout === "number" && timeout > 0) {
    const lastMs = Date.parse(persisted.lastActivityAt);
    if (!Number.isFinite(lastMs) || Date.now() - lastMs >= timeout * 60_000) {
      clearWrapKeyCookie();
      persisted.wrappedSyncKey = null;
      writePersistedWebSession(persisted);
      return webVaultStatus();
    }
  }

  const wkB64 = getCookie(WEB_WK_COOKIE);
  const wrapped = persisted.wrappedSyncKey;
  if (!wkB64 || !wrapped) {
    return webVaultStatus();
  }

  let syncEncKey: Uint8Array;
  try {
    const wk = base64ToBytes(wkB64);
    if (wk.length !== 32) {
      throw new Error("Invalid wrap key length");
    }
    syncEncKey = decryptB64(
      wk,
      wrapped.nonceB64,
      wrapped.ciphertextB64,
      utf8ToBytes(WEB_WRAP_AAD)
    );
    wk.fill(0);
  } catch {
    clearWrapKeyCookie();
    persisted.wrappedSyncKey = null;
    writePersistedWebSession(persisted);
    return webVaultStatus();
  }

  clearSessionData();
  state.unlocked = true;
  state.reloginRequired = false;
  state.reloginReason = null;
  state.email = persisted.email;
  state.userId = persisted.userId;
  state.deviceId = persisted.deviceId;
  state.deviceName = persisted.deviceName;
  state.role = persisted.role;
  state.displayName = persisted.displayName;
  state.mustChangePassword = Boolean(persisted.mustChangePassword);
  state.sessionExpiresAt = persisted.sessionExpiresAt;
  state.kdfSalt = persisted.kdfSalt;
  state.kdfParams = persisted.kdfParams;
  state.syncEncKey = syncEncKey;

  const hasOfflineCache = hydrateOfflineVaultSnapshot(syncEncKey);

  // Offline-first startup: when encrypted local cache exists, unlock immediately
  // and refresh auth token + incremental sync asynchronously in the background.
  if (hasOfflineCache) {
    persisted.lastActivityAt = nowIso();
    writePersistedWebSession(persisted);
    emitSyncStatus();
    void restoreWebSessionAndSyncInBackground(persisted, true);
    return webVaultStatus();
  }

  await restoreWebSessionAndSyncInBackground(persisted, false);
  return webVaultStatus();
}

export async function webVaultUnlock(masterPassword: string): Promise<VaultStatus> {
  const persisted = readPersistedWebSession();
  if (!persisted || state.reloginRequired) {
    throw new Error("Please sign in with your email and master password.");
  }
  const expMs = Date.parse(persisted.sessionExpiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    forceWebRelogin("Your 7-day web session has expired. Please sign in again.");
    throw new Error("Your 7-day web session has expired. Please sign in again.");
  }

  const keys = await deriveVaultKeysAsync(
    masterPassword,
    base64ToBytes(persisted.kdfSalt),
    persisted.kdfParams
  );
  try {
    const pt = bytesToUtf8(
      decryptB64(
        keys.syncEncKey,
        persisted.canaryNonce,
        persisted.canaryCiphertext,
        utf8ToBytes(WEB_CANARY_AAD)
      )
    );
    if (pt !== WEB_CANARY_PLAINTEXT) {
      throw new Error("Canary mismatch");
    }
  } catch {
    keys.syncEncKey.fill(0);
    keys.masterKey.fill(0);
    keys.authVerifier.fill(0);
    throw new Error("Invalid master password.");
  }

  clearSessionData();
  state.unlocked = true;
  state.reloginRequired = false;
  state.reloginReason = null;
  state.email = persisted.email;
  state.userId = persisted.userId;
  state.deviceId = persisted.deviceId;
  state.deviceName = persisted.deviceName;
  state.role = persisted.role;
  state.displayName = persisted.displayName;
  state.mustChangePassword = Boolean(persisted.mustChangePassword);
  state.sessionExpiresAt = persisted.sessionExpiresAt;
  state.kdfSalt = persisted.kdfSalt;
  state.kdfParams = persisted.kdfParams;
  state.syncEncKey = keys.syncEncKey;

  const hasOfflineCache = hydrateOfflineVaultSnapshot(keys.syncEncKey);

  persisted.lastActivityAt = nowIso();
  persisted.wrappedSyncKey = wrapSyncKeyForReload(
    keys.syncEncKey,
    persisted.sessionExpiresAt
  );
  writePersistedWebSession(persisted);

  // Offline-first unlock: return immediately from cached vault and sync in background.
  if (hasOfflineCache) {
    emitSyncStatus();
    void restoreWebSessionAndSyncInBackground(persisted, true);
    return webVaultStatus();
  }

  await restoreWebSessionAndSyncInBackground(persisted, false);
  if (state.reloginRequired) {
    throw new Error(
      state.reloginReason || "This device session was revoked or expired."
    );
  }
  return webVaultStatus();
}

export async function webSyncCheckHealth(serverUrl = ""): Promise<ServerHealth> {
  const base = serverUrl.trim().replace(/\/+$/, "");
  const target = base ? `${base}/health` : "/health";
  const resp = await fetch(target);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "Health check"));
  }
  const data = (await resp.json()) as { status: string; db: string };
  if (data.status.toLowerCase() !== "ok") {
    throw new Error(`Server health check returned status '${data.status}'`);
  }
  return {
    status: data.status,
    db: data.db,
    serverUrl: base || getOriginUrl(),
  };
}

export async function webSyncLogin(
  email: string,
  masterPassword: string,
  deviceName = ""
): Promise<SyncStatus> {
  const normEmail = email.trim().toLowerCase();
  if (!normEmail || !masterPassword) {
    throw new Error("Email and master password are required.");
  }
  const devName = deviceName.trim() || defaultDeviceName();

  // 1. Fetch KDF params
  const kdfResp = await fetch("/api/v1/auth/kdf-params", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: normEmail }),
  });
  if (!kdfResp.ok) {
    throw new Error(await parseErrorMessage(kdfResp, "Fetch KDF parameters"));
  }
  const kdf = (await kdfResp.json()) as KdfParamsResponseWire;
  const saltBytes = base64ToBytes(kdf.kdf_salt);

  // 2. Derive keys locally (pure TS Argon2id + HKDF)
  const keys = await deriveVaultKeysAsync(masterPassword, saltBytes, kdf.kdf_params);

  // 3. Authenticate with server using authVerifierB64
  const loginResp = await fetch("/api/v1/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: normEmail,
      auth_verifier: keys.authVerifierB64,
      device_name: devName,
      platform: "web",
      os_version:
        typeof navigator !== "undefined" ? navigator.platform || "browser" : "browser",
      app_version: APP_VERSION,
    }),
  });
  if (!loginResp.ok) {
    throw new Error(await parseErrorMessage(loginResp, "Sign in"));
  }
  const auth = (await loginResp.json()) as AuthResponseWire;

  const preserveSameUserOffline =
    state.unlocked &&
    Boolean(state.email) &&
    state.email!.toLowerCase() === (auth.email || normEmail).toLowerCase();
  const savedHosts = preserveSameUserOffline ? new Map(state.hosts) : null;
  const savedGroups = preserveSameUserOffline ? new Map(state.groups) : null;
  const savedKeys = preserveSameUserOffline ? new Map(state.keys) : null;
  const savedSnippets = preserveSameUserOffline ? new Map(state.snippets) : null;
  const savedTunnels = preserveSameUserOffline ? new Map(state.tunnels) : null;
  const savedHistory = preserveSameUserOffline ? new Map(state.history) : null;
  const savedCursor = preserveSameUserOffline ? state.serverCursor : 0;

  clearSessionData();

  if (preserveSameUserOffline) {
    if (savedHosts) state.hosts = savedHosts;
    if (savedGroups) state.groups = savedGroups;
    if (savedKeys) state.keys = savedKeys;
    if (savedSnippets) state.snippets = savedSnippets;
    if (savedTunnels) state.tunnels = savedTunnels;
    if (savedHistory) state.history = savedHistory;
    state.serverCursor = savedCursor;
  }

  const kdfSalt = auth.kdf_salt || kdf.kdf_salt;
  const kdfParams = auth.kdf_params || kdf.kdf_params;
  const sessionExpiresAt =
    auth.session_expires_at || new Date(Date.now() + SEVEN_DAYS_MS).toISOString();

  state.unlocked = true;
  state.reloginRequired = false;
  state.reloginReason = null;
  state.offline = false;
  state.offlineReason = null;
  state.lastError = null;
  state.email = auth.email || normEmail;
  state.userId = auth.user_id;
  state.deviceId = auth.device_id;
  state.deviceName = devName;
  state.role = auth.role || "user";
  state.displayName = auth.display_name ?? "";
  state.mustChangePassword = Boolean(auth.must_change_password);
  state.accessToken = auth.access_token;
  state.refreshToken = auth.refresh_token;
  state.tokenExpiresAtMs = Date.now() + Math.max(30, auth.expires_in) * 1000;
  state.sessionExpiresAt = sessionExpiresAt;
  state.kdfSalt = kdfSalt;
  state.kdfParams = kdfParams;
  state.syncEncKey = keys.syncEncKey;

  if (!preserveSameUserOffline) {
    hydrateOfflineVaultSnapshot(keys.syncEncKey);
  }

  const canary = encryptB64(
    keys.syncEncKey,
    utf8ToBytes(WEB_CANARY_PLAINTEXT),
    utf8ToBytes(WEB_CANARY_AAD)
  );
  writePersistedWebSession({
    email: state.email,
    userId: state.userId,
    deviceId: state.deviceId,
    deviceName: devName,
    role: state.role,
    displayName: state.displayName,
    mustChangePassword: state.mustChangePassword,
    kdfSalt,
    kdfParams,
    canaryNonce: canary.nonce,
    canaryCiphertext: canary.ciphertext,
    sessionExpiresAt,
    lastActivityAt: nowIso(),
    wrappedSyncKey: wrapSyncKeyForReload(keys.syncEncKey, sessionExpiresAt),
  });

  // 4. Pull & decrypt encrypted vault (merging any preserved dirty items)
  await webSyncNow();

  // 5. Connect Sync WebSocket
  void startSyncWs();

  return webSyncStatus();
}

export async function webSyncLogout(): Promise<SyncStatus> {
  const token = state.accessToken;
  await fetch("/api/v1/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  }).catch(() => {});
  clearEncryptedOfflineVault(getOfflineStorage());
  clearPersistedWebSession();
  clearSessionData();
  state.reloginRequired = false;
  state.reloginReason = null;
  return webSyncStatus();
}

export async function webSyncNow(): Promise<SyncResult> {
  return enqueueSync(() => performSyncCycle());
}

async function persistAndTrySync(): Promise<void> {
  persistOfflineVaultSnapshot();
  emitSyncStatus();
  if (!state.accessToken) {
    return;
  }
  void webSyncNow().catch(() => {
    // Kept dirty locally in encrypted offline cache; will resync on reconnect.
  });
}

export async function webSyncStatus(): Promise<SyncStatus> {
  return buildSyncStatusSnapshot();
}

export async function webSyncRefreshProfile(): Promise<SyncStatus> {
  if (!state.unlocked || !state.accessToken) {
    return webSyncStatus();
  }
  const me = await webApiRequest<{
    email?: string;
    display_name?: string;
    role?: string;
    must_change_password?: boolean;
  }>("GET", "/api/v1/auth/me");
  if (me) {
    if (me.role) state.role = me.role;
    if (typeof me.display_name === "string") state.displayName = me.display_name;
    if (typeof me.must_change_password === "boolean") {
      state.mustChangePassword = me.must_change_password;
    }
    const persisted = readPersistedWebSession();
    if (persisted) {
      if (me.role) persisted.role = me.role;
      if (typeof me.display_name === "string") {
        persisted.displayName = me.display_name;
      }
      if (typeof me.must_change_password === "boolean") {
        persisted.mustChangePassword = me.must_change_password;
      }
      writePersistedWebSession(persisted);
    }
  }
  return webSyncStatus();
}

export async function webSyncListDevices(): Promise<SyncDevice[]> {
  const resp = await webApiRequest<{ devices: ServerDeviceWire[] }>(
    "GET",
    "/api/v1/devices"
  );
  return (resp.devices ?? []).map((d) => ({
    id: d.id,
    name: d.name,
    platform: d.platform,
    osVersion: d.os_version,
    appVersion: d.app_version,
    lastSeenAt: d.last_seen_at,
    createdAt: d.created_at,
    revoked: d.revoked,
    isCurrent: d.is_current,
  }));
}

export async function webSyncRevokeDevice(deviceId: string): Promise<void> {
  await webApiRequest<null>(
    "DELETE",
    `/api/v1/devices/${encodeURIComponent(deviceId)}`
  );
}

export async function webSyncDeleteDevice(deviceId: string): Promise<void> {
  await webApiRequest<null>(
    "DELETE",
    `/api/v1/devices/${encodeURIComponent(deviceId)}/permanent`
  );
}

export async function webAuthChangePassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  if (!state.unlocked || !state.email || !state.kdfSalt || !state.kdfParams) {
    throw new Error("You must be signed in to change your master password.");
  }
  if (!currentPassword || !newPassword) {
    throw new Error("Current password and new password are required.");
  }
  if (newPassword.length < 8) {
    throw new Error("New master password must be at least 8 characters.");
  }

  // Ensure local state is up to date with server before rotating key.
  await webSyncNow();

  const currentKeys = await deriveVaultKeysAsync(
    currentPassword,
    base64ToBytes(state.kdfSalt),
    state.kdfParams
  );

  const newSaltBytes = randomBytes(16);
  const newKdfSalt = bytesToBase64(newSaltBytes);
  const newKdfParams: KdfParams = { ...DEFAULT_KDF_PARAMS };
  const newKeys = await deriveVaultKeysAsync(newPassword, newSaltBytes, newKdfParams);

  const items: SyncPushItemWire[] = [];
  const collectForReencrypt = <T>(
    itemType: SyncItemType,
    map: Map<string, SyncEntry<T>>
  ) => {
    for (const [id, entry] of map.entries()) {
      const nextVersion = entry.version + 1;
      const aad = utf8ToBytes(`${itemType}:${id}`);
      const { ciphertext, nonce } = encryptB64(
        newKeys.syncEncKey,
        utf8ToBytes(JSON.stringify(entry.entity)),
        aad
      );
      items.push({
        id,
        item_type: itemType,
        ciphertext,
        nonce,
        version: nextVersion,
        deleted: entry.deleted,
        updated_at: entry.updatedAt,
      });
    }
  };

  collectForReencrypt("host", state.hosts);
  collectForReencrypt("group", state.groups);
  collectForReencrypt("key", state.keys);
  collectForReencrypt("snippet", state.snippets);
  collectForReencrypt("port_forward", state.tunnels);
  collectForReencrypt("history", state.history);

  const resp = await webApiRequest<{
    sync_cursor?: number;
    must_change_password?: boolean;
  } | null>("POST", "/api/v1/auth/change-password", {
    current_auth_verifier: currentKeys.authVerifierB64,
    new_auth_verifier: newKeys.authVerifierB64,
    new_kdf_salt: newKdfSalt,
    new_kdf_params: newKdfParams,
    items,
  });

  if (state.syncEncKey) {
    state.syncEncKey.fill(0);
  }
  state.syncEncKey = newKeys.syncEncKey;
  state.kdfSalt = newKdfSalt;
  state.kdfParams = newKdfParams;
  state.mustChangePassword = Boolean(resp?.must_change_password ?? false);
  if (resp && typeof resp.sync_cursor === "number") {
    state.serverCursor = resp.sync_cursor;
  }

  for (const map of [
    state.hosts,
    state.groups,
    state.keys,
    state.snippets,
    state.tunnels,
    state.history,
  ]) {
    for (const entry of map.values()) {
      entry.version += 1;
      entry.dirty = false;
    }
  }

  const persisted = readPersistedWebSession();
  if (persisted) {
    const canary = encryptB64(
      newKeys.syncEncKey,
      utf8ToBytes(WEB_CANARY_PLAINTEXT),
      utf8ToBytes(WEB_CANARY_AAD)
    );
    persisted.kdfSalt = newKdfSalt;
    persisted.kdfParams = newKdfParams;
    persisted.mustChangePassword = state.mustChangePassword;
    persisted.canaryNonce = canary.nonce;
    persisted.canaryCiphertext = canary.ciphertext;
    persisted.lastActivityAt = nowIso();
    persisted.wrappedSyncKey = wrapSyncKeyForReload(
      newKeys.syncEncKey,
      persisted.sessionExpiresAt
    );
    writePersistedWebSession(persisted);
  }
}

export { deriveNewUserKdfCredentials };

// ============================================================================
// Encrypted Vault CRUD (Hosts, Groups, Keys, Snippets, Tunnels, Settings)
// ============================================================================

function requireUnlocked(): void {
  if (!state.unlocked || !state.syncEncKey) {
    throw new Error("Vault is locked. Please sign in.");
  }
}

function cloneEntryMap<T>(
  source: Map<string, SyncEntry<T>>
): Map<string, SyncEntry<T>> {
  const copy = new Map<string, SyncEntry<T>>();
  for (const [k, v] of source.entries()) {
    copy.set(k, {
      ...v,
      entity: structuredClone(v.entity),
    });
  }
  return copy;
}

export async function webVaultImportAtomic(
  bundle: VaultImportBundle
): Promise<VaultImportReport> {
  requireUnlocked();
  const prevGroups = cloneEntryMap(state.groups);
  const prevHosts = cloneEntryMap(state.hosts);
  const prevKeys = cloneEntryMap(state.keys);
  const prevSnippets = cloneEntryMap(state.snippets);
  const prevTunnels = cloneEntryMap(state.tunnels);
  const prevSettings = readDeviceSettings(getOfflineStorage(), DEFAULT_APP_SETTINGS);
  const now = nowIso();

  try {
    let groupsWritten = 0;
    for (const group of bundle.groups ?? []) {
      if (!group.name?.trim()) {
        throw new Error("Import group name cannot be empty.");
      }
      const id = group.id?.trim() || randomUuid();
      const existing = state.groups.get(id);
      const saved: HostGroup = {
        ...group,
        id,
        createdAt: group.createdAt || existing?.entity.createdAt || now,
        updatedAt: now,
      };
      state.groups.set(id, {
        entity: saved,
        version: (existing?.version ?? 0) + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
      groupsWritten += 1;
    }

    let keysWritten = 0;
    for (const key of bundle.keys ?? []) {
      if (!key.name?.trim() || !key.privateKey?.trim()) {
        throw new Error("Import SSH key is missing name or private key.");
      }
      const id = key.id?.trim() || randomUuid();
      const existing = state.keys.get(id);
      const saved: SshKey = {
        ...key,
        id,
        createdAt: key.createdAt || existing?.entity.createdAt || now,
        updatedAt: now,
      };
      state.keys.set(id, {
        entity: saved,
        version: (existing?.version ?? 0) + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
      keysWritten += 1;
    }

    let hostsWritten = 0;
    for (const host of bundle.hosts ?? []) {
      if (!host.name?.trim() || !host.hostname?.trim()) {
        throw new Error("Import host is missing name or hostname.");
      }
      if (!Number.isInteger(host.port) || host.port < 1 || host.port > 65535) {
        throw new Error(`Import host '${host.name}' has invalid port ${host.port}.`);
      }
      const id = host.id?.trim() || randomUuid();
      const existing = state.hosts.get(id);
      const saved: Host = {
        ...host,
        id,
        tags: Array.isArray(host.tags) ? [...host.tags] : [],
        protocol: host.protocol || "ssh",
        authType: host.authType || "password",
        proxyType: host.proxyType || "none",
        icon: host.icon ?? null,
        createdAt: host.createdAt || existing?.entity.createdAt || now,
        updatedAt: now,
      };
      state.hosts.set(id, {
        entity: saved,
        version: (existing?.version ?? 0) + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
      hostsWritten += 1;
    }

    let snippetsWritten = 0;
    for (const snippet of bundle.snippets ?? []) {
      if (!snippet.name?.trim() || !snippet.command?.trim()) {
        throw new Error("Import snippet is missing name or command.");
      }
      const id = snippet.id?.trim() || randomUuid();
      const existing = state.snippets.get(id);
      const saved: Snippet = {
        ...snippet,
        id,
        groupName: snippet.groupName?.trim() || "General",
        variables: Array.isArray(snippet.variables) ? [...snippet.variables] : [],
        createdAt: snippet.createdAt || existing?.entity.createdAt || now,
        updatedAt: now,
      };
      state.snippets.set(id, {
        entity: saved,
        version: (existing?.version ?? 0) + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
      snippetsWritten += 1;
    }

    let tunnelsWritten = 0;
    for (const rule of bundle.tunnels ?? []) {
      if (
        !rule.name?.trim() ||
        !Number.isInteger(rule.bindPort) ||
        rule.bindPort < 1 ||
        rule.bindPort > 65535
      ) {
        throw new Error(
          `Import port forward rule '${rule.name ?? ""}' has invalid name or bind port.`
        );
      }
      const id = rule.id?.trim() || randomUuid();
      const existing = state.tunnels.get(id);
      const saved: PortForwardRule = {
        ...rule,
        id,
        bindAddress: rule.bindAddress?.trim() || "127.0.0.1",
        createdAt: rule.createdAt || existing?.entity.createdAt || now,
        updatedAt: now,
      };
      state.tunnels.set(id, {
        entity: saved,
        version: (existing?.version ?? 0) + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
      tunnelsWritten += 1;
    }

    let settingsApplied = false;
    if (bundle.settings) {
      writeDeviceSettings(getOfflineStorage(), {
        ...prevSettings,
        ...bundle.settings,
      });
      settingsApplied = true;
    }

    await persistAndTrySync();

    return {
      groupsWritten,
      hostsWritten,
      keysWritten,
      snippetsWritten,
      tunnelsWritten,
      settingsApplied,
    };
  } catch (err) {
    // Full atomic rollback on failure.
    state.groups = prevGroups;
    state.hosts = prevHosts;
    state.keys = prevKeys;
    state.snippets = prevSnippets;
    state.tunnels = prevTunnels;
    writeDeviceSettings(getOfflineStorage(), prevSettings);
    persistOfflineVaultSnapshot();
    emitSyncStatus();
    throw err;
  }
}

export async function webHostList(): Promise<Host[]> {
  requireUnlocked();
  return Array.from(state.hosts.values())
    .filter((e) => !e.deleted)
    .map((e) => e.entity)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export async function webHostSave(host: Host): Promise<Host> {
  requireUnlocked();
  const now = nowIso();
  const id = host.id.trim() || randomUuid();
  const existing = state.hosts.get(id);
  const saved: Host = {
    ...host,
    id,
    port: host.port || 22,
    protocol: host.protocol || "ssh",
    authType: host.authType || "password",
    proxyType: host.proxyType || "none",
    icon: host.icon ?? null,
    createdAt: host.createdAt || existing?.entity.createdAt || now,
    updatedAt: now,
  };
  state.hosts.set(id, {
    entity: saved,
    version: (existing?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
  return saved;
}

export async function webHostDelete(id: string): Promise<void> {
  requireUnlocked();
  const existing = state.hosts.get(id);
  if (!existing) {
    throw new Error(`Host '${id}' not found.`);
  }
  const now = nowIso();
  state.hosts.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
}

export async function webGroupList(): Promise<HostGroup[]> {
  requireUnlocked();
  return Array.from(state.groups.values())
    .filter((e) => !e.deleted)
    .map((e) => e.entity)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function webGroupSave(group: HostGroup): Promise<HostGroup> {
  requireUnlocked();
  const now = nowIso();
  const id = group.id.trim() || randomUuid();
  const existing = state.groups.get(id);
  const saved: HostGroup = {
    ...group,
    id,
    createdAt: group.createdAt || existing?.entity.createdAt || now,
    updatedAt: now,
  };
  state.groups.set(id, {
    entity: saved,
    version: (existing?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
  return saved;
}

export async function webGroupDelete(id: string): Promise<void> {
  requireUnlocked();
  const existing = state.groups.get(id);
  if (!existing) {
    throw new Error(`Group '${id}' not found.`);
  }
  const now = nowIso();
  state.groups.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  for (const [hid, hentry] of state.hosts.entries()) {
    if (!hentry.deleted && hentry.entity.groupId === id) {
      state.hosts.set(hid, {
        entity: { ...hentry.entity, groupId: null, updatedAt: now },
        version: hentry.version + 1,
        deleted: false,
        updatedAt: now,
        dirty: true,
      });
    }
  }
  await persistAndTrySync();
}

export async function webHistoryList(
  limit = MAX_CONNECTION_HISTORY_ITEMS
): Promise<ConnectionHistory[]> {
  const clamped = Math.min(MAX_CONNECTION_HISTORY_ITEMS, Math.max(1, limit));
  return Array.from(state.history.values())
    .filter((entry) => !entry.deleted)
    .map((entry) => entry.entity)
    .sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))
    .slice(0, clamped);
}

export async function webHistoryDelete(id: string): Promise<void> {
  const existing = state.history.get(id);
  if (!existing || existing.deleted) return;
  const now = nowIso();
  state.history.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
}

export async function webHistoryClear(): Promise<void> {
  const now = nowIso();
  let changed = false;
  for (const [id, entry] of state.history.entries()) {
    if (entry.deleted) continue;
    state.history.set(id, {
      entity: { ...entry.entity, updatedAt: now },
      version: entry.version + 1,
      deleted: true,
      updatedAt: now,
      dirty: true,
    });
    changed = true;
  }
  if (changed) {
    await persistAndTrySync();
  }
}

// ============================================================================
// Client-side ~/.ssh/config Parser & Exporter (mirrors storage/ssh_config.rs)
// ============================================================================

interface RawSshBlock {
  patterns: string[];
  hostname?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  certificateFile?: string;
  proxyJump?: string;
  proxyCommand?: string;
  forwardAgent?: boolean;
  serverAliveInterval?: number;
}

function splitDirective(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  let cleaned = "";
  let inQuotes = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cleaned += ch;
    } else if (ch === "#" && !inQuotes) {
      break;
    } else {
      cleaned += ch;
    }
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;

  const stripQuotes = (v: string) => {
    const t = v.trim();
    return t.replace(/^"+|"+$/g, "");
  };

  const eqIdx = cleaned.indexOf("=");
  if (eqIdx > 0) {
    const key = cleaned.slice(0, eqIdx).trim().toLowerCase();
    const val = stripQuotes(cleaned.slice(eqIdx + 1));
    if (key) return [key, val];
  }

  const wsMatch = cleaned.match(/^(\S+)\s+(.+)$/);
  if (!wsMatch) return null;
  return [wsMatch[1].trim().toLowerCase(), stripQuotes(wsMatch[2])];
}

function parseProxyCommand(cmd: string): {
  proxyType: "none" | "http" | "socks5";
  proxyHost: string | null;
  proxyPort: number | null;
} {
  const tokens = cmd.trim().split(/\s+/);
  let proxyType: "none" | "http" | "socks5" = "none";
  let proxyHost: string | null = null;
  let proxyPort: number | null = null;

  const parseHostPort = (addr: string) => {
    const idx = addr.lastIndexOf(":");
    if (idx <= 0) return;
    const h = addr.slice(0, idx).replace(/^\[|\]$/g, "");
    const p = Number(addr.slice(idx + 1));
    if (h) proxyHost = h;
    if (Number.isInteger(p) && p > 0 && p <= 65535) proxyPort = p;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "-X" && tokens[i + 1]) {
      const kind = tokens[i + 1].toLowerCase();
      if (kind === "5" || kind === "4") proxyType = "socks5";
      else if (kind === "connect") proxyType = "http";
    } else if (tok === "-x" && tokens[i + 1]) {
      parseHostPort(tokens[i + 1]);
    } else if (tok === "-S" && tokens[i + 1]) {
      proxyType = "socks5";
      parseHostPort(tokens[i + 1]);
    } else if (tok === "-H" && tokens[i + 1]) {
      proxyType = "http";
      parseHostPort(tokens[i + 1]);
    }
  }

  if (proxyType === "none" || !proxyHost) {
    return { proxyType: "none", proxyHost: null, proxyPort: null };
  }
  return { proxyType, proxyHost, proxyPort };
}

export async function webSshConfigImport(
  content: string
): Promise<SshConfigImportResult> {
  requireUnlocked();
  const existingKeys = await webKeyList();
  const existingHosts = await webHostList();

  const blocks: RawSshBlock[] = [];
  let current: RawSshBlock | null = null;
  const warnings: string[] = [];
  let inMatchBlock = false;

  const lines = content.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const dir = splitDirective(lines[lineIdx]);
    if (!dir) continue;
    const [key, val] = dir;

    if (key === "match") {
      if (current) {
        blocks.push(current);
        current = null;
      }
      inMatchBlock = true;
      warnings.push(
        `Line ${lineIdx + 1}: skipped unsupported 'Match ${val}' conditional block.`
      );
      continue;
    }

    if (key === "host") {
      inMatchBlock = false;
      if (current) {
        blocks.push(current);
      }
      current = { patterns: val.split(/\s+/).filter(Boolean) };
      continue;
    }

    if (inMatchBlock || !current) continue;

    switch (key) {
      case "hostname":
        current.hostname = val;
        break;
      case "user":
        current.user = val;
        break;
      case "port": {
        const p = Number(val);
        if (Number.isInteger(p) && p >= 1 && p <= 65535) {
          current.port = p;
        } else {
          warnings.push(`Line ${lineIdx + 1}: invalid Port '${val}'`);
        }
        break;
      }
      case "identityfile":
        current.identityFile = val;
        break;
      case "certificatefile":
        current.certificateFile = val;
        break;
      case "proxyjump":
        current.proxyJump = val;
        break;
      case "proxycommand":
        current.proxyCommand = val;
        break;
      case "forwardagent":
        current.forwardAgent = val.toLowerCase() === "yes";
        break;
      case "serveraliveinterval": {
        const s = Number(val);
        if (Number.isFinite(s) && s >= 0) current.serverAliveInterval = Math.floor(s);
        break;
      }
    }
  }
  if (current) blocks.push(current);

  const now = nowIso();
  const pendingJumps: Array<{ idx: number; alias: string }> = [];
  const hosts: Host[] = [];

  for (const blk of blocks) {
    const concrete = blk.patterns.filter(
      (p) => !p.includes("*") && !p.includes("?") && !p.startsWith("!")
    );
    if (concrete.length === 0) continue;

    const alias = concrete[0];
    const hostname = blk.hostname || alias;
    const username = blk.user || "root";
    const port = blk.port ?? 22;

    const { proxyType, proxyHost, proxyPort } = blk.proxyCommand
      ? parseProxyCommand(blk.proxyCommand)
      : { proxyType: "none" as const, proxyHost: null, proxyPort: null };

    let matchedKeyId: string | null = null;
    if (blk.identityFile) {
      const idPath = blk.identityFile;
      const fileStem = idPath.split(/[\\/]/).filter(Boolean).pop() ?? "";
      const found = existingKeys.find(
        (k) => k.name === fileStem || k.name === idPath
      );
      if (found) {
        matchedKeyId = found.id;
      } else {
        warnings.push(
          `Host '${alias}': IdentityFile '${idPath}' not found in vault keychain; defaulting to agent auth.`
        );
      }
    }

    const authType =
      blk.certificateFile && matchedKeyId
        ? "certificate"
        : matchedKeyId
          ? "key"
          : "agent";

    const notesParts: string[] = [];
    if (blk.identityFile) notesParts.push(`IdentityFile: ${blk.identityFile}`);
    if (blk.certificateFile) {
      notesParts.push(`CertificateFile: ${blk.certificateFile}`);
    }

    const host: Host = {
      id: randomUuid(),
      name: alias,
      hostname,
      port,
      username,
      groupId: null,
      tags: ["imported"],
      pinned: false,
      protocol: "ssh",
      authType,
      password: null,
      keyId: matchedKeyId,
      certificate: null,
      jumpHostId: null,
      proxyType,
      proxyHost,
      proxyPort,
      proxyUsername: null,
      proxyPassword: null,
      agentForwarding: blk.forwardAgent ?? false,
      keepaliveIntervalSecs: blk.serverAliveInterval ?? 30,
      autoReconnect: true,
      notes: notesParts.length > 0 ? notesParts.join("\n") : null,
      icon: null,
      createdAt: now,
      updatedAt: now,
    };

    const idx = hosts.length;
    hosts.push(host);

    if (blk.proxyJump) {
      const primary = blk.proxyJump.split(",")[0]?.trim() ?? "";
      if (primary && primary.toLowerCase() !== "none") {
        pendingJumps.push({ idx, alias: primary });
      }
    }
  }

  for (const pending of pendingJumps) {
    const afterAt = pending.alias.split("@").pop() ?? pending.alias;
    const targetAlias = afterAt.split(":")[0] ?? pending.alias;
    const jumpHost =
      hosts.find((h) => h.name === targetAlias) ??
      existingHosts.find(
        (h) => h.name === targetAlias || h.hostname === targetAlias
      );
    if (jumpHost) {
      hosts[pending.idx].jumpHostId = jumpHost.id;
    } else {
      warnings.push(
        `Host '${hosts[pending.idx].name}': ProxyJump target '${pending.alias}' was not found among imported or existing hosts.`
      );
    }
  }

  if (hosts.length === 0 && warnings.length === 0) {
    warnings.push("No concrete Host entries found in SSH config.");
  }

  for (const h of hosts) {
    const existing = state.hosts.get(h.id);
    state.hosts.set(h.id, {
      entity: h,
      version: (existing?.version ?? 0) + 1,
      deleted: false,
      updatedAt: now,
      dirty: true,
    });
  }
  if (hosts.length > 0) {
    await persistAndTrySync();
  }

  return {
    importedCount: hosts.length,
    hosts,
    warnings,
  };
}

export async function webSshConfigExport(): Promise<string> {
  requireUnlocked();
  const hosts = await webHostList();
  const keys = await webKeyList();

  let out = "# Exported by Portus SSH Client\n\n";
  for (const host of hosts) {
    const alias = host.name.trim().split(/\s+/).filter(Boolean).join("-") || host.hostname;
    out += `Host ${alias}\n`;
    out += `  HostName ${host.hostname}\n`;
    out += `  User ${host.username}\n`;
    out += `  Port ${host.port}\n`;

    if (host.agentForwarding) {
      out += "  ForwardAgent yes\n";
    }
    if (host.keepaliveIntervalSecs > 0) {
      out += `  ServerAliveInterval ${host.keepaliveIntervalSecs}\n`;
    }
    if (host.jumpHostId) {
      const jump = hosts.find((h) => h.id === host.jumpHostId);
      if (jump) {
        const jumpAlias =
          jump.name.trim().split(/\s+/).filter(Boolean).join("-") || jump.hostname;
        out += `  ProxyJump ${jumpAlias}\n`;
      }
    }
    if (host.keyId) {
      const key = keys.find((k) => k.id === host.keyId);
      if (key) {
        out += `  # Portus Key: ${key.name} (${key.fingerprint})\n`;
      }
    }
    if (host.proxyType === "socks5" && host.proxyHost && host.proxyPort) {
      out += `  ProxyCommand nc -X 5 -x ${host.proxyHost}:${host.proxyPort} %h %p\n`;
    } else if (host.proxyType === "http" && host.proxyHost && host.proxyPort) {
      out += `  ProxyCommand nc -X connect -x ${host.proxyHost}:${host.proxyPort} %h %p\n`;
    }
    out += "\n";
  }
  return out;
}

// ============================================================================
// Keychain, Snippets, Tunnels, Settings CRUD
// ============================================================================

export async function webKeyList(): Promise<SshKey[]> {
  requireUnlocked();
  return Array.from(state.keys.values())
    .filter((e) => !e.deleted)
    .map((e) => e.entity)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function webKeySave(key: SshKey): Promise<SshKey> {
  requireUnlocked();
  const now = nowIso();
  const id = key.id.trim() || randomUuid();
  const existing = state.keys.get(id);
  const saved: SshKey = {
    ...key,
    id,
    keyType: key.keyType || "ed25519",
    fingerprint: key.fingerprint || existing?.entity.fingerprint || "Imported Key",
    createdAt: key.createdAt || existing?.entity.createdAt || now,
    updatedAt: now,
  };
  state.keys.set(id, {
    entity: saved,
    version: (existing?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
  return saved;
}

export async function webKeyDelete(id: string): Promise<void> {
  requireUnlocked();
  const existing = state.keys.get(id);
  if (!existing) {
    throw new Error(`SSH Key '${id}' not found.`);
  }
  const now = nowIso();
  state.keys.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
}

export async function webKeyGenerateEd25519(
  name: string,
  passphrase: string | null,
  comment: string | null
): Promise<SshKey> {
  requireUnlocked();
  const generated = await webApiRequest<{
    keyType: "ed25519";
    publicKey: string;
    privateKey: string;
    fingerprint: string;
  }>("POST", "/api/v1/web/keys/generate", {
    name,
    passphrase: passphrase || null,
    comment: comment || null,
  });

  const now = nowIso();
  return webKeySave({
    id: "",
    name: name.trim(),
    keyType: generated.keyType || "ed25519",
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    passphrase: passphrase || null,
    certificate: null,
    fingerprint: generated.fingerprint,
    createdAt: now,
    updatedAt: now,
  });
}

export async function webKeyDeployPublicKey(
  hostId: string,
  keyId: string
): Promise<KeyDeployResult> {
  requireUnlocked();
  const keyEntry = state.keys.get(keyId);
  if (!keyEntry || keyEntry.deleted) {
    throw new Error(`SSH Key '${keyId}' not found.`);
  }
  if (!keyEntry.entity.publicKey.trim()) {
    throw new Error("Selected key does not contain a public key.");
  }
  const target = resolveSshTarget(hostId);
  return webApiRequest<KeyDeployResult>("POST", "/api/v1/web/ssh/deploy-key", {
    target,
    publicKey: keyEntry.entity.publicKey,
  });
}

export async function webSnippetList(): Promise<Snippet[]> {
  requireUnlocked();
  return Array.from(state.snippets.values())
    .filter((e) => !e.deleted)
    .map((e) => e.entity)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function webSnippetSave(snippet: Snippet): Promise<Snippet> {
  requireUnlocked();
  const now = nowIso();
  const id = snippet.id.trim() || randomUuid();
  const existing = state.snippets.get(id);
  const saved: Snippet = {
    ...snippet,
    id,
    groupName: snippet.groupName.trim() || "General",
    createdAt: snippet.createdAt || existing?.entity.createdAt || now,
    updatedAt: now,
  };
  state.snippets.set(id, {
    entity: saved,
    version: (existing?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
  return saved;
}

export async function webSnippetDelete(id: string): Promise<void> {
  requireUnlocked();
  const existing = state.snippets.get(id);
  if (!existing) {
    throw new Error(`Snippet '${id}' not found.`);
  }
  const now = nowIso();
  state.snippets.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
}

export async function webSnippetExecOnHosts(
  snippetId: string,
  hostIds: string[],
  variables: Record<string, string>,
  signal?: AbortSignal
): Promise<SnippetExecHostResult[]> {
  requireUnlocked();
  const snipEntry = state.snippets.get(snippetId);
  if (!snipEntry || snipEntry.deleted) {
    throw new Error(`Snippet '${snippetId}' not found.`);
  }
  let command = snipEntry.entity.command;
  for (const [k, v] of Object.entries(variables)) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    command = command.replace(new RegExp(`\\{\\{\\s*${escaped}\\s*\\}\\}`, "g"), v);
  }
  const targets = hostIds.map((hid) => resolveSshTarget(hid));
  const resp = await webApiRequest<{ results: SnippetExecHostResult[] }>(
    "POST",
    "/api/v1/web/ssh/exec",
    { targets, command },
    signal
  );
  return resp.results ?? [];
}

export async function webTunnelRuleList(): Promise<PortForwardRule[]> {
  requireUnlocked();
  return Array.from(state.tunnels.values())
    .filter((e) => !e.deleted)
    .map((e) => e.entity)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function webTunnelRuleSave(
  rule: PortForwardRule
): Promise<PortForwardRule> {
  requireUnlocked();
  const now = nowIso();
  const id = rule.id.trim() || randomUuid();
  const existing = state.tunnels.get(id);
  const saved: PortForwardRule = {
    ...rule,
    id,
    bindAddress: rule.bindAddress.trim() || "127.0.0.1",
    createdAt: rule.createdAt || existing?.entity.createdAt || now,
    updatedAt: now,
  };
  state.tunnels.set(id, {
    entity: saved,
    version: (existing?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
  return saved;
}

export async function webTunnelRuleDelete(id: string): Promise<void> {
  requireUnlocked();
  const existing = state.tunnels.get(id);
  if (!existing) {
    throw new Error(`Tunnel rule '${id}' not found.`);
  }
  const now = nowIso();
  state.tunnels.set(id, {
    entity: { ...existing.entity, updatedAt: now },
    version: existing.version + 1,
    deleted: true,
    updatedAt: now,
    dirty: true,
  });
  await persistAndTrySync();
}

export async function webTunnelStart(_ruleId: string): Promise<TunnelStats> {
  throw new Error(
    "Active -L/-R/-D local port listeners require the Desktop or Mobile native client. Rules saved here sync across your devices."
  );
}

export async function webTunnelStop(ruleId: string): Promise<TunnelStats> {
  return {
    ruleId,
    active: false,
    activeConnections: 0,
    bytesTx: 0,
    bytesRx: 0,
    startedAt: null,
    error: null,
  };
}

export async function webTunnelStatusList(): Promise<TunnelStats[]> {
  return [];
}

export async function webSettingsGet(): Promise<AppSettings> {
  requireUnlocked();
  return readDeviceSettings(
    typeof localStorage !== "undefined" ? localStorage : null,
    DEFAULT_APP_SETTINGS
  );
}

export async function webSettingsSave(
  settings: AppSettings
): Promise<AppSettings> {
  requireUnlocked();
  return writeDeviceSettings(
    typeof localStorage !== "undefined" ? localStorage : null,
    settings,
    DEFAULT_APP_SETTINGS
  );
}

// ============================================================================
// SSH Target Resolution (Keys, Certificates, Proxies, Recursive ProxyJump)
// ============================================================================

function hostToSingleTarget(host: Host): WebSshTarget {
  const keyEntry = host.keyId ? state.keys.get(host.keyId) : undefined;
  const key = keyEntry && !keyEntry.deleted ? keyEntry.entity : undefined;

  let authType = host.authType;
  if (authType === "agent") {
    if (key?.privateKey) {
      authType = host.certificate || key.certificate ? "certificate" : "key";
    } else if (host.password) {
      authType = "password";
    } else {
      throw new Error(
        `Host "${host.name}" uses SSH Agent authentication, which is not available in the Web browser. Edit the host to use an SSH Key or Password.`
      );
    }
  }

  if (authType === "key" && !key?.privateKey) {
    throw new Error(
      `Host "${host.name}" is missing its SSH private key in Keychain.`
    );
  }
  const cert = host.certificate || key?.certificate || "";
  if (authType === "certificate" && (!key?.privateKey || !cert)) {
    throw new Error(
      `Host "${host.name}" requires both a private key and an OpenSSH certificate.`
    );
  }

  return {
    hostId: host.id,
    name: host.name,
    hostname: host.hostname,
    port: host.port || 22,
    username: host.username,
    authType,
    password: host.password ?? "",
    privateKey: key?.privateKey ?? "",
    passphrase: key?.passphrase ?? "",
    certificate: cert,
    proxyType: host.proxyType || "none",
    proxyHost: host.proxyHost ?? "",
    proxyPort: host.proxyPort ?? 0,
    proxyUsername: host.proxyUsername ?? "",
    proxyPassword: host.proxyPassword ?? "",
    jumpChain: [],
  };
}

export function resolveSshTarget(hostId: string): WebSshTarget {
  const entry = state.hosts.get(hostId);
  if (!entry || entry.deleted) {
    throw new Error(`Host '${hostId}' not found.`);
  }
  const root = entry.entity;
  const visited = new Set<string>([root.id]);
  const innerToOuterJumps: WebSshTarget[] = [];

  let curJumpId = root.jumpHostId;
  while (curJumpId) {
    if (visited.has(curJumpId)) {
      throw new Error(`Circular ProxyJump chain detected for host "${root.name}".`);
    }
    visited.add(curJumpId);
    const jumpEntry = state.hosts.get(curJumpId);
    if (!jumpEntry || jumpEntry.deleted) {
      throw new Error(`Jump host '${curJumpId}' referenced by "${root.name}" was not found.`);
    }
    innerToOuterJumps.push(hostToSingleTarget(jumpEntry.entity));
    curJumpId = jumpEntry.entity.jumpHostId;
  }

  const target = hostToSingleTarget(root);
  target.jumpChain = innerToOuterJumps.reverse();
  return target;
}

// ============================================================================
// Web SSH Terminal Sessions (/api/v1/web/ssh/ws)
// ============================================================================

export async function webSshConnect(
  hostId: string,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  requireUnlocked();
  const entry = state.hosts.get(hostId);
  if (!entry || entry.deleted) {
    throw new Error(`Host '${hostId}' not found.`);
  }
  const host = entry.entity;
  const target = resolveSshTarget(hostId);
  const token = await ensureFreshAccessToken();
  const sessionId = randomUuid();
  const historyId = randomUuid();
  const connectedAtMs = Date.now();

  const now = nowIso();
  const initialHistory: ConnectionHistory = {
    id: historyId,
    hostId: host.id,
    hostName: host.name,
    hostname: host.hostname,
    port: host.port,
    username: host.username,
    protocol: "ssh",
    connectedAt: now,
    status: "connecting",
    updatedAt: now,
  };
  state.history.set(historyId, {
    entity: initialHistory,
    version: 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  });
  pruneWebHistory(now, true);
  void persistAndTrySync();

  const wsUrl = `${getWsOrigin()}/api/v1/web/ssh/ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);

  const session: ActiveSshSession = {
    sessionId,
    hostId: host.id,
    ws,
    connectedAtMs,
    historyId,
    closedByClient: false,
    terminalErrorEmitted: false,
    terminalDisconnectedEmitted: false,
  };
  sshSessions.set(sessionId, session);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timeout = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        sshSessions.delete(sessionId);
        reject(new Error(`Timed out opening SSH WebSocket to ${host.name}.`));
      }
    }, 15_000);

    ws.onopen = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      ws.send(
        JSON.stringify({
          type: "connect",
          target,
          cols: cols || 80,
          rows: rows || 24,
        })
      );
      resolve();
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timeout);
        sshSessions.delete(sessionId);
        reject(new Error(`WebSocket connection failed for ${host.name}.`));
      }
    };

    ws.onclose = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timeout);
        sshSessions.delete(sessionId);
        reject(new Error(`WebSocket closed before SSH handshake started.`));
      }
    };
  });

  ws.onmessage = (evt) => {
    try {
      const msg = JSON.parse(String(evt.data)) as {
        type?: string;
        status?: TerminalStatusState;
        message?: string;
        dataBase64?: string;
      };
      if (msg.type === "data" && msg.dataBase64) {
        emitWebEvent<TerminalDataEvent>("terminal:data", {
          sessionId,
          dataBase64: msg.dataBase64,
        });
      } else if (msg.type === "status" && msg.status) {
        if (msg.status === "disconnected") {
          session.terminalDisconnectedEmitted = true;
        }
        const histEntry = state.history.get(session.historyId);
        if (histEntry && !histEntry.deleted) {
          const updatedAt = nowIso();
          const durationSecs =
            msg.status === "disconnected" || msg.status === "error"
              ? Math.max(0, Math.round((Date.now() - session.connectedAtMs) / 1000))
              : histEntry.entity.durationSecs;
          state.history.set(session.historyId, {
            entity: {
              ...histEntry.entity,
              status: msg.status,
              durationSecs,
              updatedAt,
            },
            version: histEntry.version + 1,
            deleted: false,
            updatedAt,
            dirty: true,
          });
          if (
            msg.status === "connected" ||
            msg.status === "disconnected" ||
            msg.status === "error"
          ) {
            void persistAndTrySync();
          }
        }
        emitWebEvent<TerminalStatusEvent>("terminal:status", {
          sessionId,
          status: msg.status,
          message: msg.message ?? null,
        });
        if (msg.status === "error" && msg.message && !session.terminalErrorEmitted) {
          session.terminalErrorEmitted = true;
          const errBanner = `\r\n\x1b[1;31m[SSH Error]\x1b[0m ${msg.message}\r\n`;
          emitWebEvent<TerminalDataEvent>("terminal:data", {
            sessionId,
            dataBase64: bytesToBase64(utf8ToBytes(errBanner)),
          });
        }
      }
    } catch {
      // ignore invalid message
    }
  };

  ws.onclose = () => {
    sshSessions.delete(sessionId);
    const histEntry = state.history.get(session.historyId);
    if (histEntry && !histEntry.deleted && histEntry.entity.status !== "error") {
      const updatedAt = nowIso();
      state.history.set(session.historyId, {
        entity: {
          ...histEntry.entity,
          status: "disconnected",
          durationSecs: Math.max(
            0,
            Math.round((Date.now() - session.connectedAtMs) / 1000)
          ),
          updatedAt,
        },
        version: histEntry.version + 1,
        deleted: false,
        updatedAt,
        dirty: true,
      });
      void persistAndTrySync();
    }
    if (
      !session.closedByClient &&
      !session.terminalErrorEmitted &&
      !session.terminalDisconnectedEmitted
    ) {
      session.terminalDisconnectedEmitted = true;
      emitWebEvent<TerminalStatusEvent>("terminal:status", {
        sessionId,
        status: "disconnected",
        message: "SSH connection closed",
      });
    }
  };

  return {
    sessionId,
    protocol: "ssh",
    hostName: host.name,
  };
}

export async function webLocalPtyOpen(): Promise<TerminalSessionInfo> {
  throw new Error(
    "Local PTY terminal is only available in the Desktop Tauri app."
  );
}

export async function webMoshConnect(): Promise<TerminalSessionInfo> {
  throw new Error(
    "Mosh UDP roaming requires the native Desktop or Mobile app. Switch host protocol to SSH to connect from the Web App."
  );
}

export async function webTerminalWrite(
  sessionId: string,
  data: string
): Promise<void> {
  const sess = sshSessions.get(sessionId);
  if (!sess || sess.ws.readyState !== WebSocket.OPEN) return;
  sess.ws.send(JSON.stringify({ type: "input", data }));
}

export async function webTerminalBroadcastWrite(
  sessionIds: string[],
  data: string
): Promise<void> {
  for (const sid of sessionIds) {
    await webTerminalWrite(sid, data);
  }
}

export async function webTerminalResize(
  sessionId: string,
  cols: number,
  rows: number
): Promise<void> {
  const sess = sshSessions.get(sessionId);
  if (!sess || sess.ws.readyState !== WebSocket.OPEN) return;
  sess.ws.send(JSON.stringify({ type: "resize", cols, rows }));
}

export async function webTerminalClose(sessionId: string): Promise<void> {
  const sess = sshSessions.get(sessionId);
  if (!sess) return;
  sess.closedByClient = true;
  sess.terminalDisconnectedEmitted = true;
  sshSessions.delete(sessionId);
  try {
    if (sess.ws.readyState === WebSocket.OPEN) {
      sess.ws.send(JSON.stringify({ type: "close" }));
    }
    sess.ws.close();
  } catch {
    // ignore
  }
  emitWebEvent<TerminalStatusEvent>("terminal:status", {
    sessionId,
    status: "disconnected",
    message: "Closed",
  });
}

// ============================================================================
// Web SFTP (/api/v1/web/sftp/*)
// ============================================================================

export async function webSftpOpen(hostId: string): Promise<SftpOpenResult> {
  requireUnlocked();
  const target = resolveSshTarget(hostId);
  const res = await webApiRequest<SftpOpenResult>(
    "POST",
    "/api/v1/web/sftp/open",
    { target }
  );
  activeSftpIds.add(res.sftpId);
  return res;
}

export async function webSftpClose(sftpId: string): Promise<void> {
  activeSftpIds.delete(sftpId);
  if (!state.accessToken) return;
  await webApiRequest<null>("POST", "/api/v1/web/sftp/close", { sftpId });
}

export async function webSftpListDir(
  sftpId: string,
  path: string
): Promise<SftpListResult> {
  return webApiRequest<SftpListResult>("POST", "/api/v1/web/sftp/list", {
    sftpId,
    path,
  });
}

export async function webSftpListLocalDir(): Promise<SftpListResult> {
  throw new Error(
    "Local filesystem browsing is not available in the Web browser. Use Upload Files or Drag-and-Drop to transfer files."
  );
}

export async function webSftpReadText(
  sftpId: string,
  remotePath: string
): Promise<string> {
  const res = await webApiRequest<{ content: string }>(
    "POST",
    "/api/v1/web/sftp/read-text",
    { sftpId, remotePath }
  );
  return res.content ?? "";
}

export async function webSftpWriteText(
  sftpId: string,
  remotePath: string,
  content: string
): Promise<void> {
  await webApiRequest<null>("POST", "/api/v1/web/sftp/write-text", {
    sftpId,
    remotePath,
    content,
  });
}

export async function webSftpMkdir(
  sftpId: string,
  remotePath: string
): Promise<void> {
  await webApiRequest<null>("POST", "/api/v1/web/sftp/mkdir", {
    sftpId,
    remotePath,
  });
}

export async function webSftpRename(
  sftpId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  await webApiRequest<null>("POST", "/api/v1/web/sftp/rename", {
    sftpId,
    oldPath,
    newPath,
  });
}

export async function webSftpDelete(
  sftpId: string,
  remotePath: string,
  isDir: boolean
): Promise<void> {
  await webApiRequest<null>("POST", "/api/v1/web/sftp/delete", {
    sftpId,
    remotePath,
    isDir,
  });
}

export async function webSftpChmod(
  sftpId: string,
  remotePath: string,
  mode: number
): Promise<void> {
  await webApiRequest<null>("POST", "/api/v1/web/sftp/chmod", {
    sftpId,
    remotePath,
    mode,
  });
}

function joinRemoteDirFile(remoteDir: string, relativePath: string): string {
  const segs = relativePath
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "." && s !== "..");
  const base =
    !remoteDir || remoteDir === "/"
      ? ""
      : remoteDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (segs.length === 0) return base || "/";
  return `${base}/${segs.join("/")}`;
}

export async function webSftpUploadFile(
  sftpId: string,
  transferId: string,
  remoteDir: string,
  file: File,
  relativePath?: string
): Promise<number> {
  const relName = relativePath || file.name;
  const remotePath = joinRemoteDirFile(remoteDir, relName);

  const sendOnce = async (token: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/v1/web/sftp/upload", true);
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable) {
          emitWebEvent<SftpProgressEvent>("sftp:progress", {
            transferId,
            direction: "upload",
            localPath: file.name,
            remotePath,
            bytesTransferred: evt.loaded,
            totalBytes: evt.total,
            status: "running",
          });
        }
      };

      xhr.onload = () => {
        resolve({ status: xhr.status, body: xhr.responseText || "" });
      };
      xhr.onerror = () => {
        reject(new Error(`Network error uploading ${file.name}`));
      };

      const form = new FormData();
      form.append("sftp_id", sftpId);
      form.append("remote_path", remotePath);
      form.append("file", file, file.name);
      xhr.send(form);
    });

  let token = await ensureFreshAccessToken();
  let res = await sendOnce(token);
  if (res.status === 401 && state.refreshToken) {
    token = await refreshAccessToken();
    res = await sendOnce(token);
  }

  if (res.status < 200 || res.status >= 300) {
    let errMsg = `Upload failed (${res.status})`;
    try {
      const parsed = JSON.parse(res.body) as { error?: string };
      if (parsed.error) errMsg = parsed.error;
    } catch {
      if (res.body.trim()) errMsg = res.body.trim().slice(0, 200);
    }
    emitWebEvent<SftpProgressEvent>("sftp:progress", {
      transferId,
      direction: "upload",
      localPath: file.name,
      remotePath,
      bytesTransferred: 0,
      totalBytes: file.size,
      status: "error",
      error: errMsg,
    });
    throw new Error(errMsg);
  }

  let bytesWritten = file.size;
  try {
    const parsed = JSON.parse(res.body) as { bytesWritten?: number };
    if (typeof parsed.bytesWritten === "number") {
      bytesWritten = parsed.bytesWritten;
    }
  } catch {
    // ignore
  }

  emitWebEvent<SftpProgressEvent>("sftp:progress", {
    transferId,
    direction: "upload",
    localPath: file.name,
    remotePath,
    bytesTransferred: bytesWritten,
    totalBytes: file.size || bytesWritten,
    status: "completed",
  });
  return bytesWritten;
}

export async function webSftpUploadFiles(
  sftpId: string,
  remoteDir: string,
  files: FileList | File[]
): Promise<number> {
  const list = Array.from(files);
  let total = 0;
  for (const file of list) {
    const transferId = randomUuid();
    total += await webSftpUploadFile(sftpId, transferId, remoteDir, file);
  }
  return total;
}

export function webSftpDownloadUrl(sftpId: string, remotePath: string): string {
  const token = state.accessToken ?? "";
  return `/api/v1/web/sftp/download?sftp_id=${encodeURIComponent(
    sftpId
  )}&remote_path=${encodeURIComponent(remotePath)}&token=${encodeURIComponent(
    token
  )}`;
}

// ============================================================================
// Platform & Updater Stubs for Web
// ============================================================================

export async function webPlatformInfo(): Promise<PlatformInfo> {
  const isNarrow = typeof window !== "undefined" && window.innerWidth < 768;
  return {
    os: "web",
    arch: "browser",
    isMobile: isNarrow,
    isDesktop: !isNarrow,
    appVersion: APP_VERSION,
  };
}

export async function webUpdaterCheck(): Promise<UpdateInfo> {
  return {
    supported: false,
    available: false,
    currentVersion: APP_VERSION,
  };
}
