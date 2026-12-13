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
import type {
  AppSettings,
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
  VaultStatus,
} from "../types";

const APP_VERSION = "0.2.0";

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
  customUpdaterUrl: "",
  autoCheckUpdates: true,
  virtualKeyboardKeys: DEFAULT_VIRTUAL_KEYS,
};

type SyncItemType =
  | "host"
  | "group"
  | "key"
  | "snippet"
  | "port_forward"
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
}

interface RefreshResponseWire {
  access_token: string;
  refresh_token: string;
  expires_in: number;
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
  kdfSalt: string | null;
  kdfParams: KdfParams | null;
  syncEncKey: Uint8Array | null;
  serverCursor: number;
  lastSyncedAt: string | null;
  syncing: boolean;
  wsConnected: boolean;
  lastError: string | null;

  hosts: Map<string, SyncEntry<Host>>;
  groups: Map<string, SyncEntry<HostGroup>>;
  keys: Map<string, SyncEntry<SshKey>>;
  snippets: Map<string, SyncEntry<Snippet>>;
  tunnels: Map<string, SyncEntry<PortForwardRule>>;
  setting: SyncEntry<AppSettings> | null;
  history: ConnectionHistory[];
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
  kdfSalt: null,
  kdfParams: null,
  syncEncKey: null,
  serverCursor: 0,
  lastSyncedAt: null,
  syncing: false,
  wsConnected: false,
  lastError: null,
  hosts: new Map(),
  groups: new Map(),
  keys: new Map(),
  snippets: new Map(),
  tunnels: new Map(),
  setting: null,
  history: [],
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
// Helpers & Token Management
// ============================================================================

const sshSessions = new Map<string, ActiveSshSession>();
const activeSftpIds = new Set<string>();
let refreshInFlight: Promise<string> | null = null;
let syncQueue: Promise<unknown> = Promise.resolve();
let syncWs: WebSocket | null = null;
let syncWsReconnectTimer: number | null = null;
let syncWsBackoffMs = 2000;
let syncWsGeneration = 0;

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

function defaultDeviceName(): string {
  if (typeof navigator !== "undefined" && navigator.platform) {
    return `Portus Web (${navigator.platform})`;
  }
  return "Portus Web";
}

function clearSessionData(): void {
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
  state.kdfSalt = null;
  state.kdfParams = null;
  state.syncEncKey = null;
  state.serverCursor = 0;
  state.lastSyncedAt = null;
  state.syncing = false;
  state.wsConnected = false;
  state.lastError = null;
  state.hosts.clear();
  state.groups.clear();
  state.keys.clear();
  state.snippets.clear();
  state.tunnels.clear();
  state.setting = null;
  state.history = [];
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
    if (!rt) {
      throw new Error("Session expired; please sign in again.");
    }
    const resp = await fetch("/api/v1/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: rt }),
    });
    if (!resp.ok) {
      const msg = await parseErrorMessage(resp, "Session refresh");
      if (resp.status === 401 || resp.status === 403) {
        clearSessionData();
      }
      throw new Error(msg);
    }
    const data = (await resp.json()) as RefreshResponseWire;
    state.accessToken = data.access_token;
    state.refreshToken = data.refresh_token;
    state.tokenExpiresAtMs = Date.now() + Math.max(30, data.expires_in) * 1000;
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
    throw new Error("Not signed in.");
  }
  if (state.tokenExpiresAtMs > 0 && Date.now() >= state.tokenExpiresAtMs - 30_000) {
    return refreshAccessToken();
  }
  return state.accessToken;
}

