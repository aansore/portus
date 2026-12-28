import { sha256 } from "@noble/hashes/sha2.js";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  DEFAULT_KDF_PARAMS,
  decryptB64,
  deriveVaultKeysAsync,
  encryptB64,
  randomBytes,
  randomUuid,
  utf8ToBytes,
} from "./webCrypto.ts";
import type {
  AppLanguage,
  AppSettings,
  ForwardType,
  Host,
  HostAuthType,
  HostGroup,
  HostProtocol,
  KdfParams,
  PortForwardRule,
  ProxyType,
  Snippet,
  SshKey,
  SshKeyType,
  TerminalCursorStyle,
  UiThemeMode,
  VaultImportBundle,
} from "../types/index.ts";

export const PORTUS_EXPORT_FORMAT = "portus-vault-export";
export const PORTUS_EXPORT_ENCRYPTED_FORMAT = "portus-vault-export-encrypted";
export const PORTUS_EXPORT_SCHEMA_VERSION = 1;
export const PORTUS_EXPORT_AAD = "portus-vault-export:v1";
export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_IMPORT_ITEMS_PER_COLLECTION = 10_000;
export const MIN_EXPORT_PASSPHRASE_LENGTH = 8;

export type ImportConflictStrategy = "skip" | "overwrite" | "merge";

export interface ExcludedSecretsSummary {
  sshKeysOmitted: number;
  hostPasswordsOmitted: number;
  proxyPasswordsOmitted: number;
  certificatesOmitted: number;
}

export interface ExportableSettings {
  theme?: string;
  fontFamily?: string;
  fontSize?: number;
  copyOnSelect?: boolean;
  scrollback?: number;
  autoCheckUpdates?: boolean;
  virtualKeyboardKeys?: string[];
  language?: AppLanguage;
  cursorStyle?: TerminalCursorStyle;
  uiTheme?: UiThemeMode;
}

export interface ExportVaultData {
  groups: HostGroup[];
  hosts: Host[];
  tags: string[];
  snippets: Snippet[];
  tunnels: PortForwardRule[];
  sshKeys?: SshKey[];
  settings?: ExportableSettings;
}

export interface PortusPlainExportPayload {
  format: typeof PORTUS_EXPORT_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  appVersion: string;
  encrypted: false;
  includesSecrets: boolean;
  excludedSecrets: ExcludedSecretsSummary;
  integrity: {
    algorithm: "sha256";
    checksum: string;
  };
  data: ExportVaultData;
}

export interface PortusEncryptedExportEnvelope {
  format: typeof PORTUS_EXPORT_ENCRYPTED_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  appVersion: string;
  encrypted: true;
  includesSecrets: boolean;
  kdf: "argon2id";
  kdfParams: KdfParams;
  salt: string;
  cipher: "aes-256-gcm";
  nonce: string;
  aad: string;
  ciphertext: string;
}

export interface ExistingVaultSnapshot {
  hosts: Host[];
  groups: HostGroup[];
  keys: SshKey[];
  snippets: Snippet[];
  tunnels: PortForwardRule[];
  settings: AppSettings;
}

export interface BuildExportInput {
  vault: ExistingVaultSnapshot;
  appVersion: string;
  includeSnippets?: boolean;
  includeTunnels?: boolean;
  includeSettings?: boolean;
  includeSecrets?: boolean;
}

export type InspectImportResult =
  | {
      kind: "plaintext";
      payload: PortusPlainExportPayload;
    }
  | {
      kind: "encrypted_locked";
      envelope: PortusEncryptedExportEnvelope;
      meta: {
        schemaVersion: number;
        exportedAt: string;
        appVersion: string;
        includesSecrets: boolean;
      };
    };

export interface EntityPreflightCount {
  total: number;
  added: number;
  conflicts: number;
}

export interface ImportPreflightReport {
  valid: boolean;
  schemaVersion: number;
  exportedAt: string;
  appVersion: string;
  encrypted: boolean;
  checksumValid: boolean;
  includesSecrets: boolean;
  excludedSecrets: ExcludedSecretsSummary;
  counts: {
    groups: EntityPreflightCount;
    hosts: EntityPreflightCount;
    snippets: EntityPreflightCount;
    tunnels: EntityPreflightCount;
    sshKeys: EntityPreflightCount;
  };
  tagsCount: number;
  hasSettings: boolean;
  warnings: string[];
  errors: string[];
}

export interface VaultImportPlan {
  bundle: VaultImportBundle;
  summary: {
    groupsAdded: number;
    groupsUpdated: number;
    groupsSkipped: number;
    hostsAdded: number;
    hostsUpdated: number;
    hostsSkipped: number;
    keysAdded: number;
    keysUpdated: number;
    keysSkipped: number;
    snippetsAdded: number;
    snippetsUpdated: number;
    snippetsSkipped: number;
    tunnelsAdded: number;
    tunnelsUpdated: number;
    tunnelsSkipped: number;
    settingsApplied: boolean;
  };
}

