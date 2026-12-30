import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch as tauriRelaunch } from "@tauri-apps/plugin-process";
import { deriveNewUserKdfCredentials } from "./webCrypto";
import {
  ensureFreshAccessToken,
  listenWebEvent,
  webApiRequest,
  webAuthChangePassword,
  webGroupDelete,
  webGroupList,
  webGroupSave,
  webHistoryClear,
  webHistoryDelete,
  webHistoryList,
  webHostDelete,
  webHostList,
  webHostSave,
  webKeyDelete,
  webKeyDeployPublicKey,
  webKeyGenerateEd25519,
  webKeyList,
  webKeySave,
  webLocalPtyOpen,
  webMoshConnect,
  webPlatformInfo,
  webSettingsGet,
  webSettingsSave,
  webSftpChmod,
  webSftpClose,
  webSftpDelete,
  webSftpDownloadUrl,
  webSftpListDir,
  webSftpListLocalDir,
  webSftpMkdir,
  webSftpOpen,
  webSftpReadText,
  webSftpRename,
  webSftpUploadFile,
  webSftpUploadFiles,
  webSftpWriteText,
  webSnippetDelete,
  webSnippetExecOnHosts,
  webSnippetList,
  webSnippetSave,
  webSshConfigExport,
  webSshConfigImport,
  webSshConnect,
  webSyncCheckHealth,
  webSyncDeleteDevice,
  webSyncListDevices,
  webSyncLogin,
  webSyncLogout,
  webSyncNow,
  webSyncRefreshProfile,
  webSyncRevokeDevice,
  webSyncStatus,
  webTerminalBroadcastWrite,
  webTerminalClose,
  webTerminalResize,
  webTerminalWrite,
  webTunnelRuleDelete,
  webTunnelRuleList,
  webTunnelRuleSave,
  webTunnelStart,
  webTunnelStatusList,
  webTunnelStop,
  webUpdaterCheck,
  webVaultLock,
  webVaultImportAtomic,
  webVaultSetLockTimeout,
  webVaultStatus,
  webVaultTouchActivity,
  webVaultTryAutoUnlock,
  webVaultUnlock,
} from "./webBackend";
import type {
  AdminCreateUserInput,
  AdminResetPasswordInput,
  AdminUpdateUserInput,
  AdminUserSummary,
  AppSettings,
  AuthRevokedEvent,
  ConnectionHistory,
  Host,
  HostGroup,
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
  TunnelStats,
  TunnelStatsEvent,
  UpdateInfo,
  UpdaterProgressEvent,
  VaultImportBundle,
  VaultImportReport,
  VaultStatus,
} from "../types";

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as Record<string, unknown>;
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function utf8ToBase64(text: string): string {
  return uint8ArrayToBase64(new TextEncoder().encode(text));
}

// ============================================================================
// Typed IPC Invoke & Event Wrapper Helpers
// ============================================================================

async function invokeCmd<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  webHandler: () => T | Promise<T>
): Promise<T> {
  if (isTauriRuntime()) {
    return tauriInvoke<T>(command, args);
  }
  return await webHandler();
}

export async function listenEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return tauriListen<T>(eventName, (event) => handler(event.payload));
  }
  return listenWebEvent<T>(eventName, handler);
}

// ============================================================================
// Vault Commands
// ============================================================================

export function vaultStatus(): Promise<VaultStatus> {
  return invokeCmd("vault_status", undefined, () => webVaultStatus());
}

export function vaultSetup(masterPassword: string): Promise<VaultStatus> {
  return invokeCmd("vault_setup", { masterPassword }, () => {
    throw new Error(
      "Local vault setup is only available in native desktop/mobile builds."
    );
  });
}

export function vaultUnlock(masterPassword: string): Promise<VaultStatus> {
  return invokeCmd("vault_unlock", { masterPassword }, () =>
    webVaultUnlock(masterPassword)
  );
}

