import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import { relaunch as tauriRelaunch } from "@tauri-apps/plugin-process";
import type {
  AppSettings,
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
// Browser Preview Fallback Store (used ONLY when running outside Tauri)
// ============================================================================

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

const DEFAULT_SETTINGS: AppSettings = {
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

interface BrowserPreviewState {
  vaultStatus: VaultStatus;
  hosts: Host[];
  groups: HostGroup[];
  keys: SshKey[];
  snippets: Snippet[];
  tunnels: PortForwardRule[];
  tunnelStats: Record<string, TunnelStats>;
  history: ConnectionHistory[];
  settings: AppSettings;
  syncStatus: SyncStatus;
  devices: SyncDevice[];
  remoteFiles: Record<string, Record<string, string>>;
}

const nowIso = () => new Date().toISOString();

const previewState: BrowserPreviewState = {
  vaultStatus: {
    initialized: true,
    unlocked: false,
    biometricEnabled: false,
    biometricAvailable: false,
  },
  groups: [
    {
      id: "grp-prod",
      name: "Production",
      parentId: null,
      icon: "server",
      color: "#10b981",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    {
      id: "grp-prod-eu",
      name: "EU-Central",
      parentId: "grp-prod",
      icon: "globe",
      color: "#38bdf8",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    {
      id: "grp-staging",
      name: "Staging",
      parentId: null,
      icon: "layers",
      color: "#f59e0b",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ],
  hosts: [
    {
      id: "host-bastion",
      name: "eu-bastion-01",
      hostname: "198.51.100.14",
      port: 22,
      username: "ops",
      groupId: "grp-prod-eu",
      tags: ["bastion", "edge"],
      pinned: true,
      protocol: "ssh",
      authType: "key",
      keyId: "key-demo-ed25519",
      proxyType: "none",
      agentForwarding: true,
      keepaliveIntervalSecs: 30,
      autoReconnect: true,
      notes: "Primary EU edge jump host (Preview sample)",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    {
      id: "host-app",
      name: "prod-api-02",
      hostname: "10.24.0.18",
      port: 22,
      username: "deploy",
      groupId: "grp-prod-eu",
      tags: ["api", "docker"],
      pinned: true,
      protocol: "ssh",
      authType: "key",
      keyId: "key-demo-ed25519",
      jumpHostId: "host-bastion",
      proxyType: "none",
      agentForwarding: false,
      keepaliveIntervalSecs: 30,
      autoReconnect: true,
      notes: "Reached via eu-bastion-01",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    {
      id: "host-mosh",
      name: "mobile-devbox",
      hostname: "dev.portus.local",
      port: 22,
      username: "dev",
      groupId: "grp-staging",
      tags: ["mosh", "dev"],
      pinned: false,
      protocol: "mosh",
      authType: "agent",
      proxyType: "none",
      agentForwarding: true,
      keepaliveIntervalSecs: 15,
      autoReconnect: true,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ],
  keys: [
    {
      id: "key-demo-ed25519",
      name: "Workstation Ed25519",
      keyType: "ed25519",
      publicKey:
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPortusPreviewDemoKeyMaterial000000000000 ops@portus",
      privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\n(preview-key-redacted)\n-----END OPENSSH PRIVATE KEY-----",
      fingerprint: "SHA256:p0rTu5Ed25519Pr3v13wF1ng3rPr1ntDemo",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ],
  snippets: [
    {
      id: "snip-docker",
      name: "Docker Container Health",
      groupName: "Operations",
      command: "docker ps --filter 'name={{service}}' --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'",
      description: "Inspect running containers for a service",
      variables: ["service"],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
    {
      id: "snip-journal",
      name: "Tail Systemd Unit",
      groupName: "Diagnostics",
      command: "journalctl -u {{unit}} -n {{lines}} --no-pager",
      description: "Inspect recent logs for a systemd service",
      variables: ["unit", "lines"],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ],
  tunnels: [
    {
      id: "tun-pg",
      name: "Prod Postgres Tunnel",
      hostId: "host-app",
      forwardType: "local",
      bindAddress: "127.0.0.1",
      bindPort: 15432,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: false,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    },
  ],
  tunnelStats: {},
  history: [
    {
      id: "hist-1",
      hostId: "host-bastion",
      hostName: "eu-bastion-01",
      hostname: "198.51.100.14",
      port: 22,
      username: "ops",
      protocol: "ssh",
      connectedAt: nowIso(),
      durationSecs: 420,
      status: "disconnected",
    },
  ],
  settings: { ...DEFAULT_SETTINGS },
  syncStatus: {
    configured: false,
    loggedIn: false,
    serverCursor: 0,
    syncing: false,
    wsConnected: false,
  },
  devices: [
    {
      id: "dev-browser-preview",
      name: "Browser Preview Session",
      platform: "web",
      osVersion: navigator.platform || "browser",
      appVersion: "0.1.1",
      lastSeenAt: nowIso(),
      createdAt: nowIso(),
      revoked: false,
      isCurrent: true,
    },
  ],
  remoteFiles: {
    "/home/ops": {
      ".bashrc": "# ~/.bashrc: executed by bash(1) for non-login shells.\nexport EDITOR=nvim\n",
      "deploy.yml": "service: portus-api\nreplicas: 3\nregion: eu-central-1\n",
    },
  },
};

type ListenerCallback<T> = (payload: T) => void;
const previewListeners = new Map<string, Set<ListenerCallback<unknown>>>();

function emitPreviewEvent<T>(eventName: string, payload: T): void {
  const callbacks = previewListeners.get(eventName);
  if (!callbacks) return;
  for (const cb of callbacks) {
    try {
      cb(payload);
    } catch {
      // ignore listener errors in preview
    }
  }
}

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

// ============================================================================
// Typed IPC Invoke & Event Wrapper Helpers
// ============================================================================

async function invokeCmd<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (isTauriRuntime()) {
    return tauriInvoke<T>(command, args);
  }
  return await fallback();
}

export async function listenEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return tauriListen<T>(eventName, (event) => handler(event.payload));
  }
  let set = previewListeners.get(eventName);
  if (!set) {
    set = new Set();
    previewListeners.set(eventName, set);
  }
  const wrapped = handler as ListenerCallback<unknown>;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}

// ============================================================================
// Vault Commands
// ============================================================================

export function vaultStatus(): Promise<VaultStatus> {
  return invokeCmd("vault_status", undefined, () => ({
    ...previewState.vaultStatus,
  }));
}

export function vaultSetup(masterPassword: string): Promise<VaultStatus> {
  return invokeCmd("vault_setup", { masterPassword }, () => {
    if (masterPassword.length < 4) {
      throw new Error("Master password must be at least 4 characters.");
    }
    previewState.vaultStatus = {
      ...previewState.vaultStatus,
      initialized: true,
      unlocked: true,
    };
    return { ...previewState.vaultStatus };
  });
}

export function vaultUnlock(masterPassword: string): Promise<VaultStatus> {
  return invokeCmd("vault_unlock", { masterPassword }, () => {
    if (!masterPassword) {
      throw new Error("Master password is required.");
    }
    previewState.vaultStatus = {
      ...previewState.vaultStatus,
      unlocked: true,
    };
    return { ...previewState.vaultStatus };
  });
}

export function vaultUnlockBiometric(): Promise<VaultStatus> {
  return invokeCmd("vault_unlock_biometric", undefined, () => {
    previewState.vaultStatus = {
      ...previewState.vaultStatus,
      unlocked: true,
    };
    return { ...previewState.vaultStatus };
  });
}

export function vaultSetBiometric(enabled: boolean): Promise<VaultStatus> {
  return invokeCmd("vault_set_biometric", { enabled }, () => {
    previewState.vaultStatus = {
      ...previewState.vaultStatus,
      biometricEnabled: enabled,
    };
    return { ...previewState.vaultStatus };
  });
}

export function vaultLock(): Promise<VaultStatus> {
  return invokeCmd("vault_lock", undefined, () => {
    previewState.vaultStatus = {
      ...previewState.vaultStatus,
      unlocked: false,
    };
    return { ...previewState.vaultStatus };
  });
}

// ============================================================================
// Hosts / Groups / History / SSH Config Commands
// ============================================================================

export function hostList(): Promise<Host[]> {
  return invokeCmd("host_list", undefined, () => [...previewState.hosts]);
}

export function hostSave(host: Host): Promise<Host> {
  return invokeCmd("host_save", { host }, () => {
    const saved: Host = {
      ...host,
      id: host.id || makeId("host"),
      createdAt: host.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    const idx = previewState.hosts.findIndex((h) => h.id === saved.id);
    if (idx >= 0) {
      previewState.hosts[idx] = saved;
    } else {
      previewState.hosts.unshift(saved);
    }
    return saved;
  });
}

export function hostDelete(id: string): Promise<void> {
  return invokeCmd("host_delete", { id }, () => {
    previewState.hosts = previewState.hosts.filter((h) => h.id !== id);
  });
}

export function groupList(): Promise<HostGroup[]> {
  return invokeCmd("group_list", undefined, () => [...previewState.groups]);
}

export function groupSave(group: HostGroup): Promise<HostGroup> {
  return invokeCmd("group_save", { group }, () => {
    const saved: HostGroup = {
      ...group,
      id: group.id || makeId("grp"),
      createdAt: group.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    const idx = previewState.groups.findIndex((g) => g.id === saved.id);
    if (idx >= 0) {
      previewState.groups[idx] = saved;
    } else {
      previewState.groups.push(saved);
    }
    return saved;
  });
}

export function groupDelete(id: string): Promise<void> {
  return invokeCmd("group_delete", { id }, () => {
    previewState.groups = previewState.groups.filter((g) => g.id !== id);
    previewState.hosts = previewState.hosts.map((h) =>
      h.groupId === id ? { ...h, groupId: null } : h
    );
  });
}

export function historyList(limit = 50): Promise<ConnectionHistory[]> {
  return invokeCmd("history_list", { limit }, () =>
    previewState.history.slice(0, limit)
  );
}

export function sshConfigImport(content: string): Promise<SshConfigImportResult> {
  return invokeCmd("ssh_config_import", { content }, () => {
    const blocks = content.split(/\n(?=Host\s+)/i);
    const imported: Host[] = [];
    for (const block of blocks) {
      const aliasMatch = block.match(/^Host\s+([^\s#*?]+)/im);
      if (!aliasMatch) continue;
      const hostNameMatch = block.match(/^\s*HostName\s+(\S+)/im);
      const userMatch = block.match(/^\s*User\s+(\S+)/im);
      const portMatch = block.match(/^\s*Port\s+(\d+)/im);
      const newHost: Host = {
        id: makeId("host"),
        name: aliasMatch[1],
        hostname: hostNameMatch?.[1] ?? aliasMatch[1],
        port: portMatch ? Number(portMatch[1]) : 22,
        username: userMatch?.[1] ?? "root",
        groupId: null,
        tags: ["imported"],
        pinned: false,
        protocol: "ssh",
        authType: "agent",
        proxyType: "none",
        agentForwarding: /ForwardAgent\s+yes/i.test(block),
        keepaliveIntervalSecs: 30,
        autoReconnect: true,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      previewState.hosts.push(newHost);
      imported.push(newHost);
    }
    return {
      importedCount: imported.length,
      hosts: imported,
      warnings:
        imported.length === 0
          ? ["No concrete Host entries found in SSH config."]
          : [],
    };
  });
}

export function sshConfigExport(): Promise<string> {
  return invokeCmd("ssh_config_export", undefined, () =>
    previewState.hosts
      .map(
        (h) =>
          `Host ${h.name}\n  HostName ${h.hostname}\n  User ${h.username}\n  Port ${h.port}${
            h.agentForwarding ? "\n  ForwardAgent yes" : ""
          }`
      )
      .join("\n\n")
  );
}

// ============================================================================
// Keychain Commands
// ============================================================================

export function keyList(): Promise<SshKey[]> {
  return invokeCmd("key_list", undefined, () => [...previewState.keys]);
}

export function keySave(key: SshKey): Promise<SshKey> {
  return invokeCmd("key_save", { key }, () => {
    const saved: SshKey = {
      ...key,
      id: key.id || makeId("key"),
      fingerprint:
        key.fingerprint ||
        `SHA256:${Math.random().toString(36).slice(2, 18)}`,
      createdAt: key.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    const idx = previewState.keys.findIndex((k) => k.id === saved.id);
    if (idx >= 0) {
      previewState.keys[idx] = saved;
    } else {
      previewState.keys.unshift(saved);
    }
    return saved;
  });
}

export function keyDelete(id: string): Promise<void> {
  return invokeCmd("key_delete", { id }, () => {
    previewState.keys = previewState.keys.filter((k) => k.id !== id);
  });
}

export function keyGenerateEd25519(
  name: string,
  passphrase: string | null,
  comment: string | null
): Promise<SshKey> {
  return invokeCmd(
    "key_generate_ed25519",
    { name, passphrase, comment },
    () => {
      const suffix = comment || "portus";
      const created: SshKey = {
        id: makeId("key"),
        name,
        keyType: "ed25519",
        publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${Math.random()
          .toString(36)
          .slice(2, 18)
          .padEnd(20, "A")} ${suffix}`,
        privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n(preview generated ed25519 key for ${name})\n-----END OPENSSH PRIVATE KEY-----`,
        passphrase,
        fingerprint: `SHA256:${Math.random().toString(36).slice(2, 18)}`,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      previewState.keys.unshift(created);
      return created;
    }
  );
}

export function keyDeployPublicKey(
  hostId: string,
  keyId: string
): Promise<KeyDeployResult> {
  return invokeCmd("key_deploy_public_key", { hostId, keyId }, () => {
    const host = previewState.hosts.find((h) => h.id === hostId);
    const key = previewState.keys.find((k) => k.id === keyId);
    return {
      success: true,
      message: `Preview: deployed "${key?.name ?? keyId}" to ${
        host ? `${host.username}@${host.hostname}` : hostId
      } (~/.ssh/authorized_keys).`,
    };
  });
}

// ============================================================================
// Snippets Commands
// ============================================================================

export function snippetList(): Promise<Snippet[]> {
  return invokeCmd("snippet_list", undefined, () => [...previewState.snippets]);
}

export function snippetSave(snippet: Snippet): Promise<Snippet> {
  return invokeCmd("snippet_save", { snippet }, () => {
    const saved: Snippet = {
      ...snippet,
      id: snippet.id || makeId("snip"),
      createdAt: snippet.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    const idx = previewState.snippets.findIndex((s) => s.id === saved.id);
    if (idx >= 0) {
      previewState.snippets[idx] = saved;
    } else {
      previewState.snippets.unshift(saved);
    }
    return saved;
  });
}

export function snippetDelete(id: string): Promise<void> {
  return invokeCmd("snippet_delete", { id }, () => {
    previewState.snippets = previewState.snippets.filter((s) => s.id !== id);
  });
}

export function snippetExecOnHosts(
  snippetId: string,
  hostIds: string[],
  variables: Record<string, string>
): Promise<SnippetExecHostResult[]> {
  return invokeCmd(
    "snippet_exec_on_hosts",
    { snippetId, hostIds, variables },
    () => {
      const snip = previewState.snippets.find((s) => s.id === snippetId);
      let rendered = snip?.command ?? "";
      for (const [k, v] of Object.entries(variables)) {
        rendered = rendered.split(`{{${k}}}`).join(v);
      }
      return hostIds.map((hid) => {
        const host = previewState.hosts.find((h) => h.id === hid);
        return {
          hostId: hid,
          hostName: host?.name ?? hid,
          exitCode: 0,
          stdout: `[preview ${host?.username ?? "ops"}@${
            host?.hostname ?? hid
          }] $ ${rendered}\nOK (simulated browser preview execution)\n`,
          stderr: "",
          error: null,
        };
      });
    }
  );
}

// ============================================================================
// Terminal Commands (SSH, Local PTY, Mosh)
// ============================================================================

function spawnPreviewTerminalEvents(
  sessionId: string,
  banner: string
): void {
  setTimeout(() => {
    emitPreviewEvent<TerminalStatusEvent>("terminal:status", {
      sessionId,
      status: "connected",
      message: "Browser preview shell connected",
    });
    emitPreviewEvent<TerminalDataEvent>("terminal:data", {
      sessionId,
      dataBase64: utf8ToBase64(banner),
    });
  }, 60);
}

export function sshConnect(
  hostId: string,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("ssh_connect", { hostId, cols, rows }, () => {
    const host = previewState.hosts.find((h) => h.id === hostId);
    const sessionId = makeId("sess");
    const hostName = host?.name ?? hostId;
    if (host) {
      previewState.history.unshift({
        id: makeId("hist"),
        hostId: host.id,
        hostName: host.name,
        hostname: host.hostname,
        port: host.port,
        username: host.username,
        protocol: "ssh",
        connectedAt: nowIso(),
        status: "connected",
      });
    }
    spawnPreviewTerminalEvents(
      sessionId,
      `\r\n\x1b[1;36mPortus SSH Preview\x1b[0m -> ${
        host ? `${host.username}@${host.hostname}:${host.port}` : hostId
      } (${cols}x${rows})\r\n\x1b[90mRunning in browser preview mode. Launch via Tauri for live SSH.\x1b[0m\r\n\r\n\x1b[32m${
        host?.username ?? "ops"
      }@${hostName}\x1b[0m:\x1b[34m~\x1b[0m$ `
    );
    return {
      sessionId,
      protocol: "ssh",
      hostName,
    };
  });
}

export function localPtyOpen(
  shell: string | null,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("local_pty_open", { shell, cols, rows }, () => {
    const sessionId = makeId("local");
    spawnPreviewTerminalEvents(
      sessionId,
      `\r\n\x1b[1;32mPortus Local Terminal Preview\x1b[0m (${
        shell || "default shell"
      }, ${cols}x${rows})\r\n\x1b[90mBrowser preview echo shell ready.\x1b[0m\r\n\r\n\x1b[36mlocal\x1b[0m:\x1b[34m~\x1b[0m$ `
    );
    return {
      sessionId,
      protocol: "local",
      hostName: "Local Shell",
    };
  });
}

export function moshConnect(
  hostId: string,
  cols: number,
  rows: number
): Promise<TerminalSessionInfo> {
  return invokeCmd("mosh_connect", { hostId, cols, rows }, () => {
    const host = previewState.hosts.find((h) => h.id === hostId);
    const sessionId = makeId("mosh");
    const hostName = host?.name ?? hostId;
    spawnPreviewTerminalEvents(
      sessionId,
      `\r\n\x1b[1;35mPortus Mosh Roaming Preview\x1b[0m -> ${
        host ? `${host.username}@${host.hostname}` : hostId
      } (${cols}x${rows})\r\n\x1b[90mUDP port 60001 | Roaming session descriptor active.\x1b[0m\r\n\r\n\x1b[35m[mosh]\x1b[0m ${
        host?.username ?? "ops"
      }@${hostName}:~$ `
    );
    return {
      sessionId,
      protocol: "mosh",
      hostName,
      moshPort: 60001,
      moshKey: "PreviewMoshKey22Bytes==",
    };
  });
}

export function terminalWrite(sessionId: string, data: string): Promise<void> {
  return invokeCmd("terminal_write", { sessionId, data }, () => {
    // Simple interactive echo for browser preview
    const out = data === "\r" ? "\r\n$ " : data === "\x7f" ? "\b \b" : data;
    emitPreviewEvent<TerminalDataEvent>("terminal:data", {
      sessionId,
      dataBase64: utf8ToBase64(out),
    });
  });
}

export function terminalBroadcastWrite(
  sessionIds: string[],
  data: string
): Promise<void> {
  return invokeCmd("terminal_broadcast_write", { sessionIds, data }, () => {
    const out = data === "\r" ? "\r\n$ " : data === "\x7f" ? "\b \b" : data;
    for (const sessionId of sessionIds) {
      emitPreviewEvent<TerminalDataEvent>("terminal:data", {
        sessionId,
        dataBase64: utf8ToBase64(out),
      });
    }
  });
}

export function terminalResize(
  sessionId: string,
  cols: number,
  rows: number
): Promise<void> {
  return invokeCmd("terminal_resize", { sessionId, cols, rows }, () => {});
}

export function terminalClose(sessionId: string): Promise<void> {
  return invokeCmd("terminal_close", { sessionId }, () => {
    emitPreviewEvent<TerminalStatusEvent>("terminal:status", {
      sessionId,
      status: "disconnected",
      message: "Closed",
    });
  });
}

// ============================================================================
// SFTP Commands
// ============================================================================

export function sftpOpen(hostId: string): Promise<SftpOpenResult> {
  return invokeCmd("sftp_open", { hostId }, () => ({
    sftpId: makeId("sftp"),
    homeDir: "/home/ops",
  }));
}

export function sftpClose(sftpId: string): Promise<void> {
  return invokeCmd("sftp_close", { sftpId }, () => {});
}

export function sftpListDir(
  sftpId: string,
  path: string
): Promise<SftpListResult> {
  return invokeCmd("sftp_list_dir", { sftpId, path }, () => {
    const target = path || "/home/ops";
    const files = previewState.remoteFiles[target] ?? {};
    const dynamicEntries = Object.entries(files).map(([name, content]) => ({
      name,
      path: `${target.replace(/\/$/, "")}/${name}`,
      isDir: false,
      isSymlink: false,
      size: content.length,
      permissions: "-rw-r--r--",
      mode: 0o644,
      modifiedAt: nowIso(),
    }));
    return {
      path: target,
      entries: [
        {
          name: "releases",
          path: `${target.replace(/\/$/, "")}/releases`,
          isDir: true,
          isSymlink: false,
          size: 4096,
          permissions: "drwxr-xr-x",
          mode: 0o755,
          modifiedAt: nowIso(),
        },
        ...dynamicEntries,
      ],
    };
  });
}

export function sftpListLocalDir(
  path?: string | null
): Promise<SftpListResult> {
  return invokeCmd("sftp_list_local_dir", { path: path ?? null }, () => {
    const resolved = path || "/Users/operator";
    return {
      path: resolved,
      entries: [
        {
          name: "Documents",
          path: `${resolved.replace(/\/$/, "")}/Documents`,
          isDir: true,
          isSymlink: false,
          size: 4096,
          permissions: "drwxr-xr-x",
          mode: 0o755,
          modifiedAt: nowIso(),
        },
        {
          name: "portus-backup.tar.gz",
          path: `${resolved.replace(/\/$/, "")}/portus-backup.tar.gz`,
          isDir: false,
          isSymlink: false,
          size: 2_481_920,
          permissions: "-rw-r--r--",
          mode: 0o644,
          modifiedAt: nowIso(),
        },
        {
          name: "nginx.conf",
          path: `${resolved.replace(/\/$/, "")}/nginx.conf`,
          isDir: false,
          isSymlink: false,
          size: 1420,
          permissions: "-rw-r--r--",
          mode: 0o644,
          modifiedAt: nowIso(),
        },
      ],
    };
  });
}

export function sftpReadText(
  sftpId: string,
  remotePath: string
): Promise<string> {
  return invokeCmd("sftp_read_text", { sftpId, remotePath }, () => {
    const slash = remotePath.lastIndexOf("/");
    const dir = remotePath.slice(0, slash) || "/";
    const name = remotePath.slice(slash + 1);
    return (
      previewState.remoteFiles[dir]?.[name] ??
      `# Preview content of ${remotePath}\n`
    );
  });
}

export function sftpWriteText(
  sftpId: string,
  remotePath: string,
  content: string
): Promise<void> {
  return invokeCmd(
    "sftp_write_text",
    { sftpId, remotePath, content },
    () => {
      const slash = remotePath.lastIndexOf("/");
      const dir = remotePath.slice(0, slash) || "/";
      const name = remotePath.slice(slash + 1);
      previewState.remoteFiles[dir] = previewState.remoteFiles[dir] ?? {};
      previewState.remoteFiles[dir][name] = content;
    }
  );
}

export function sftpMkdir(sftpId: string, remotePath: string): Promise<void> {
  return invokeCmd("sftp_mkdir", { sftpId, remotePath }, () => {
    previewState.remoteFiles[remotePath] =
      previewState.remoteFiles[remotePath] ?? {};
  });
}

export function sftpRename(
  sftpId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return invokeCmd("sftp_rename", { sftpId, oldPath, newPath }, () => {});
}

export function sftpDelete(
  sftpId: string,
  remotePath: string,
  isDir: boolean
): Promise<void> {
  return invokeCmd("sftp_delete", { sftpId, remotePath, isDir }, () => {
    const slash = remotePath.lastIndexOf("/");
    const dir = remotePath.slice(0, slash) || "/";
    const name = remotePath.slice(slash + 1);
    if (previewState.remoteFiles[dir]) {
      delete previewState.remoteFiles[dir][name];
    }
  });
}

export function sftpChmod(
  sftpId: string,
  remotePath: string,
  mode: number
): Promise<void> {
  return invokeCmd("sftp_chmod", { sftpId, remotePath, mode }, () => {});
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
      const total = 102400;
      setTimeout(() => {
        emitPreviewEvent<SftpProgressEvent>("sftp:progress", {
          transferId,
          direction: "upload",
          localPath,
          remotePath,
          bytesTransferred: total / 2,
          totalBytes: total,
          status: "running",
        });
      }, 150);
      setTimeout(() => {
        emitPreviewEvent<SftpProgressEvent>("sftp:progress", {
          transferId,
          direction: "upload",
          localPath,
          remotePath,
          bytesTransferred: total,
          totalBytes: total,
          status: "completed",
        });
      }, 400);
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
      const total = 81920;
      setTimeout(() => {
        emitPreviewEvent<SftpProgressEvent>("sftp:progress", {
          transferId,
          direction: "download",
          localPath,
          remotePath,
          bytesTransferred: total,
          totalBytes: total,
          status: "completed",
        });
      }, 300);
    }
  );
}

// ============================================================================
// Tunnel Commands
// ============================================================================

export function tunnelRuleList(): Promise<PortForwardRule[]> {
  return invokeCmd("tunnel_rule_list", undefined, () => [
    ...previewState.tunnels,
  ]);
}

export function tunnelRuleSave(
  rule: PortForwardRule
): Promise<PortForwardRule> {
  return invokeCmd("tunnel_rule_save", { rule }, () => {
    const saved: PortForwardRule = {
      ...rule,
      id: rule.id || makeId("tun"),
      createdAt: rule.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    const idx = previewState.tunnels.findIndex((t) => t.id === saved.id);
    if (idx >= 0) {
      previewState.tunnels[idx] = saved;
    } else {
      previewState.tunnels.unshift(saved);
    }
    return saved;
  });
}

export function tunnelRuleDelete(id: string): Promise<void> {
  return invokeCmd("tunnel_rule_delete", { id }, () => {
    previewState.tunnels = previewState.tunnels.filter((t) => t.id !== id);
    delete previewState.tunnelStats[id];
  });
}

export function tunnelStart(ruleId: string): Promise<TunnelStats> {
  return invokeCmd("tunnel_start", { ruleId }, () => {
    const stat: TunnelStats = {
      ruleId,
      active: true,
      activeConnections: 1,
      bytesTx: 1420,
      bytesRx: 8960,
      startedAt: nowIso(),
      error: null,
    };
    previewState.tunnelStats[ruleId] = stat;
    emitPreviewEvent<TunnelStatsEvent>("tunnel:stats", stat);
    return stat;
  });
}

export function tunnelStop(ruleId: string): Promise<TunnelStats> {
  return invokeCmd("tunnel_stop", { ruleId }, () => {
    const prev = previewState.tunnelStats[ruleId];
    const stat: TunnelStats = {
      ruleId,
      active: false,
      activeConnections: 0,
      bytesTx: prev?.bytesTx ?? 0,
      bytesRx: prev?.bytesRx ?? 0,
      startedAt: null,
      error: null,
    };
    previewState.tunnelStats[ruleId] = stat;
    emitPreviewEvent<TunnelStatsEvent>("tunnel:stats", stat);
    return stat;
  });
}

export function tunnelStatusList(): Promise<TunnelStats[]> {
  return invokeCmd("tunnel_status_list", undefined, () =>
    Object.values(previewState.tunnelStats)
  );
}

// ============================================================================
// Sync Commands
// ============================================================================

export function syncCheckHealth(serverUrl: string): Promise<ServerHealth> {
  return invokeCmd("sync_check_health", { serverUrl }, () => {
    const trimmed = serverUrl.trim().replace(/\/+$/, "");
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
      throw new Error(
        "Sync server URL must start with http:// or https:// (for example: http://192.168.1.10:8080 or https://sync.example.com)"
      );
    }
    return {
      status: "ok",
      db: "sqlite",
      serverUrl: trimmed,
    };
  });
}

export function syncRegister(
  serverUrl: string,
  email: string,
  masterPassword: string,
  deviceName: string
): Promise<SyncStatus> {
  return invokeCmd(
    "sync_register",
    { serverUrl, email, masterPassword, deviceName },
    () => {
      previewState.syncStatus = {
        configured: true,
        loggedIn: true,
        serverUrl,
        email,
        deviceId: "dev-browser-preview",
        deviceName,
        lastSyncedAt: nowIso(),
        serverCursor: 1,
        syncing: false,
        wsConnected: true,
        lastError: null,
      };
      return { ...previewState.syncStatus };
    }
  );
}

export function syncLogin(
  serverUrl: string,
  email: string,
  masterPassword: string,
  deviceName: string
): Promise<SyncStatus> {
  return invokeCmd(
    "sync_login",
    { serverUrl, email, masterPassword, deviceName },
    () => {
      previewState.vaultStatus.initialized = true;
      previewState.vaultStatus.unlocked = true;
      previewState.syncStatus = {
        configured: true,
        loggedIn: true,
        serverUrl,
        email,
        deviceId: "dev-browser-preview",
        deviceName,
        lastSyncedAt: nowIso(),
        serverCursor: 12,
        syncing: false,
        wsConnected: true,
        lastError: null,
      };
      return { ...previewState.syncStatus };
    }
  );
}

export function syncLogout(): Promise<SyncStatus> {
  return invokeCmd("sync_logout", undefined, () => {
    previewState.syncStatus = {
      configured: false,
      loggedIn: false,
      serverCursor: 0,
      syncing: false,
      wsConnected: false,
    };
    return { ...previewState.syncStatus };
  });
}

export function syncNow(): Promise<SyncResult> {
  return invokeCmd("sync_now", undefined, () => {
    const res: SyncResult = {
      pushed: 0,
      pulled: 0,
      conflictsResolved: 0,
      serverCursor: previewState.syncStatus.serverCursor + 1,
      syncedAt: nowIso(),
    };
    previewState.syncStatus = {
      ...previewState.syncStatus,
      lastSyncedAt: res.syncedAt,
      serverCursor: res.serverCursor,
    };
    emitPreviewEvent<SyncUpdatedEvent>("sync:updated", res);
    return res;
  });
}

export function syncStatus(): Promise<SyncStatus> {
  return invokeCmd("sync_status", undefined, () => ({
    ...previewState.syncStatus,
  }));
}

export function syncListDevices(): Promise<SyncDevice[]> {
  return invokeCmd("sync_list_devices", undefined, () => [
    ...previewState.devices,
  ]);
}

export function syncRevokeDevice(deviceId: string): Promise<void> {
  return invokeCmd("sync_revoke_device", { deviceId }, () => {
    previewState.devices = previewState.devices.map((d) =>
      d.id === deviceId ? { ...d, revoked: true } : d
    );
  });
}

// ============================================================================
// Settings / Updater / Platform Commands
// ============================================================================

export function settingsGet(): Promise<AppSettings> {
  return invokeCmd("settings_get", undefined, () => ({
    ...previewState.settings,
  }));
}

export function settingsSave(settings: AppSettings): Promise<AppSettings> {
  return invokeCmd("settings_save", { settings }, () => {
    previewState.settings = { ...settings };
    return { ...previewState.settings };
  });
}

export function updaterCheck(
  serverUrl?: string | null
): Promise<UpdateInfo> {
  return invokeCmd("updater_check", { serverUrl: serverUrl ?? null }, () => ({
    supported: false,
    available: false,
    currentVersion: "0.1.1",
  }));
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
  return invokeCmd("app_platform_info", undefined, () => {
    const isNarrow =
      typeof window !== "undefined" && window.innerWidth < 768;
    return {
      os: "web",
      arch: "wasm",
      isMobile: isNarrow,
      isDesktop: !isNarrow,
      appVersion: "0.1.1",
    };
  });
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

export const onUpdaterProgress = (
  cb: (payload: UpdaterProgressEvent) => void
) => listenEvent<UpdaterProgressEvent>("updater:progress", cb);