export async function webApiRequest<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  if (!path.startsWith("/api/v1/") && path !== "/health") {
    throw new Error(`Invalid API path: ${path}`);
  }
  let token = state.accessToken;
  if (!token) {
    throw new Error("Not signed in.");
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
    const resp = await fetch(path, {
      method: method.toUpperCase(),
      headers,
      body: payload,
    });

    if (resp.status === 401 && attempt === 0 && state.refreshToken) {
      token = await refreshAccessToken();
      continue;
    }

    if (!resp.ok) {
      throw new Error(await parseErrorMessage(resp, `${method} ${path}`));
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
}

function scheduleSyncWsReconnect(gen: number): void {
  if (gen !== syncWsGeneration || !state.unlocked || !state.accessToken) return;
  if (syncWsReconnectTimer !== null) {
    window.clearTimeout(syncWsReconnectTimer);
  }
  const delay = syncWsBackoffMs;
  syncWsBackoffMs = Math.min(60_000, syncWsBackoffMs * 2);
  syncWsReconnectTimer = window.setTimeout(() => {
    syncWsReconnectTimer = null;
    if (gen === syncWsGeneration && state.unlocked && state.accessToken) {
      void startSyncWs();
    }
  }, delay);
}

async function startSyncWs(): Promise<void> {
  stopSyncWs();
  if (!state.unlocked || !state.accessToken) return;

  const gen = syncWsGeneration;
  let token: string;
  try {
    token = await ensureFreshAccessToken();
  } catch {
    scheduleSyncWsReconnect(gen);
    return;
  }
  if (gen !== syncWsGeneration || !state.unlocked) return;

  const wsUrl = `${getWsOrigin()}/api/v1/sync/ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);
  syncWs = ws;

  ws.onopen = () => {
    if (gen !== syncWsGeneration) {
      ws.close();
      return;
    }
    syncWsBackoffMs = 2000;
    state.wsConnected = true;
  };

  ws.onmessage = (evt) => {
    if (gen !== syncWsGeneration) return;
    try {
      const msg = JSON.parse(String(evt.data)) as {
        type?: string;
        server_cursor?: number;
        from_device_id?: string;
      };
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

  ws.onclose = () => {
    if (gen !== syncWsGeneration) return;
    state.wsConnected = false;
    syncWs = null;
    scheduleSyncWsReconnect(gen);
  };

  ws.onerror = () => {
    if (gen !== syncWsGeneration) return;
    state.wsConnected = false;
  };
}

// ============================================================================
// Sync Engine (Push Dirty -> Pull Incremental -> LWW Decrypt)
// ============================================================================

function remoteWins(
  remoteVer: number,
  remoteUpdatedAt: string,
  localVer: number,
  localUpdatedAt: string
): boolean {
  if (remoteVer !== localVer) {
    return remoteVer > localVer;
  }
  const rt = Date.parse(remoteUpdatedAt);
  const lt = Date.parse(localUpdatedAt);
  if (!Number.isNaN(rt) && !Number.isNaN(lt)) {
    return rt >= lt;
  }
  return remoteUpdatedAt >= localUpdatedAt;
}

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
    default:
      return null;
  }
}

function applyRemoteItem(
  itemType: SyncItemType,
  id: string,
  plaintextJson: string | null,
  version: number,
  deleted: boolean,
  updatedAt: string
): boolean {
  if (itemType === "setting") {
    if (state.setting && !remoteWins(version, updatedAt, state.setting.version, state.setting.updatedAt)) {
      return false;
    }
    if (deleted) {
      state.setting = {
        entity: { ...DEFAULT_APP_SETTINGS },
        version,
        deleted: true,
        updatedAt,
        dirty: false,
      };
      return true;
    }
    if (!plaintextJson) {
      throw new Error(`Missing plaintext JSON for setting:${id}`);
    }
    const parsed = JSON.parse(plaintextJson) as Partial<AppSettings>;
    state.setting = {
      entity: {
        ...DEFAULT_APP_SETTINGS,
        ...parsed,
        virtualKeyboardKeys:
          parsed.virtualKeyboardKeys && parsed.virtualKeyboardKeys.length > 0
            ? parsed.virtualKeyboardKeys
            : DEFAULT_APP_SETTINGS.virtualKeyboardKeys,
      },
      version,
      deleted: false,
      updatedAt,
      dirty: false,
    };
    return true;
  }

  const map = getMapForType(itemType);
  if (!map) {
    throw new Error(`Unknown sync item_type '${itemType}'`);
  }

  const existing = map.get(id);
  if (existing && !remoteWins(version, updatedAt, existing.version, existing.updatedAt)) {
    return false;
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

  if (state.setting?.dirty) {
    dirty.push({
      id: "default",
      itemType: "setting",
      plaintextJson: JSON.stringify(state.setting.entity),
      version: state.setting.version,
      deleted: state.setting.deleted,
      updatedAt: state.setting.updatedAt,
    });
  }

  return dirty;
}

function markDirtyEntriesSynced(
  pushedMeta: Array<{ id: string; itemType: SyncItemType; version: number }>,
  acceptedIds: string[]
): void {
  const accepted = new Set(acceptedIds);
  for (const meta of pushedMeta) {
    if (!accepted.has(meta.id)) continue;
    if (meta.itemType === "setting") {
      if (state.setting && state.setting.version === meta.version) {
        state.setting.dirty = false;
      }
      continue;
    }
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

  try {
    let pushedCount = 0;
    let pulledCount = 0;
    let conflictsResolved = 0;
    let serverCursor = state.serverCursor;

    // 1. Push dirty items
    const dirty = collectDirtyItems();
    if (dirty.length > 0) {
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
      pushedCount = accepted.length;
      markDirtyEntriesSynced(pushedMeta, accepted);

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
            conflict.updated_at
          )
        ) {
          conflictsResolved += 1;
        }
      }

      if (pushResp.server_cursor > serverCursor) {
        serverCursor = pushResp.server_cursor;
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
            item.updated_at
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

    const result: SyncResult = {
      pushed: pushedCount,
      pulled: pulledCount,
      conflictsResolved,
      serverCursor,
      syncedAt,
    };
    emitWebEvent<SyncUpdatedEvent>("sync:updated", result);
    return result;
  } catch (err) {
    state.syncing = false;
    state.lastError = err instanceof Error ? err.message : String(err);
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
  return {
    initialized: true,
    unlocked: state.unlocked,
    biometricEnabled: false,
    biometricAvailable: false,
  };
}

export async function webVaultLock(): Promise<VaultStatus> {
  await webSyncLogout();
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
  deviceName: string
): Promise<SyncStatus> {
  const normEmail = email.trim().toLowerCase();
  if (!normEmail || !masterPassword) {
    throw new Error("Email and master password are required.");
  }
  const devName = deviceName.trim() || defaultDeviceName();

  // 1. Fetch KDF params
  const kdfResp = await fetch("/api/v1/auth/kdf-params", {
    method: "POST",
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

  clearSessionData();

  state.unlocked = true;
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
  state.kdfSalt = auth.kdf_salt || kdf.kdf_salt;
  state.kdfParams = auth.kdf_params || kdf.kdf_params;
  state.syncEncKey = keys.syncEncKey;

  // 4. Pull & decrypt encrypted vault
  await webSyncNow();

  // 5. Connect Sync WebSocket
  void startSyncWs();

  return webSyncStatus();
}

export async function webSyncLogout(): Promise<SyncStatus> {
  const token = state.accessToken;
  if (token) {
    await fetch("/api/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  }
  clearSessionData();
  return webSyncStatus();
}

export async function webSyncNow(): Promise<SyncResult> {
  return enqueueSync(() => performSyncCycle());
}

export async function webSyncStatus(): Promise<SyncStatus> {
  return {
    configured: state.unlocked,
    loggedIn: state.unlocked && Boolean(state.accessToken),
    serverUrl: state.unlocked ? getOriginUrl() : null,
    email: state.email,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    role: state.role,
    displayName: state.displayName,
    mustChangePassword: state.mustChangePassword,
    lastSyncedAt: state.lastSyncedAt,
    serverCursor: state.serverCursor,
    syncing: state.syncing,
    wsConnected: state.wsConnected,
    lastError: state.lastError,
  };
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

  if (state.setting) {
    const nextVersion = state.setting.version + 1;
    const aad = utf8ToBytes("setting:default");
    const { ciphertext, nonce } = encryptB64(
      newKeys.syncEncKey,
      utf8ToBytes(JSON.stringify(state.setting.entity)),
      aad
    );
    items.push({
      id: "default",
      item_type: "setting",
      ciphertext,
      nonce,
      version: nextVersion,
      deleted: state.setting.deleted,
      updated_at: state.setting.updatedAt,
    });
  }

  const resp = await webApiRequest<{ sync_cursor?: number } | null>(
    "POST",
    "/api/v1/auth/change-password",
    {
      current_auth_verifier: currentKeys.authVerifierB64,
      new_auth_verifier: newKeys.authVerifierB64,
      new_kdf_salt: newKdfSalt,
      new_kdf_params: newKdfParams,
      items,
    }
  );

  if (state.syncEncKey) {
    state.syncEncKey.fill(0);
  }
  state.syncEncKey = newKeys.syncEncKey;
  state.kdfSalt = newKdfSalt;
  state.kdfParams = newKdfParams;
  state.mustChangePassword = false;
  if (resp && typeof resp.sync_cursor === "number") {
    state.serverCursor = resp.sync_cursor;
  }

  for (const map of [
    state.hosts,
    state.groups,
    state.keys,
    state.snippets,
    state.tunnels,
  ]) {
    for (const entry of map.values()) {
      entry.version += 1;
      entry.dirty = false;
    }
  }
  if (state.setting) {
    state.setting.version += 1;
    state.setting.dirty = false;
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
  await webSyncNow();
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
  await webSyncNow();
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
  await webSyncNow();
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
  await webSyncNow();
}

export async function webHistoryList(limit = 50): Promise<ConnectionHistory[]> {
  return state.history.slice(0, Math.max(1, limit));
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
    await webSyncNow();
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
  await webSyncNow();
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
  await webSyncNow();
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
  await webSyncNow();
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
  await webSyncNow();
}

export async function webSnippetExecOnHosts(
  snippetId: string,
  hostIds: string[],
  variables: Record<string, string>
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
    { targets, command }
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
  await webSyncNow();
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
  await webSyncNow();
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
  return state.setting?.entity ?? { ...DEFAULT_APP_SETTINGS };
}

export async function webSettingsSave(
  settings: AppSettings
): Promise<AppSettings> {
  requireUnlocked();
  const now = nowIso();
  const next: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...settings,
    virtualKeyboardKeys:
      settings.virtualKeyboardKeys?.length > 0
        ? settings.virtualKeyboardKeys
        : DEFAULT_APP_SETTINGS.virtualKeyboardKeys,
  };
  state.setting = {
    entity: next,
    version: (state.setting?.version ?? 0) + 1,
    deleted: false,
    updatedAt: now,
    dirty: true,
  };
  await webSyncNow();
  return next;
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

  state.history.unshift({
    id: historyId,
    hostId: host.id,
    hostName: host.name,
    hostname: host.hostname,
    port: host.port,
    username: host.username,
    protocol: "ssh",
    connectedAt: nowIso(),
    status: "connecting",
  });
  if (state.history.length > 100) {
    state.history.length = 100;
  }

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
        const hist = state.history.find((h) => h.id === session.historyId);
        if (hist) {
          hist.status = msg.status;
          if (msg.status === "disconnected" || msg.status === "error") {
            hist.durationSecs = Math.max(
              0,
              Math.round((Date.now() - session.connectedAtMs) / 1000)
            );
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
    const hist = state.history.find((h) => h.id === session.historyId);
    if (hist && hist.status !== "error") {
      hist.status = "disconnected";
      hist.durationSecs = Math.max(
        0,
        Math.round((Date.now() - session.connectedAtMs) / 1000)
      );
    }
    if (!session.closedByClient && !session.terminalErrorEmitted) {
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

function joinRemoteDirFile(remoteDir: string, fileName: string): string {
  if (!remoteDir || remoteDir === "/") return `/${fileName}`;
  return `${remoteDir.replace(/\/+$/, "")}/${fileName}`;
}

export async function webSftpUploadFile(
  sftpId: string,
  transferId: string,
  remoteDir: string,
  file: File
): Promise<number> {
  const remotePath = joinRemoteDirFile(remoteDir, file.name);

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
