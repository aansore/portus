import {
  bytesToUtf8,
  decryptB64,
  encryptB64,
  utf8ToBytes,
} from "./webCrypto.ts";

export const WEB_OFFLINE_VAULT_KEY = "portus_web_offline_vault_v1";
export const WEB_OFFLINE_VAULT_AAD = "portus-web-offline-vault-v1";

export interface OfflineStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OfflineVaultEntryWire<T = unknown> {
  id: string;
  entity: T;
  version: number;
  deleted: boolean;
  updatedAt: string;
  dirty: boolean;
}

export interface OfflineVaultSnapshot {
  version: 1;
  serverCursor: number;
  lastSyncedAt: string | null;
  hosts: OfflineVaultEntryWire[];
  groups: OfflineVaultEntryWire[];
  keys: OfflineVaultEntryWire[];
  snippets: OfflineVaultEntryWire[];
  tunnels: OfflineVaultEntryWire[];
  history: OfflineVaultEntryWire[];
}

interface EncryptedEnvelope {
  v: 1;
  nonce: string;
  ciphertext: string;
}

export function saveEncryptedOfflineVault(
  storage: OfflineStorageLike | null | undefined,
  encKey: Uint8Array,
  snapshot: OfflineVaultSnapshot
): boolean {
  if (!storage) return false;
  try {
    const plaintext = utf8ToBytes(JSON.stringify(snapshot));
    const aad = utf8ToBytes(WEB_OFFLINE_VAULT_AAD);
    const { ciphertext, nonce } = encryptB64(encKey, plaintext, aad);
    const envelope: EncryptedEnvelope = { v: 1, nonce, ciphertext };
    storage.setItem(WEB_OFFLINE_VAULT_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function loadEncryptedOfflineVault(
  storage: OfflineStorageLike | null | undefined,
  encKey: Uint8Array
): OfflineVaultSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(WEB_OFFLINE_VAULT_KEY);
    if (!raw) return null;
    const envelope = JSON.parse(raw) as Partial<EncryptedEnvelope>;
    if (
      !envelope ||
      envelope.v !== 1 ||
      typeof envelope.nonce !== "string" ||
      typeof envelope.ciphertext !== "string"
    ) {
      return null;
    }
    const aad = utf8ToBytes(WEB_OFFLINE_VAULT_AAD);
    const pt = decryptB64(encKey, envelope.nonce, envelope.ciphertext, aad);
    const parsed = JSON.parse(bytesToUtf8(pt)) as Partial<OfflineVaultSnapshot>;
    if (!parsed || parsed.version !== 1) return null;
    return {
      version: 1,
      serverCursor: typeof parsed.serverCursor === "number" ? parsed.serverCursor : 0,
      lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
      hosts: Array.isArray(parsed.hosts) ? parsed.hosts : [],
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      snippets: Array.isArray(parsed.snippets) ? parsed.snippets : [],
      tunnels: Array.isArray(parsed.tunnels) ? parsed.tunnels : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return null;
  }
}

export function clearEncryptedOfflineVault(
  storage: OfflineStorageLike | null | undefined
): void {
  if (!storage) return;
  try {
    storage.removeItem(WEB_OFFLINE_VAULT_KEY);
  } catch {
    // ignore storage errors
  }
}