const VALID_PROTOCOLS = new Set<HostProtocol>(["ssh", "mosh"]);
const VALID_AUTH_TYPES = new Set<HostAuthType>([
  "password",
  "key",
  "certificate",
  "agent",
]);
const VALID_PROXY_TYPES = new Set<ProxyType>(["none", "http", "socks5"]);
const VALID_FORWARD_TYPES = new Set<ForwardType>([
  "local",
  "remote",
  "dynamic",
]);
const VALID_KEY_TYPES = new Set<SshKeyType>(["ed25519", "rsa", "ecdsa"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = stableSortValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(stableSortValue(value));
}

export function computeSha256Hex(text: string): string {
  const digest = sha256(utf8ToBytes(text));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function sanitizeExportSettings(settings: AppSettings): ExportableSettings {
  return {
    theme: settings.theme,
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    copyOnSelect: settings.copyOnSelect,
    scrollback: settings.scrollback,
    autoCheckUpdates: settings.autoCheckUpdates,
    virtualKeyboardKeys: Array.isArray(settings.virtualKeyboardKeys)
      ? [...settings.virtualKeyboardKeys]
      : [],
    language: settings.language,
    cursorStyle: settings.cursorStyle,
    uiTheme: settings.uiTheme,
  };
}

function collectUniqueTags(hosts: Host[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const host of hosts) {
    if (!Array.isArray(host.tags)) continue;
    for (const raw of host.tags) {
      const tag = String(raw ?? "").trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
  }
  tags.sort((a, b) => a.localeCompare(b));
  return tags;
}

function buildPayloadInternal(
  input: BuildExportInput,
  allowSecrets: boolean
): PortusPlainExportPayload {
  const includeSnippets = input.includeSnippets ?? true;
  const includeTunnels = input.includeTunnels ?? true;
  const includeSettings = input.includeSettings ?? true;
  const actuallyIncludeSecrets = Boolean(allowSecrets && input.includeSecrets);

  const excludedSecrets: ExcludedSecretsSummary = {
    sshKeysOmitted: actuallyIncludeSecrets ? 0 : input.vault.keys.length,
    hostPasswordsOmitted: 0,
    proxyPasswordsOmitted: 0,
    certificatesOmitted: 0,
  };

  const groups: HostGroup[] = input.vault.groups.map((g) => ({
    ...g,
  }));

  const hosts: Host[] = input.vault.hosts.map((h) => {
    const hasPw = Boolean(h.password && h.password.length > 0);
    const hasProxyPw = Boolean(h.proxyPassword && h.proxyPassword.length > 0);
    const hasCert = Boolean(h.certificate && h.certificate.length > 0);
    if (!actuallyIncludeSecrets) {
      if (hasPw) excludedSecrets.hostPasswordsOmitted += 1;
      if (hasProxyPw) excludedSecrets.proxyPasswordsOmitted += 1;
      if (hasCert) excludedSecrets.certificatesOmitted += 1;
      return {
        ...h,
        tags: Array.isArray(h.tags) ? [...h.tags] : [],
        password: null,
        proxyPassword: null,
        certificate: null,
        keyId: null,
      };
    }
    return {
      ...h,
      tags: Array.isArray(h.tags) ? [...h.tags] : [],
    };
  });

  const data: ExportVaultData = {
    groups,
    hosts,
    tags: collectUniqueTags(hosts),
    snippets: includeSnippets ? input.vault.snippets.map((s) => ({ ...s, variables: [...(s.variables ?? [])] })) : [],
    tunnels: includeTunnels ? input.vault.tunnels.map((t) => ({ ...t })) : [],
    ...(actuallyIncludeSecrets
      ? { sshKeys: input.vault.keys.map((k) => ({ ...k })) }
      : { sshKeys: [] }),
    ...(includeSettings ? { settings: sanitizeExportSettings(input.vault.settings) } : {}),
  };

  const checksum = computeSha256Hex(canonicalJson(data));

  return {
    format: PORTUS_EXPORT_FORMAT,
    schemaVersion: PORTUS_EXPORT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: input.appVersion,
    encrypted: false,
    includesSecrets: actuallyIncludeSecrets,
    excludedSecrets,
    integrity: {
      algorithm: "sha256",
      checksum,
    },
    data,
  };
}

/**
 * Builds a plaintext export payload. Sensitive secrets (SSH private keys, passwords,
 * proxy passwords, certificates, key bindings) are ALWAYS stripped in plaintext mode.
 */
export function buildPlaintextExportPayload(
  input: BuildExportInput
): PortusPlainExportPayload {
  return buildPayloadInternal({ ...input, includeSecrets: false }, false);
}

/**
 * Builds a passphrase-encrypted export envelope using Argon2id + AES-256-GCM.
 * Opt-in secret export is ONLY allowed inside encrypted envelopes.
 */
export async function buildEncryptedExportEnvelope(
  input: BuildExportInput,
  passphrase: string,
  kdfParams: KdfParams = DEFAULT_KDF_PARAMS
): Promise<PortusEncryptedExportEnvelope> {
  if (!passphrase || passphrase.length < MIN_EXPORT_PASSPHRASE_LENGTH) {
    throw new Error(
      `Passphrase must be at least ${MIN_EXPORT_PASSPHRASE_LENGTH} characters.`
    );
  }
  const inner = buildPayloadInternal(input, true);
  const saltBytes = randomBytes(16);
  const derived = await deriveVaultKeysAsync(passphrase, saltBytes, kdfParams);
  const plaintext = JSON.stringify(inner);
  const { ciphertext, nonce } = encryptB64(
    derived.syncEncKey,
    utf8ToBytes(plaintext),
    utf8ToBytes(PORTUS_EXPORT_AAD)
  );
  derived.masterKey.fill(0);
  derived.authVerifier.fill(0);
  derived.syncEncKey.fill(0);

  return {
    format: PORTUS_EXPORT_ENCRYPTED_FORMAT,
    schemaVersion: PORTUS_EXPORT_SCHEMA_VERSION,
    exportedAt: inner.exportedAt,
    appVersion: input.appVersion,
    encrypted: true,
    includesSecrets: inner.includesSecrets,
    kdf: "argon2id",
    kdfParams: { ...kdfParams },
    salt: bytesToBase64(saltBytes),
    cipher: "aes-256-gcm",
    nonce,
    aad: PORTUS_EXPORT_AAD,
    ciphertext,
  };
}

export function formatExportFilename(encrypted: boolean): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return encrypted
    ? `portus-backup-${stamp}.enc.json`
    : `portus-export-${stamp}.json`;
}

export function measureUtf8Bytes(text: string): number {
  return utf8ToBytes(text).byteLength;
}

export function inspectRawImportText(
  rawText: string,
  explicitByteSize?: number
): InspectImportResult {
  const byteSize = explicitByteSize ?? measureUtf8Bytes(rawText);
  if (byteSize > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `Import file exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB limit.`
    );
  }
  if (!rawText.trim()) {
    throw new Error("Import file is empty.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Import file is not valid JSON.");
  }

  if (!isRecord(parsed)) {
    throw new Error("Import file root must be a JSON object.");
  }

  const format = parsed.format;
  const schemaVersion = parsed.schemaVersion;

  if (format === PORTUS_EXPORT_ENCRYPTED_FORMAT) {
    if (
      typeof schemaVersion !== "number" ||
      schemaVersion < 1 ||
      schemaVersion > PORTUS_EXPORT_SCHEMA_VERSION
    ) {
      throw new Error(`Unsupported encrypted export schema version: ${String(schemaVersion)}`);
    }
    if (
      parsed.kdf !== "argon2id" ||
      parsed.cipher !== "aes-256-gcm" ||
      typeof parsed.salt !== "string" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.ciphertext !== "string" ||
      !isRecord(parsed.kdfParams)
    ) {
      throw new Error("Encrypted export envelope is missing required cryptographic fields.");
    }
    const envelope = parsed as unknown as PortusEncryptedExportEnvelope;
    return {
      kind: "encrypted_locked",
      envelope,
      meta: {
        schemaVersion: envelope.schemaVersion,
        exportedAt:
          typeof envelope.exportedAt === "string" ? envelope.exportedAt : "",
        appVersion:
          typeof envelope.appVersion === "string" ? envelope.appVersion : "",
        includesSecrets: Boolean(envelope.includesSecrets),
      },
    };
  }

  if (format !== PORTUS_EXPORT_FORMAT) {
    throw new Error(
      `Unrecognized export format "${String(format ?? "")}". Expected "${PORTUS_EXPORT_FORMAT}".`
    );
  }
  if (
    typeof schemaVersion !== "number" ||
    schemaVersion < 1 ||
    schemaVersion > PORTUS_EXPORT_SCHEMA_VERSION
  ) {
    throw new Error(`Unsupported export schema version: ${String(schemaVersion)}`);
  }

  return {
    kind: "plaintext",
    payload: parsed as unknown as PortusPlainExportPayload,
  };
}

export async function decryptEncryptedImport(
  envelope: PortusEncryptedExportEnvelope,
  passphrase: string
): Promise<PortusPlainExportPayload> {
  if (!passphrase) {
    throw new Error("Passphrase is required to decrypt this export package.");
  }
  let saltBytes: Uint8Array;
  try {
    saltBytes = base64ToBytes(envelope.salt);
  } catch {
    throw new Error("Encrypted package salt is corrupted.");
  }
  const derived = await deriveVaultKeysAsync(
    passphrase,
    saltBytes,
    envelope.kdfParams
  );
  let plaintext: string;
  try {
    const aad = utf8ToBytes(envelope.aad || PORTUS_EXPORT_AAD);
    plaintext = bytesToUtf8(
      decryptB64(derived.syncEncKey, envelope.nonce, envelope.ciphertext, aad)
    );
  } catch {
    throw new Error("Incorrect passphrase or tampered encrypted export package.");
  } finally {
    derived.masterKey.fill(0);
    derived.authVerifier.fill(0);
    derived.syncEncKey.fill(0);
  }

  let inner: unknown;
  try {
    inner = JSON.parse(plaintext);
  } catch {
    throw new Error("Decrypted export payload is not valid JSON.");
  }
  if (!isRecord(inner) || inner.format !== PORTUS_EXPORT_FORMAT) {
    throw new Error("Decrypted export payload has an invalid format header.");
  }
  return inner as unknown as PortusPlainExportPayload;
}

function groupMatchKey(parentId: string | null | undefined, name: string): string {
  return `${(parentId ?? "").trim()}::${name.trim().toLowerCase()}`;
}

function hostMatchKey(h: Pick<Host, "hostname" | "port" | "username" | "name">): string {
  return `${h.hostname.trim().toLowerCase()}::${h.port || 22}::${h.username.trim()}::${h.name.trim().toLowerCase()}`;
}

function snippetMatchKey(s: Pick<Snippet, "groupName" | "name">): string {
  return `${(s.groupName || "General").trim().toLowerCase()}::${s.name.trim().toLowerCase()}`;
}

function tunnelMatchKey(
  hostId: string,
  t: Pick<PortForwardRule, "forwardType" | "bindAddress" | "bindPort">
): string {
  return `${hostId}::${t.forwardType}::${(t.bindAddress || "127.0.0.1").trim().toLowerCase()}::${t.bindPort}`;
}

function isValidPort(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535
  );
}