export function vaultTryAutoUnlock(): Promise<VaultStatus> {
  return invokeCmd("vault_try_auto_unlock", undefined, () =>
    webVaultTryAutoUnlock()
  );
}

export function vaultSetLockTimeout(
  minutes: number | null
): Promise<VaultStatus> {
  return invokeCmd("vault_set_lock_timeout", { minutes }, () =>
    webVaultSetLockTimeout(minutes)
  );
}

export function vaultTouchActivity(): Promise<void> {
  return invokeCmd("vault_touch_activity", undefined, () =>
    webVaultTouchActivity()
  );
}

export function vaultLock(): Promise<VaultStatus> {
  return invokeCmd("vault_lock", undefined, () => webVaultLock());
}

// ============================================================================
// Hosts / Groups / History / SSH Config Commands
// ============================================================================

export function hostList(): Promise<Host[]> {
  return invokeCmd("host_list", undefined, () => webHostList());
}

export function hostSave(host: Host): Promise<Host> {
  return invokeCmd("host_save", { host }, () => webHostSave(host));
}

export function hostDelete(id: string): Promise<void> {
  return invokeCmd("host_delete", { id }, () => webHostDelete(id));
}

export function groupList(): Promise<HostGroup[]> {
  return invokeCmd("group_list", undefined, () => webGroupList());
}

export function groupSave(group: HostGroup): Promise<HostGroup> {
  return invokeCmd("group_save", { group }, () => webGroupSave(group));
}

export function groupDelete(id: string): Promise<void> {
  return invokeCmd("group_delete", { id }, () => webGroupDelete(id));
}

export function historyList(limit = 15): Promise<ConnectionHistory[]> {
  return invokeCmd("history_list", { limit }, () => webHistoryList(limit));
}

export function historyDelete(id: string): Promise<void> {
  return invokeCmd("history_delete", { id }, () => webHistoryDelete(id));
}

export function historyClear(): Promise<void> {
  return invokeCmd("history_clear", undefined, () => webHistoryClear());
}

export function sshConfigImport(content: string): Promise<SshConfigImportResult> {
  return invokeCmd("ssh_config_import", { content }, () =>
    webSshConfigImport(content)
  );
}

export function sshConfigExport(): Promise<string> {
  return invokeCmd("ssh_config_export", undefined, () => webSshConfigExport());
}

// ============================================================================
// Keychain Commands
// ============================================================================

export function keyList(): Promise<SshKey[]> {
  return invokeCmd("key_list", undefined, () => webKeyList());
}

export function keySave(key: SshKey): Promise<SshKey> {
  return invokeCmd("key_save", { key }, () => webKeySave(key));
}

export function keyDelete(id: string): Promise<void> {
  return invokeCmd("key_delete", { id }, () => webKeyDelete(id));
}

export function keyGenerateEd25519(
  name: string,
  passphrase: string | null,
  comment: string | null
): Promise<SshKey> {
  return invokeCmd("key_generate_ed25519", { name, passphrase, comment }, () =>
    webKeyGenerateEd25519(name, passphrase, comment)
  );
}

export function keyDeployPublicKey(
  hostId: string,
  keyId: string
): Promise<KeyDeployResult> {
  return invokeCmd("key_deploy_public_key", { hostId, keyId }, () =>
    webKeyDeployPublicKey(hostId, keyId)
  );
}

// ============================================================================
// Snippets Commands
// ============================================================================

export function snippetList(): Promise<Snippet[]> {
  return invokeCmd("snippet_list", undefined, () => webSnippetList());
}

export function snippetSave(snippet: Snippet): Promise<Snippet> {
  return invokeCmd("snippet_save", { snippet }, () => webSnippetSave(snippet));
}

export function snippetDelete(id: string): Promise<void> {
  return invokeCmd("snippet_delete", { id }, () => webSnippetDelete(id));
}

export function snippetExecOnHosts(
  snippetId: string,
  hostIds: string[],
  variables: Record<string, string>,
  signal?: AbortSignal
): Promise<SnippetExecHostResult[]> {
  return invokeCmd(
    "snippet_exec_on_hosts",
    { snippetId, hostIds, variables },
    () => webSnippetExecOnHosts(snippetId, hostIds, variables, signal)
  );
}

