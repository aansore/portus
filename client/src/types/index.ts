export type HostProtocol = "ssh" | "mosh";
export type HostAuthType = "password" | "key" | "certificate" | "agent";
export type ProxyType = "none" | "http" | "socks5";
export type SshKeyType = "ed25519" | "rsa" | "ecdsa";
export type ForwardType = "local" | "remote" | "dynamic";
export type TerminalProtocol = "ssh" | "local" | "mosh";
export type TerminalStatusState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error";

export interface Host {
  id: string;
  name: string;
  hostname: string;
  port: number;
  username: string;
  groupId?: string | null;
  tags: string[];
  pinned: boolean;
  protocol: HostProtocol;
  authType: HostAuthType;
  password?: string | null;
  keyId?: string | null;
  certificate?: string | null;
  jumpHostId?: string | null;
  proxyType: ProxyType;
  proxyHost?: string | null;
  proxyPort?: number | null;
  proxyUsername?: string | null;
  proxyPassword?: string | null;
  agentForwarding: boolean;
  keepaliveIntervalSecs: number;
  autoReconnect: boolean;
  notes?: string | null;
  icon?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HostGroup {
  id: string;
  name: string;
  parentId?: string | null;
  icon?: string | null;
  color?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SshKey {
  id: string;
  name: string;
  keyType: SshKeyType;
  publicKey: string;
  privateKey: string;
  passphrase?: string | null;
  certificate?: string | null;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface Snippet {
  id: string;
  name: string;
  groupName: string;
  command: string;
  description?: string | null;
  variables: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PortForwardRule {
  id: string;
  name: string;
  hostId: string;
  forwardType: ForwardType;
  bindAddress: string;
  bindPort: number;
  targetHost?: string | null;
  targetPort?: number | null;
  autoStart: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionHistory {
  id: string;
  hostId?: string | null;
  hostName: string;
  hostname: string;
  port: number;
  username: string;
  protocol: string;
  connectedAt: string;
  durationSecs?: number | null;
  status: string;
  updatedAt?: string;
}

export interface SftpEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  permissions: string;
  mode: number;
  modifiedAt: string;
}

export type AppLanguage = "en" | "zh";
export type TerminalCursorStyle = "block" | "underline" | "bar";
export type UiThemeMode = "system" | "light" | "dark";

export interface AppSettings {
  theme: string;
  fontFamily: string;
  fontSize: number;
  copyOnSelect: boolean;
  scrollback: number;
  customServerUrl: string;
  autoCheckUpdates: boolean;
  virtualKeyboardKeys: string[];
  language: AppLanguage;
  cursorStyle: TerminalCursorStyle;
  uiTheme: UiThemeMode;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  savedServerUrl?: string | null;
  lockTimeoutMinutes?: number | null;
  reloginRequired?: boolean;
  reloginReason?: string | null;
  sessionExpiresAt?: string | null;
}

export interface AuthRevokedEvent {
  reason: string;
}

export interface SshConfigImportResult {
  importedCount: number;
  hosts: Host[];
  warnings: string[];
}

export interface KeyDeployResult {
  success: boolean;
  message: string;
}

export interface SnippetExecHostResult {
  hostId: string;
  hostName: string;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  error?: string | null;
}

export interface TerminalSessionInfo {
  sessionId: string;
  protocol: TerminalProtocol;
  hostName?: string | null;
  moshPort?: number | null;
  moshKey?: string | null;
}

export interface SftpOpenResult {
  sftpId: string;
  homeDir: string;
}

export interface SftpListResult {
  path: string;
  entries: SftpEntry[];
}

export interface TunnelStats {
  ruleId: string;
  active: boolean;
  activeConnections: number;
  bytesTx: number;
  bytesRx: number;
  startedAt?: string | null;
  error?: string | null;
}

export interface SyncStatus {
  configured: boolean;
  loggedIn: boolean;
  serverUrl?: string | null;
  email?: string | null;
  deviceId?: string | null;
  deviceName?: string | null;
  role?: "admin" | "user" | string | null;
  displayName?: string | null;
  mustChangePassword?: boolean;
  lastSyncedAt?: string | null;
  serverCursor: number;
  syncing: boolean;
  wsConnected: boolean;
  lastError?: string | null;
  offline?: boolean;
  offlineReason?: "unreachable" | "timeout" | "auth_failed" | "network_offline" | null;
  pendingChanges?: number;
}

export interface KdfParams {
  memory_kib: number;
  iterations: number;
  parallelism: number;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  displayName: string;
  role: "admin" | "user" | string;
  disabled: boolean;
  mustChangePassword: boolean;
  deviceCount: number;
  syncCursor: number;
  createdAt: string;
}

export interface AdminCreateUserInput {
  email: string;
  displayName?: string;
  role: "admin" | "user";
  password: string;
  mustChangePassword?: boolean;
}

export interface AdminUpdateUserInput {
  displayName?: string;
  role?: "admin" | "user";
  disabled?: boolean;
}

export interface AdminResetPasswordInput {
  password: string;
  clearVault: boolean;
  mustChangePassword?: boolean;
}

export interface ServerHealth {
  status: string;
  db: string;
  serverUrl: string;
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  conflictsResolved: number;
  serverCursor: number;
  syncedAt: string;
}

export interface SyncDevice {
  id: string;
  name: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  lastSeenAt: string;
  createdAt: string;
  revoked: boolean;
  isCurrent: boolean;
}

export interface UpdateInfo {
  supported: boolean;
  available: boolean;
  currentVersion?: string | null;
  version?: string | null;
  notes?: string | null;
  pubDate?: string | null;
  url?: string | null;
}

export interface PlatformInfo {
  os: string;
  arch: string;
  isMobile: boolean;
  isDesktop: boolean;
  appVersion: string;
}

// Tauri Event Payloads (Contract B)
export interface TerminalDataEvent {
  sessionId: string;
  dataBase64: string;
}

export interface TerminalStatusEvent {
  sessionId: string;
  status: TerminalStatusState;
  message?: string | null;
}

export interface SftpProgressEvent {
  transferId: string;
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  bytesTransferred: number;
  totalBytes: number;
  status: "running" | "completed" | "error";
  error?: string | null;
}

export type TunnelStatsEvent = TunnelStats;

export type SyncUpdatedEvent = SyncResult;

export interface UpdaterProgressEvent {
  downloaded: number;
  total?: number | null;
  status: "downloading" | "ready" | "error";
  error?: string | null;
}

// Frontend Workspace & Split-Pane Models
export type ActiveSection =
  | "hosts"
  | "terminal"
  | "sftp"
  | "keychain"
  | "tunnels"
  | "snippets"
  | "admin"
  | "settings"
  | "more";

export type MobileSettingsFocus =
  | "all"
  | "terminal"
  | "session"
  | "sync"
  | "data"
  | "password"
  | "about";

export interface VaultImportBundle {
  groups: HostGroup[];
  hosts: Host[];
  keys: SshKey[];
  snippets: Snippet[];
  tunnels: PortForwardRule[];
  settings?: AppSettings | null;
}

export interface VaultImportReport {
  groupsWritten: number;
  hostsWritten: number;
  keysWritten: number;
  snippetsWritten: number;
  tunnelsWritten: number;
  settingsApplied: boolean;
}

export interface TerminalSessionMeta {
  sessionId: string;
  title: string;
  protocol: TerminalProtocol;
  hostId?: string | null;
  hostName?: string | null;
  status: TerminalStatusState;
  statusMessage?: string | null;
  moshPort?: number | null;
  moshKey?: string | null;
  createdAt: string;
}

export type SplitDirection = "horizontal" | "vertical";

export type SplitPaneNode =
  | {
      type: "leaf";
      paneId: string;
      sessionId: string;
    }
  | {
      type: "split";
      id: string;
      direction: SplitDirection;
      ratio: number; // 0.1 .. 0.9
      first: SplitPaneNode;
      second: SplitPaneNode;
    };

export interface TerminalTab {
  id: string;
  title: string;
  root: SplitPaneNode;
  focusedPaneId: string;
}

export interface SftpTransferItem {
  transferId: string;
  sftpId: string;
  direction: "upload" | "download";
  localPath: string;
  remotePath: string;
  fileName: string;
  bytesTransferred: number;
  totalBytes: number;
  status: "queued" | "running" | "completed" | "error";
  error?: string | null;
  startedAt: string;
}