export function preflightImportPayload(
  payload: PortusPlainExportPayload,
  existing: ExistingVaultSnapshot,
  encrypted = false
): ImportPreflightReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isRecord(payload) || payload.format !== PORTUS_EXPORT_FORMAT) {
    errors.push("Invalid export format header.");
  }
  if (
    typeof payload.schemaVersion !== "number" ||
    payload.schemaVersion < 1 ||
    payload.schemaVersion > PORTUS_EXPORT_SCHEMA_VERSION
  ) {
    errors.push(`Unsupported schemaVersion: ${String(payload.schemaVersion)}`);
  }

  let checksumValid = false;
  if (!isRecord(payload.data)) {
    errors.push("Missing export data object.");
  } else if (
    !payload.integrity ||
    payload.integrity.algorithm !== "sha256" ||
    typeof payload.integrity.checksum !== "string" ||
    !payload.integrity.checksum.trim()
  ) {
    errors.push("Missing SHA-256 integrity checksum.");
  } else {
    const computed = computeSha256Hex(canonicalJson(payload.data));
    checksumValid =
      computed.toLowerCase() === payload.integrity.checksum.trim().toLowerCase();
    if (!checksumValid) {
      errors.push(
        "Integrity checksum mismatch — the file may be corrupted or modified."
      );
    }
  }

  const data = isRecord(payload.data)
    ? (payload.data as unknown as Partial<ExportVaultData>)
    : {};
  const groups = Array.isArray(data.groups) ? data.groups : [];
  const hosts = Array.isArray(data.hosts) ? data.hosts : [];
  const snippets = Array.isArray(data.snippets) ? data.snippets : [];
  const tunnels = Array.isArray(data.tunnels) ? data.tunnels : [];
  const sshKeys = Array.isArray(data.sshKeys) ? data.sshKeys : [];

  if (data.groups !== undefined && !Array.isArray(data.groups)) {
    errors.push("groups field must be an array.");
  }
  if (data.hosts !== undefined && !Array.isArray(data.hosts)) {
    errors.push("hosts field must be an array.");
  }
  if (data.snippets !== undefined && !Array.isArray(data.snippets)) {
    errors.push("snippets field must be an array.");
  }
  if (data.tunnels !== undefined && !Array.isArray(data.tunnels)) {
    errors.push("tunnels field must be an array.");
  }
  if (data.sshKeys !== undefined && !Array.isArray(data.sshKeys)) {
    errors.push("sshKeys field must be an array.");
  }

  for (const [label, arr] of [
    ["groups", groups],
    ["hosts", hosts],
    ["snippets", snippets],
    ["tunnels", tunnels],
    ["sshKeys", sshKeys],
  ] as const) {
    if (arr.length > MAX_IMPORT_ITEMS_PER_COLLECTION) {
      errors.push(
        `${label} exceeds max allowed items (${MAX_IMPORT_ITEMS_PER_COLLECTION}).`
      );
    }
  }

  // Row-level schema validation
  groups.forEach((g, idx) => {
    if (!isRecord(g) || typeof g.name !== "string" || !g.name.trim()) {
      errors.push(`Group #${idx + 1} is missing a valid name.`);
    }
  });
  hosts.forEach((h, idx) => {
    if (!isRecord(h) || typeof h.name !== "string" || !h.name.trim()) {
      errors.push(`Host #${idx + 1} is missing a valid name.`);
      return;
    }
    if (typeof h.hostname !== "string" || !h.hostname.trim()) {
      errors.push(`Host "${h.name}" is missing a valid hostname.`);
    }
    if (!isValidPort(h.port ?? 22)) {
      errors.push(`Host "${h.name}" has an invalid port (${String(h.port)}).`);
    }
    if (h.protocol !== undefined && !VALID_PROTOCOLS.has(h.protocol as HostProtocol)) {
      errors.push(`Host "${h.name}" has an unsupported protocol "${String(h.protocol)}".`);
    }
    if (h.authType !== undefined && !VALID_AUTH_TYPES.has(h.authType as HostAuthType)) {
      errors.push(`Host "${h.name}" has an unsupported authType "${String(h.authType)}".`);
    }
    if (h.proxyType !== undefined && !VALID_PROXY_TYPES.has(h.proxyType as ProxyType)) {
      errors.push(`Host "${h.name}" has an unsupported proxyType "${String(h.proxyType)}".`);
    }
  });
  snippets.forEach((s, idx) => {
    if (!isRecord(s) || typeof s.name !== "string" || !s.name.trim()) {
      errors.push(`Snippet #${idx + 1} is missing a valid name.`);
      return;
    }
    if (typeof s.command !== "string" || !s.command.trim()) {
      errors.push(`Snippet "${s.name}" is missing command text.`);
    }
  });
  tunnels.forEach((t, idx) => {
    if (!isRecord(t) || typeof t.name !== "string" || !t.name.trim()) {
      errors.push(`Tunnel #${idx + 1} is missing a valid name.`);
      return;
    }
    if (!VALID_FORWARD_TYPES.has(t.forwardType as ForwardType)) {
      errors.push(`Tunnel "${t.name}" has an invalid forwardType.`);
    }
    if (!isValidPort(t.bindPort)) {
      errors.push(`Tunnel "${t.name}" has an invalid bindPort (${String(t.bindPort)}).`);
    }
    if (t.targetPort !== null && t.targetPort !== undefined && !isValidPort(t.targetPort)) {
      errors.push(`Tunnel "${t.name}" has an invalid targetPort (${String(t.targetPort)}).`);
    }
  });
  sshKeys.forEach((k, idx) => {
    if (!isRecord(k) || typeof k.name !== "string" || !k.name.trim()) {
      errors.push(`SSH key #${idx + 1} is missing a valid name.`);
      return;
    }
    if (typeof k.privateKey !== "string" || !k.privateKey.trim()) {
      errors.push(`SSH key "${k.name}" is missing privateKey.`);
    }
    if (k.keyType !== undefined && !VALID_KEY_TYPES.has(k.keyType as SshKeyType)) {
      errors.push(`SSH key "${k.name}" has an invalid keyType.`);
    }
  });

  // Conflict counts against existing vault
  const existingGroupIds = new Set(existing.groups.map((g) => g.id));
  const existingGroupKeys = new Set(
    existing.groups.map((g) => groupMatchKey(g.parentId, g.name))
  );
  const existingHostIds = new Set(existing.hosts.map((h) => h.id));
  const existingHostKeys = new Set(existing.hosts.map(hostMatchKey));
  const existingSnippetIds = new Set(existing.snippets.map((s) => s.id));
  const existingSnippetKeys = new Set(existing.snippets.map(snippetMatchKey));
  const existingTunnelIds = new Set(existing.tunnels.map((t) => t.id));
  const existingTunnelKeys = new Set(
    existing.tunnels.map((t) => tunnelMatchKey(t.hostId, t))
  );
  const existingKeyIds = new Set(existing.keys.map((k) => k.id));
  const existingKeyFps = new Set(
    existing.keys.map((k) => k.fingerprint.trim()).filter(Boolean)
  );

  const countConflicts = <T extends { id?: string }>(
    list: T[],
    idSet: Set<string>,
    keyFn: (item: T) => string,
    keySet: Set<string>
  ): EntityPreflightCount => {
    let conflicts = 0;
    for (const item of list) {
      if (!isRecord(item)) continue;
      if ((item.id && idSet.has(item.id)) || keySet.has(keyFn(item))) {
        conflicts += 1;
      }
    }
    return {
      total: list.length,
      conflicts,
      added: Math.max(0, list.length - conflicts),
    };
  };

  const groupCounts = countConflicts(
    groups,
    existingGroupIds,
    (g) => groupMatchKey(g.parentId, g.name ?? ""),
    existingGroupKeys
  );
  const hostCounts = countConflicts(
    hosts,
    existingHostIds,
    (h) =>
      hostMatchKey({
        hostname: h.hostname ?? "",
        port: h.port ?? 22,
        username: h.username ?? "",
        name: h.name ?? "",
      }),
    existingHostKeys
  );
  const snippetCounts = countConflicts(
    snippets,
    existingSnippetIds,
    (s) =>
      snippetMatchKey({
        groupName: s.groupName ?? "General",
        name: s.name ?? "",
      }),
    existingSnippetKeys
  );
  const tunnelCounts = countConflicts(
    tunnels,
    existingTunnelIds,
    (t) => tunnelMatchKey(t.hostId ?? "", t),
    existingTunnelKeys
  );
  const keyCounts = countConflicts(
    sshKeys,
    existingKeyIds,
    (k) => (k.fingerprint ?? "").trim(),
    existingKeyFps
  );

  const excludedSecrets: ExcludedSecretsSummary = payload.excludedSecrets ?? {
    sshKeysOmitted: 0,
    hostPasswordsOmitted: 0,
    proxyPasswordsOmitted: 0,
    certificatesOmitted: 0,
  };

  if (!encrypted && payload.includesSecrets) {
    warnings.push(
      "This plaintext export claims to include sensitive secrets. Review before importing."
    );
  }
  if (!payload.includesSecrets) {
    warnings.push(
      "Sensitive credentials (passwords, SSH private keys, certificates) are excluded from this export; existing local credentials will be preserved."
    );
  }
  if (sshKeys.length > 0 && !encrypted) {
    warnings.push("Plaintext SSH keys detected; prefer encrypted packages for secrets.");
  }

  return {
    valid: errors.length === 0 && checksumValid,
    schemaVersion: payload.schemaVersion ?? 0,
    exportedAt: payload.exportedAt ?? "",
    appVersion: payload.appVersion ?? "",
    encrypted,
    checksumValid,
    includesSecrets: Boolean(payload.includesSecrets),
    excludedSecrets,
    counts: {
      groups: groupCounts,
      hosts: hostCounts,
      snippets: snippetCounts,
      tunnels: tunnelCounts,
      sshKeys: keyCounts,
    },
    tagsCount: collectUniqueTags(hosts).length,
    hasSettings: isRecord(data.settings),
    warnings,
    errors,
  };
}