// ============================================================================
// Terminal Commands (SSH, Local PTY, Mosh)
// ============================================================================

export function sshConnect(
  hostId: string,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("ssh_connect", { hostId, cols, rows }, () =>
    webSshConnect(hostId, cols, rows)
  );
}

export function localPtyOpen(
  shell: string | null,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("local_pty_open", { shell, cols, rows }, () =>
    webLocalPtyOpen()
  );
}

export function moshConnect(
  hostId: string,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("mosh_connect", { hostId, cols, rows }, () =>
    webMoshConnect()
  );
}

export function terminalWrite(sessionId: string, data: string): Promise<void> {
  return invokeCmd("terminal_write", { sessionId, data }, () =>
    webTerminalWrite(sessionId, data)
  );
}

export function terminalBroadcastWrite(
  sessionIds: string[],
  data: string
): Promise<void> {
  return invokeCmd("terminal_broadcast_write", { sessionIds, data }, () =>
    webTerminalBroadcastWrite(sessionIds, data)
  );
}

export function terminalResize(
  sessionId: string,
  cols: number,
  rows: number
): Promise<void> {
  return invokeCmd("terminal_resize", { sessionId, cols, rows }, () =>
    webTerminalResize(sessionId, cols, rows)
  );
}

export function terminalClose(sessionId: string): Promise<void> {
  return invokeCmd("terminal_close", { sessionId }, () =>
    webTerminalClose(sessionId)
  );
}

// ============================================================================
// SFTP Commands
// ============================================================================

export function sftpOpen(hostId: string): Promise<SftpOpenResult> {
  return invokeCmd("sftp_open", { hostId }, () => webSftpOpen(hostId));
}

export function sftpClose(sftpId: string): Promise<void> {
  return invokeCmd("sftp_close", { sftpId }, () => webSftpClose(sftpId));
}

export function sftpListDir(
  sftpId: string,
  path: string
): Promise<SftpListResult> {
  return invokeCmd("sftp_list_dir", { sftpId, path }, () =>
    webSftpListDir(sftpId, path)
  );
}

export function sftpListLocalDir(
  path?: string | null
): Promise<SftpListResult> {
  return invokeCmd("sftp_list_local_dir", { path: path ?? null }, () =>
    webSftpListLocalDir()
  );
}

export function sftpReadText(
  sftpId: string,
  remotePath: string
): Promise<string> {
  return invokeCmd("sftp_read_text", { sftpId, remotePath }, () =>
    webSftpReadText(sftpId, remotePath)
  );
}

export function sftpWriteText(
  sftpId: string,
  remotePath: string,
  content: string
): Promise<void> {
  return invokeCmd("sftp_write_text", { sftpId, remotePath, content }, () =>
    webSftpWriteText(sftpId, remotePath, content)
  );
}

export function sftpMkdir(sftpId: string, remotePath: string): Promise<void> {
  return invokeCmd("sftp_mkdir", { sftpId, remotePath }, () =>
    webSftpMkdir(sftpId, remotePath)
  );
}

export function sftpRename(
  sftpId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return invokeCmd("sftp_rename", { sftpId, oldPath, newPath }, () =>
    webSftpRename(sftpId, oldPath, newPath)
  );
}

export function sftpDelete(
  sftpId: string,
  remotePath: string,
  isDir: boolean
): Promise<void> {
  return invokeCmd("sftp_delete", { sftpId, remotePath, isDir }, () =>
    webSftpDelete(sftpId, remotePath, isDir)
  );
}

export function sftpChmod(
  sftpId: string,
  remotePath: string,
  mode: number
): Promise<void> {
  return invokeCmd("sftp_chmod", { sftpId, remotePath, mode }, () =>
    webSftpChmod(sftpId, remotePath, mode)
  );
}