function unionTags(existingTags: string[], incomingTags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...existingTags, ...incomingTags]) {
    const tag = String(raw ?? "").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export function buildVaultImportPlan(
  payload: PortusPlainExportPayload,
  existing: ExistingVaultSnapshot,
  strategy: ImportConflictStrategy,
  options: { applySettings?: boolean } = {}
): VaultImportPlan {
  const now = new Date().toISOString();
  const data = payload.data;
  const includesSecrets = Boolean(payload.includesSecrets);
  const applySettings = Boolean(options.applySettings && isRecord(data.settings));

  const summary = {
    groupsAdded: 0,
    groupsUpdated: 0,
    groupsSkipped: 0,
    hostsAdded: 0,
    hostsUpdated: 0,
    hostsSkipped: 0,
    keysAdded: 0,
    keysUpdated: 0,
    keysSkipped: 0,
    snippetsAdded: 0,
    snippetsUpdated: 0,
    snippetsSkipped: 0,
    tunnelsAdded: 0,
    tunnelsUpdated: 0,
    tunnelsSkipped: 0,
    settingsApplied: false,
  };

  // 1. Groups with ID remapping
  const groupIdMap = new Map<string, string>();
  const existingGroupsById = new Map(existing.groups.map((g) => [g.id, g]));
  const existingGroupsByKey = new Map(
    existing.groups.map((g) => [groupMatchKey(g.parentId, g.name), g])
  );
  const groupsToWrite: HostGroup[] = [];

  for (const incoming of data.groups ?? []) {
    const match =
      (incoming.id ? existingGroupsById.get(incoming.id) : undefined) ??
      existingGroupsByKey.get(groupMatchKey(incoming.parentId, incoming.name));
    if (match) {
      if (incoming.id) groupIdMap.set(incoming.id, match.id);
      if (strategy === "skip") {
        summary.groupsSkipped += 1;
        continue;
      }
      const next: HostGroup =
        strategy === "merge"
          ? {
              ...match,
              name: match.name || incoming.name,
              parentId: match.parentId ?? incoming.parentId ?? null,
              icon: match.icon ?? incoming.icon ?? null,
              color: match.color ?? incoming.color ?? null,
              updatedAt: now,
            }
          : {
              ...incoming,
              id: match.id,
              parentId: incoming.parentId
                ? (groupIdMap.get(incoming.parentId) ?? incoming.parentId)
                : null,
              createdAt: match.createdAt,
              updatedAt: now,
            };
      groupsToWrite.push(next);
      summary.groupsUpdated += 1;
    } else {
      const id = incoming.id?.trim() || randomUuid();
      if (incoming.id) groupIdMap.set(incoming.id, id);
      groupsToWrite.push({
        ...incoming,
        id,
        parentId: incoming.parentId
          ? (groupIdMap.get(incoming.parentId) ?? incoming.parentId)
          : null,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      });
      summary.groupsAdded += 1;
    }
  }

  // 2. SSH keys (only when present in encrypted/secret-enabled exports)
  const keyIdMap = new Map<string, string>();
  const existingKeysById = new Map(existing.keys.map((k) => [k.id, k]));
  const existingKeysByFp = new Map(
    existing.keys
      .filter((k) => k.fingerprint?.trim())
      .map((k) => [k.fingerprint.trim(), k])
  );
  const keysToWrite: SshKey[] = [];

  for (const incoming of data.sshKeys ?? []) {
    const match =
      (incoming.id ? existingKeysById.get(incoming.id) : undefined) ??
      (incoming.fingerprint?.trim()
        ? existingKeysByFp.get(incoming.fingerprint.trim())
        : undefined);
    if (match) {
      if (incoming.id) keyIdMap.set(incoming.id, match.id);
      if (strategy === "skip") {
        summary.keysSkipped += 1;
        continue;
      }
      const next: SshKey =
        strategy === "merge"
          ? {
              ...match,
              name: match.name || incoming.name,
              publicKey: match.publicKey || incoming.publicKey,
              privateKey: match.privateKey || incoming.privateKey,
              passphrase: match.passphrase ?? incoming.passphrase ?? null,
              certificate: match.certificate ?? incoming.certificate ?? null,
              updatedAt: now,
            }
          : {
              ...incoming,
              id: match.id,
              createdAt: match.createdAt,
              updatedAt: now,
            };
      keysToWrite.push(next);
      summary.keysUpdated += 1;
    } else {
      const id = incoming.id?.trim() || randomUuid();
      if (incoming.id) keyIdMap.set(incoming.id, id);
      keysToWrite.push({
        ...incoming,
        id,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      });
      summary.keysAdded += 1;
    }
  }

  // 3. Hosts with group/key ID remapping and secret preservation
  const hostIdMap = new Map<string, string>();
  const existingHostsById = new Map(existing.hosts.map((h) => [h.id, h]));
  const existingHostsByKey = new Map(
    existing.hosts.map((h) => [hostMatchKey(h), h])
  );
  const hostsToWrite: Host[] = [];

  for (const incoming of data.hosts ?? []) {
    const mappedGroupId = incoming.groupId
      ? (groupIdMap.get(incoming.groupId) ?? incoming.groupId)
      : null;
    const mappedKeyId =
      includesSecrets && incoming.keyId
        ? (keyIdMap.get(incoming.keyId) ?? incoming.keyId)
        : null;
    const match =
      (incoming.id ? existingHostsById.get(incoming.id) : undefined) ??
      existingHostsByKey.get(hostMatchKey(incoming));

    if (match) {
      if (incoming.id) hostIdMap.set(incoming.id, match.id);
      if (strategy === "skip") {
        summary.hostsSkipped += 1;
        continue;
      }
      if (strategy === "merge") {
        hostsToWrite.push({
          ...match,
          groupId: match.groupId ?? mappedGroupId,
          tags: unionTags(match.tags ?? [], incoming.tags ?? []),
          pinned: Boolean(match.pinned || incoming.pinned),
          proxyType:
            match.proxyType && match.proxyType !== "none"
              ? match.proxyType
              : incoming.proxyType || "none",
          proxyHost: match.proxyHost || incoming.proxyHost || null,
          proxyPort: match.proxyPort ?? incoming.proxyPort ?? null,
          proxyUsername: match.proxyUsername || incoming.proxyUsername || null,
          proxyPassword: includesSecrets
            ? (match.proxyPassword ?? incoming.proxyPassword ?? null)
            : (match.proxyPassword ?? null),
          password: includesSecrets
            ? (match.password ?? incoming.password ?? null)
            : (match.password ?? null),
          certificate: includesSecrets
            ? (match.certificate ?? incoming.certificate ?? null)
            : (match.certificate ?? null),
          keyId: includesSecrets
            ? (match.keyId ?? mappedKeyId)
            : (match.keyId ?? null),
          notes: match.notes?.trim() ? match.notes : (incoming.notes ?? null),
          icon: match.icon ?? incoming.icon ?? null,
          updatedAt: now,
        });
      } else {
        // overwrite: preserve local secrets when export omits secrets
        hostsToWrite.push({
          ...incoming,
          id: match.id,
          groupId: mappedGroupId,
          tags: Array.isArray(incoming.tags) ? [...incoming.tags] : [],
          password: includesSecrets
            ? (incoming.password ?? null)
            : (match.password ?? null),
          proxyPassword: includesSecrets
            ? (incoming.proxyPassword ?? null)
            : (match.proxyPassword ?? null),
          certificate: includesSecrets
            ? (incoming.certificate ?? null)
            : (match.certificate ?? null),
          keyId: includesSecrets ? mappedKeyId : (match.keyId ?? null),
          createdAt: match.createdAt,
          updatedAt: now,
        });
      }
      summary.hostsUpdated += 1;
    } else {
      const id = incoming.id?.trim() || randomUuid();
      if (incoming.id) hostIdMap.set(incoming.id, id);
      hostsToWrite.push({
        ...incoming,
        id,
        groupId: mappedGroupId,
        tags: Array.isArray(incoming.tags) ? [...incoming.tags] : [],
        password: includesSecrets ? (incoming.password ?? null) : null,
        proxyPassword: includesSecrets ? (incoming.proxyPassword ?? null) : null,
        certificate: includesSecrets ? (incoming.certificate ?? null) : null,
        keyId: includesSecrets ? mappedKeyId : null,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      });
      summary.hostsAdded += 1;
    }
  }

  // Remap jumpHostId references after all host IDs are resolved.
  for (const h of hostsToWrite) {
    if (h.jumpHostId) {
      h.jumpHostId = hostIdMap.get(h.jumpHostId) ?? h.jumpHostId;
    }
  }

  // 4. Snippets
  const existingSnippetsById = new Map(existing.snippets.map((s) => [s.id, s]));
  const existingSnippetsByKey = new Map(
    existing.snippets.map((s) => [snippetMatchKey(s), s])
  );
  const snippetsToWrite: Snippet[] = [];

  for (const incoming of data.snippets ?? []) {
    const match =
      (incoming.id ? existingSnippetsById.get(incoming.id) : undefined) ??
      existingSnippetsByKey.get(snippetMatchKey(incoming));
    if (match) {
      if (strategy === "skip") {
        summary.snippetsSkipped += 1;
        continue;
      }
      snippetsToWrite.push(
        strategy === "merge"
          ? {
              ...match,
              description: match.description?.trim()
                ? match.description
                : (incoming.description ?? null),
              command: match.command || incoming.command,
              variables: unionTags(match.variables ?? [], incoming.variables ?? []),
              updatedAt: now,
            }
          : {
              ...incoming,
              id: match.id,
              variables: Array.isArray(incoming.variables)
                ? [...incoming.variables]
                : [],
              createdAt: match.createdAt,
              updatedAt: now,
            }
      );
      summary.snippetsUpdated += 1;
    } else {
      snippetsToWrite.push({
        ...incoming,
        id: incoming.id?.trim() || randomUuid(),
        variables: Array.isArray(incoming.variables)
          ? [...incoming.variables]
          : [],
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      });
      summary.snippetsAdded += 1;
    }
  }

  // 5. Port forward tunnels
  const existingTunnelsById = new Map(existing.tunnels.map((t) => [t.id, t]));
  const existingTunnelsByKey = new Map(
    existing.tunnels.map((t) => [tunnelMatchKey(t.hostId, t), t])
  );
  const tunnelsToWrite: PortForwardRule[] = [];

  for (const incoming of data.tunnels ?? []) {
    const mappedHostId = hostIdMap.get(incoming.hostId) ?? incoming.hostId;
    const match =
      (incoming.id ? existingTunnelsById.get(incoming.id) : undefined) ??
      existingTunnelsByKey.get(tunnelMatchKey(mappedHostId, incoming));
    if (match) {
      if (strategy === "skip") {
        summary.tunnelsSkipped += 1;
        continue;
      }
      tunnelsToWrite.push(
        strategy === "merge"
          ? {
              ...match,
              targetHost: match.targetHost ?? incoming.targetHost ?? null,
              targetPort: match.targetPort ?? incoming.targetPort ?? null,
              autoStart: Boolean(match.autoStart || incoming.autoStart),
              updatedAt: now,
            }
          : {
              ...incoming,
              id: match.id,
              hostId: mappedHostId,
              createdAt: match.createdAt,
              updatedAt: now,
            }
      );
      summary.tunnelsUpdated += 1;
    } else {
      tunnelsToWrite.push({
        ...incoming,
        id: incoming.id?.trim() || randomUuid(),
        hostId: mappedHostId,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      });
      summary.tunnelsAdded += 1;
    }
  }

  // 6. Optional non-sensitive settings (never touches customServerUrl)
  let nextSettings: AppSettings | null = null;
  if (applySettings && data.settings) {
    const s = data.settings;
    nextSettings = {
      ...existing.settings,
      ...(typeof s.theme === "string" ? { theme: s.theme } : {}),
      ...(typeof s.fontFamily === "string" ? { fontFamily: s.fontFamily } : {}),
      ...(typeof s.fontSize === "number" && s.fontSize >= 10 && s.fontSize <= 26
        ? { fontSize: Math.round(s.fontSize) }
        : {}),
      ...(typeof s.copyOnSelect === "boolean"
        ? { copyOnSelect: s.copyOnSelect }
        : {}),
      ...(typeof s.scrollback === "number" && s.scrollback >= 500
        ? { scrollback: Math.round(s.scrollback) }
        : {}),
      ...(typeof s.autoCheckUpdates === "boolean"
        ? { autoCheckUpdates: s.autoCheckUpdates }
        : {}),
      ...(Array.isArray(s.virtualKeyboardKeys) && s.virtualKeyboardKeys.length > 0
        ? { virtualKeyboardKeys: [...s.virtualKeyboardKeys] }
        : {}),
      ...(s.language === "en" || s.language === "zh"
        ? { language: s.language }
        : {}),
      ...(s.cursorStyle === "block" ||
      s.cursorStyle === "underline" ||
      s.cursorStyle === "bar"
        ? { cursorStyle: s.cursorStyle }
        : {}),
      ...(s.uiTheme === "system" || s.uiTheme === "light" || s.uiTheme === "dark"
        ? { uiTheme: s.uiTheme }
        : {}),
    };
    summary.settingsApplied = true;
  }

  return {
    bundle: {
      groups: groupsToWrite,
      hosts: hostsToWrite,
      keys: keysToWrite,
      snippets: snippetsToWrite,
      tunnels: tunnelsToWrite,
      settings: nextSettings,
    },
    summary,
  };
}