export function sftpUpload(
  sftpId: string,
  transferId: string,
  localPath: string,
  remotePath: string,
  resume: boolean
): Promise<void> {
  return invokeCmd(
    "sftp_upload",
    { sftpId, transferId, localPath, remotePath, resume },
    () => {
      throw new Error("Use sftpWebUploadFiles in browser web mode.");
    }
  );
}

export function sftpDownload(
  sftpId: string,
  transferId: string,
  remotePath: string,
  localPath: string,
  resume: boolean
): Promise<void> {
  return invokeCmd(
    "sftp_download",
    { sftpId, transferId, remotePath, localPath, resume },
    () => {
      throw new Error("Use sftpWebDownloadUrl in browser web mode.");
    }
  );
}

export function sftpUploadStreamStart(
  sftpId: string,
  transferId: string,
  localName: string,
  remotePath: string,
  totalBytes: number
): Promise<void> {
  return invokeCmd(
    "sftp_upload_stream_start",
    { sftpId, transferId, localName, remotePath, totalBytes },
    () => {
      throw new Error("Streaming upload IPC is only used in native Tauri mode.");
    }
  );
}

export function sftpUploadStreamChunk(
  transferId: string,
  dataBase64: string
): Promise<number> {
  return invokeCmd(
    "sftp_upload_stream_chunk",
    { transferId, dataBase64 },
    () => {
      throw new Error("Streaming upload IPC is only used in native Tauri mode.");
    }
  );
}

export function sftpUploadStreamFinish(
  transferId: string,
  cancel: boolean
): Promise<void> {
  return invokeCmd(
    "sftp_upload_stream_finish",
    { transferId, cancel },
    () => {
      throw new Error("Streaming upload IPC is only used in native Tauri mode.");
    }
  );
}

interface PortusAndroidStorageBridge {
  hasStoragePermission: () => boolean;
  getExternalStoragePath: () => string;
  requestStoragePermission: () => void;
}

export interface AndroidStorageState {
  available: boolean;
  granted: boolean;
  path: string;
}

function getAndroidBridge(): PortusAndroidStorageBridge | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    PortusAndroidStorage?: PortusAndroidStorageBridge;
  };
  return win.PortusAndroidStorage ?? null;
}

export function getAndroidStorageState(): AndroidStorageState {
  const bridge = getAndroidBridge();
  if (bridge) {
    try {
      return {
        available: true,
        granted: Boolean(bridge.hasStoragePermission()),
        path: bridge.getExternalStoragePath() || "/storage/emulated/0",
      };
    } catch {
      // fall through to injected globals
    }
  }
  if (typeof window !== "undefined") {
    const win = window as unknown as {
      __PORTUS_ANDROID_STORAGE_GRANTED__?: boolean;
      __PORTUS_ANDROID_STORAGE_PATH__?: string;
    };
    if (typeof win.__PORTUS_ANDROID_STORAGE_GRANTED__ === "boolean") {
      return {
        available: true,
        granted: win.__PORTUS_ANDROID_STORAGE_GRANTED__,
        path: win.__PORTUS_ANDROID_STORAGE_PATH__ || "/storage/emulated/0",
      };
    }
  }
  return { available: false, granted: false, path: "/storage/emulated/0" };
}

export function requestAndroidStoragePermission(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge) return false;
  try {
    bridge.requestStoragePermission();
    return true;
  } catch {
    return false;
  }
}

export function onAndroidStoragePermissionChange(
  handler: (state: { granted: boolean; path: string }) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (evt: Event) => {
    const detail = (evt as CustomEvent<{ granted?: boolean; path?: string }>)
      .detail;
    handler({
      granted: Boolean(detail?.granted),
      path: detail?.path || "/storage/emulated/0",
    });
  };
  window.addEventListener("portus:storage-permission", listener);
  return () => {
    window.removeEventListener("portus:storage-permission", listener);
  };
}

export function sftpWebUploadFiles(
  sftpId: string,
  remoteDir: string,
  files: FileList | File[]
): Promise<number> {
  if (isTauriRuntime()) {
    throw new Error("sftpWebUploadFiles is only used in Web browser mode.");
  }
  return webSftpUploadFiles(sftpId, remoteDir, files);
}

export function sftpWebUploadFile(
  sftpId: string,
  transferId: string,
  remoteDir: string,
  file: File,
  relativePath?: string
): Promise<number> {
  if (isTauriRuntime()) {
    throw new Error("sftpWebUploadFile is only used in Web browser mode.");
  }
  return webSftpUploadFile(sftpId, transferId, remoteDir, file, relativePath);
}

export function sftpWebDownloadUrl(sftpId: string, remotePath: string): string {
  return webSftpDownloadUrl(sftpId, remotePath);
}

export function sftpWebEnsureAuth(): Promise<string> {
  return ensureFreshAccessToken();
}

// ============================================================================
// Tunnel Commands
// ============================================================================

export function tunnelRuleList(): Promise<PortForwardRule[]> {
  return invokeCmd("tunnel_rule_list", undefined, () => webTunnelRuleList());
}

export function tunnelRuleSave(
  rule: PortForwardRule
): Promise<PortForwardRule> {
  return invokeCmd("tunnel_rule_save", { rule }, () => webTunnelRuleSave(rule));
}

export function tunnelRuleDelete(id: string): Promise<void> {
  return invokeCmd("tunnel_rule_delete", { id }, () => webTunnelRuleDelete(id));
}

export function tunnelStart(ruleId: string): Promise<TunnelStats> {
  return invokeCmd("tunnel_start", { ruleId }, () => webTunnelStart(ruleId));
}

export function tunnelStop(ruleId: string): Promise<TunnelStats> {
  return invokeCmd("tunnel_stop", { ruleId }, () => webTunnelStop(ruleId));
}

export function tunnelStatusList(): Promise<TunnelStats[]> {
  return invokeCmd("tunnel_status_list", undefined, () => webTunnelStatusList());
}

// ============================================================================
// Sync Commands
// ============================================================================

export function syncCheckHealth(serverUrl: string): Promise<ServerHealth> {
  return invokeCmd("sync_check_health", { serverUrl }, () =>
    webSyncCheckHealth(serverUrl)
  );
}

export function syncRegister(
  serverUrl: string,
  email: string,
  masterPassword: string,
  deviceName?: string
): Promise<SyncStatus> {
  return invokeCmd(
    "sync_register",
    { serverUrl, email, masterPassword, deviceName: deviceName ?? null },
    () => {
      throw new Error(
        "Public registration is disabled. Accounts are created by your administrator."
      );
    }
  );
}

export function syncLogin(
  serverUrl: string,
  email: string,
  masterPassword: string,
  deviceName?: string
): Promise<SyncStatus> {
  return invokeCmd(
    "sync_login",
    { serverUrl, email, masterPassword, deviceName: deviceName ?? null },
    () => webSyncLogin(email, masterPassword, deviceName ?? "")
  );
}

export function syncLogout(): Promise<SyncStatus> {
  return invokeCmd("sync_logout", undefined, () => webSyncLogout());
}

export function syncNow(): Promise<SyncResult> {
  return invokeCmd("sync_now", undefined, () => webSyncNow());
}

export function syncStatus(): Promise<SyncStatus> {
  return invokeCmd("sync_status", undefined, () => webSyncStatus());
}

export function syncRefreshProfile(): Promise<SyncStatus> {
  return invokeCmd("sync_refresh_profile", undefined, () =>
    webSyncRefreshProfile()
  );
}

export function syncListDevices(): Promise<SyncDevice[]> {
  return invokeCmd("sync_list_devices", undefined, () => webSyncListDevices());
}

export function syncRevokeDevice(deviceId: string): Promise<void> {
  return invokeCmd("sync_revoke_device", { deviceId }, () =>
    webSyncRevokeDevice(deviceId)
  );
}

export function syncDeleteDevice(deviceId: string): Promise<void> {
  return invokeCmd("sync_delete_device", { deviceId }, () =>
    webSyncDeleteDevice(deviceId)
  );
}

// ============================================================================
// Sync API Bridge, Auth Password Rotation & Admin Commands (Web + Tauri)
// ============================================================================

export async function syncApiRequest<T = unknown>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  if (isTauriRuntime()) {
    return tauriInvoke<T>("sync_api_request", {
      method,
      path,
      body: body ?? null,
    });
  }
  return webApiRequest<T>(method, path, body);
}

interface AdminUserWire {
  id: string;
  email: string;
  display_name: string;
  role: string;
  disabled: boolean;
  must_change_password: boolean;
  device_count: number;
  sync_cursor: number;
  created_at: string;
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

function mapAdminUser(raw: AdminUserWire): AdminUserSummary {
  return {
    id: raw.id,
    email: raw.email,
    displayName: raw.display_name ?? "",
    role: raw.role || "user",
    disabled: Boolean(raw.disabled),
    mustChangePassword: Boolean(raw.must_change_password),
    deviceCount: raw.device_count ?? 0,
    syncCursor: raw.sync_cursor ?? 0,
    createdAt: raw.created_at,
  };
}

export async function authChangePassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  if (!isTauriRuntime()) {
    return webAuthChangePassword(currentPassword, newPassword);
  }
  await tauriInvoke<SyncStatus>("sync_change_password", {
    currentPassword,
    newPassword,
  });
}

export async function adminListUsers(): Promise<AdminUserSummary[]> {
  const resp = await syncApiRequest<{ users: AdminUserWire[] }>(
    "GET",
    "/api/v1/admin/users"
  );
  return (resp?.users ?? []).map(mapAdminUser);
}

export async function adminCreateUser(
  input: AdminCreateUserInput
): Promise<AdminUserSummary> {
  const creds = await deriveNewUserKdfCredentials(input.password);
  const created = await syncApiRequest<AdminUserWire>(
    "POST",
    "/api/v1/admin/users",
    {
      email: input.email.trim().toLowerCase(),
      display_name: (input.displayName ?? "").trim(),
      role: input.role,
      auth_verifier: creds.auth_verifier,
      kdf_salt: creds.kdf_salt,
      kdf_params: creds.kdf_params,
      must_change_password: input.mustChangePassword ?? true,
    }
  );
  return mapAdminUser(created);
}

export async function adminUpdateUser(
  userId: string,
  input: AdminUpdateUserInput
): Promise<AdminUserSummary> {
  const body: Record<string, unknown> = {};
  if (input.displayName !== undefined) {
    body.display_name = input.displayName.trim();
  }
  if (input.role !== undefined) {
    body.role = input.role;
  }
  if (input.disabled !== undefined) {
    body.disabled = input.disabled;
  }
  const updated = await syncApiRequest<AdminUserWire>(
    "PATCH",
    `/api/v1/admin/users/${encodeURIComponent(userId)}`,
    body
  );
  return mapAdminUser(updated);
}

export async function adminResetUserPassword(
  userId: string,
  input: AdminResetPasswordInput
): Promise<AdminUserSummary> {
  const creds = await deriveNewUserKdfCredentials(input.password);
  const updated = await syncApiRequest<AdminUserWire>(
    "POST",
    `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
    {
      auth_verifier: creds.auth_verifier,
      kdf_salt: creds.kdf_salt,
      kdf_params: creds.kdf_params,
      clear_vault: input.clearVault,
      must_change_password: input.mustChangePassword ?? true,
    }
  );
  return mapAdminUser(updated);
}

export async function adminDeleteUser(userId: string): Promise<void> {
  await syncApiRequest(
    "DELETE",
    `/api/v1/admin/users/${encodeURIComponent(userId)}`
  );
}

export async function adminListUserDevices(
  userId: string
): Promise<SyncDevice[]> {
  const resp = await syncApiRequest<{ devices: ServerDeviceWire[] }>(
    "GET",
    `/api/v1/admin/users/${encodeURIComponent(userId)}/devices`
  );
  return (resp?.devices ?? []).map((d) => ({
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

export async function adminRevokeUserDevice(
  userId: string,
  deviceId: string
): Promise<void> {
  await syncApiRequest(
    "DELETE",
    `/api/v1/admin/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(
      deviceId
    )}`
  );
}

export async function adminDeleteUserDevice(
  userId: string,
  deviceId: string
): Promise<void> {
  await syncApiRequest(
    "DELETE",
    `/api/v1/admin/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(
      deviceId
    )}/permanent`
  );
}

// ============================================================================
// Settings / Updater / Platform Commands
// ============================================================================

export function settingsGet(): Promise<AppSettings> {
  return invokeCmd("settings_get", undefined, () => webSettingsGet());
}

export function settingsSave(settings: AppSettings): Promise<AppSettings> {
  return invokeCmd("settings_save", { settings }, () =>
    webSettingsSave(settings)
  );
}

export function vaultImportAtomic(
  bundle: VaultImportBundle
): Promise<VaultImportReport> {
  return invokeCmd("vault_import_atomic", { bundle }, () =>
    webVaultImportAtomic(bundle)
  );
}

export function vaultExportSaveFile(
  filename: string,
  content: string
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return Promise.resolve(null);
  }
  return tauriInvoke<string>("vault_export_save_file", { filename, content });
}

export function appSaveServerUrl(serverUrl: string): Promise<void> {
  return invokeCmd("app_save_server_url", { serverUrl }, () => undefined);
}

export function updaterCheck(
  serverUrl?: string | null
): Promise<UpdateInfo> {
  return invokeCmd("updater_check", { serverUrl: serverUrl ?? null }, () =>
    webUpdaterCheck()
  );
}

export function updaterDownloadAndInstall(
  serverUrl?: string | null
): Promise<void> {
  return invokeCmd(
    "updater_download_and_install",
    { serverUrl: serverUrl ?? null },
    () => {
      throw new Error("Updater is only available in desktop Tauri builds.");
    }
  );
}

export function appPlatformInfo(): Promise<PlatformInfo> {
  return invokeCmd("app_platform_info", undefined, () => webPlatformInfo());
}

export function windowSetTheme(isDark: boolean): Promise<void> {
  return invokeCmd("window_set_theme", { isDark }, () => undefined);
}

export async function appRelaunch(): Promise<void> {
  if (isTauriRuntime()) {
    await tauriRelaunch();
  } else {
    window.location.reload();
  }
}

// ============================================================================
// Typed Event Subscriptions (Contract B)
// ============================================================================

export const onTerminalData = (cb: (payload: TerminalDataEvent) => void) =>
  listenEvent<TerminalDataEvent>("terminal:data", cb);

export const onTerminalStatus = (
  cb: (payload: TerminalStatusEvent) => void
) => listenEvent<TerminalStatusEvent>("terminal:status", cb);

export const onSftpProgress = (cb: (payload: SftpProgressEvent) => void) =>
  listenEvent<SftpProgressEvent>("sftp:progress", cb);

export const onTunnelStats = (cb: (payload: TunnelStatsEvent) => void) =>
  listenEvent<TunnelStatsEvent>("tunnel:stats", cb);

export const onSyncUpdated = (cb: (payload: SyncUpdatedEvent) => void) =>
  listenEvent<SyncUpdatedEvent>("sync:updated", cb);

export const onSyncStatus = (cb: (payload: SyncStatus) => void) =>
  listenEvent<SyncStatus>("sync:status", cb);

export const onUpdaterProgress = (
  cb: (payload: UpdaterProgressEvent) => void
) => listenEvent<UpdaterProgressEvent>("updater:progress", cb);

export const onAuthRevoked = (cb: (payload: AuthRevokedEvent) => void) =>
  listenEvent<AuthRevokedEvent>("auth:revoked", cb);
