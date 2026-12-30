import {
  create,
} from "zustand";
import {
  appPlatformInfo,
  groupDelete,
  groupList,
  groupSave,
  historyClear,
  historyDelete,
  historyList,
  hostDelete,
  hostList,
  hostSave,
  isTauriRuntime,
  keyDelete,
  keyList,
  keySave,
  localPtyOpen,
  moshConnect,
  onSftpProgress,
  onSyncStatus,
  onSyncUpdated,
  onTerminalData,
  onTerminalStatus,
  onTunnelStats,
  settingsGet,
  settingsSave,
  sftpDownload,
  sftpMkdir,
  sftpUpload,
  sftpUploadStreamChunk,
  sftpUploadStreamFinish,
  sftpUploadStreamStart,
  sftpWebUploadFile,
  snippetDelete,
  snippetExecOnHosts,
  snippetList,
  snippetSave,
  sshConnect,
  syncListDevices,
  syncNow,
  syncRefreshProfile,
  syncStatus as fetchSyncStatus,
  terminalClose,
  tunnelRuleDelete,
  tunnelRuleList,
  tunnelRuleSave,
  tunnelStart,
  tunnelStatusList,
  tunnelStop,
  uint8ArrayToBase64,
  vaultLock,
  vaultSetLockTimeout,
  vaultSetup,
  vaultStatus,
  vaultTryAutoUnlock,
  vaultUnlock,
} from "../lib/tauri";
import {
  applyBatchErrorToJob,
  applyBatchResultsToJob,
  cancelBatchJob,
  createInitialBatchJob,
  getRetryableHostIds,
  markBatchHostsRunning,
  renderSnippetCommand,
  type BatchExecJob,
} from "../lib/batchExec";
import {
  detectInitialLanguage,
  normalizeLanguage,
  persistLanguagePreference,
  setActiveStoreLanguage,
  tStore,
} from "../i18n/core";
import {
  extractInputFilesWithRelativePaths,
  isDroppedUploadBatch,
  normalizeRelativeUploadPath,
  type DroppedUploadBatch,
} from "../lib/sftpDragDrop";
import {
  normalizeCursorStyle,
  normalizeUiThemeMode,
  readCachedUiThemeMode,
  writeCachedUiThemeMode,
} from "../lib/theme";
import { randomUuid } from "../lib/webCrypto";
import { sanitizeUserError } from "../lib/errorFormat";
import { classifyOfflineReason } from "../lib/offlineSync";
import { shouldDeferBackgroundSyncRetry } from "../lib/syncUi";
import { terminalStreamHub } from "../lib/terminalStreamHub";
import {
  collectPaneIds,
  collectSessionIds,
  removePaneFromTree,
  removeSessionFromWorkspaceState,
  renameTabInList,
  splitLeafInTree,
  updateRatioInTree,
} from "../lib/terminalTabs";
import type {
  ActiveSection,
  AppLanguage,
  AppSettings,
  ConnectionHistory,
  Host,
  HostGroup,
  MobileSettingsFocus,
  PlatformInfo,
  PortForwardRule,
  SftpProgressEvent,
  SftpTransferItem,
  Snippet,
  SplitDirection,
  SshKey,
  SyncDevice,
  SyncStatus,
  TerminalCursorStyle,
  TerminalSessionInfo,
  TerminalSessionMeta,
  TerminalStatusState,
  TerminalTab,
  TunnelStats,
  UiThemeMode,
  VaultStatus,
} from "../types";

export interface ToastNotice {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
}

export const MIN_TERMINAL_FONT_SIZE = 10;
export const MAX_TERMINAL_FONT_SIZE = 26;
export const DEFAULT_TERMINAL_FONT_SIZE = 14;

const INITIAL_LANGUAGE = detectInitialLanguage();
persistLanguagePreference(INITIAL_LANGUAGE);
setActiveStoreLanguage(INITIAL_LANGUAGE);

const getThemeStorage = (): Storage | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

const INITIAL_UI_THEME: UiThemeMode = readCachedUiThemeMode(getThemeStorage());

const DEFAULT_SETTINGS: AppSettings = {
  theme: "tokyo-night",
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: DEFAULT_TERMINAL_FONT_SIZE,
  copyOnSelect: false,
  scrollback: 5000,
  customServerUrl: "",
  autoCheckUpdates: true,
  virtualKeyboardKeys: [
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
  ],
  language: INITIAL_LANGUAGE,
  cursorStyle: "block",
  uiTheme: INITIAL_UI_THEME,
};

function genId(prefix: string): string {
  try {
    return `${prefix}-${randomUuid().slice(0, 8)}`;
  } catch {
    return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

let activeBatchRunToken = 0;
let activeBatchAbortController: AbortController | null = null;

interface PortusStore {
  bootstrapped: boolean;
  loadingData: boolean;
  settingsLoaded: boolean;
  platform: PlatformInfo | null;
  vaultStatus: VaultStatus;
  activeSection: ActiveSection;
  mobileSettingsFocus: MobileSettingsFocus;
  mobileMoreScrollTop: number;
  commandPaletteOpen: boolean;
  toasts: ToastNotice[];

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

  // Terminal workspace state
  sessions: Record<string, TerminalSessionMeta>;
  tabs: TerminalTab[];
  activeTabId: string | null;
  broadcastEnabled: boolean;
  broadcastSessionIds: string[];

  // SFTP workspace & queue state
  activeSftpHostId: string | null;
  transfers: SftpTransferItem[];

  // Batch snippet execution state (persists in background when modal is closed)
  batchExecJob: BatchExecJob | null;
  batchExecModalOpen: boolean;

  // Lifecycle & navigation
  bootstrap: () => Promise<void>;
  refreshAllData: () => Promise<void>;
  refreshVaultEntities: () => Promise<void>;
  refreshVaultStatus: () => Promise<void>;
  setupVault: (masterPassword: string) => Promise<void>;
  unlockVault: (masterPassword: string) => Promise<void>;
  lockVault: () => Promise<void>;
  setLockTimeout: (minutes: number | null) => Promise<void>;
  handleAuthRevoked: (reason?: string) => Promise<void>;
  setActiveSection: (section: ActiveSection) => void;
  setMobileSettingsFocus: (focus: MobileSettingsFocus) => void;
  setMobileMoreScrollTop: (top: number) => void;
  openMobileSettings: (focus: MobileSettingsFocus) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  pushToast: (toast: Omit<ToastNotice, "id">) => void;
  dismissToast: (id: string) => void;

  // CRUD
  saveHost: (host: Host) => Promise<Host>;
  deleteHost: (id: string) => Promise<void>;
  saveGroup: (group: HostGroup) => Promise<HostGroup>;
  deleteGroup: (id: string) => Promise<void>;
  saveKey: (key: SshKey) => Promise<SshKey>;
  deleteKey: (id: string) => Promise<void>;
  saveSnippet: (snippet: Snippet) => Promise<Snippet>;
  deleteSnippet: (id: string) => Promise<void>;
  startSnippetBatchExec: (
    snippet: Snippet,
    hostIds: string[],
    variables: Record<string, string>
  ) => Promise<void>;
  retrySnippetBatchExec: (mode: "failed" | "all") => Promise<void>;
  cancelSnippetBatchExec: () => void;
  setBatchExecModalOpen: (open: boolean) => void;
  saveTunnel: (rule: PortForwardRule) => Promise<PortForwardRule>;
  deleteTunnel: (id: string) => Promise<void>;
  startTunnel: (ruleId: string) => Promise<void>;
  stopTunnel: (ruleId: string) => Promise<void>;
  saveSettings: (settings: AppSettings) => Promise<void>;
  setLanguage: (lang: AppLanguage) => Promise<void>;
  setUiTheme: (mode: UiThemeMode) => Promise<void>;
  setCursorStyle: (style: TerminalCursorStyle) => Promise<void>;
  deleteHistoryEntry: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  setFontSize: (fontSize: number) => void;
  triggerSyncNow: () => Promise<void>;
  backgroundSync: () => Promise<void>;
  refreshSyncState: () => Promise<void>;
  markNetworkOffline: () => void;

  // Terminal & split-pane actions
  connectHostTerminal: (
    host: Host,
    options?: {
      splitTabId?: string;
      splitPaneId?: string;
      splitDirection?: SplitDirection;
    }
  ) => Promise<void>;
  openLocalTerminal: (options?: {
    shell?: string | null;
    splitTabId?: string;
    splitPaneId?: string;
    splitDirection?: SplitDirection;
  }) => Promise<void>;
  setActiveTab: (tabId: string) => void;
  renameTab: (tabId: string, title: string) => void;
  focusPane: (tabId: string, paneId: string) => void;
  updateSplitRatio: (tabId: string, splitId: string, ratio: number) => void;
  closePane: (tabId: string, paneId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  setBroadcastEnabled: (enabled: boolean) => void;
  toggleBroadcastSession: (sessionId: string) => void;
  setBroadcastSessionIds: (sessionIds: string[]) => void;

  // SFTP actions
  openHostInSftp: (hostId: string) => void;
  clearActiveSftpHost: () => void;
  queueUpload: (
    sftpId: string,
    localPath: string,
    remotePath: string,
    resume?: boolean
  ) => Promise<void>;
  queueFileUploads: (
    sftpId: string,
    remoteDir: string,
    files: FileList | File[] | DroppedUploadBatch
  ) => Promise<void>;
  queueWebUploads: (
    sftpId: string,
    remoteDir: string,
    files: FileList | File[] | DroppedUploadBatch
  ) => Promise<void>;
  queueDownload: (
    sftpId: string,
    remotePath: string,
    localPath: string,
    resume?: boolean
  ) => Promise<void>;
  retryTransfer: (transfer: SftpTransferItem) => Promise<void>;
  clearCompletedTransfers: () => void;
}

let listenersRegistered = false;
let lastSyncFailureAtMs = 0;
let settingsSaveSeq = 0;
let localUiThemeChangedBeforeUnlock = false;
let localLanguageChangedBeforeUnlock = false;
let fontSizePersistTimer: ReturnType<typeof setTimeout> | null = null;
const clearPendingFontSizePersist = () => {
  if (fontSizePersistTimer !== null) {
    clearTimeout(fontSizePersistTimer);
    fontSizePersistTimer = null;
  }
};
const pendingTerminalStatuses = new Map<
  string,
  { status: TerminalStatusState; message?: string | null }
>();

export const usePortusStore = create<PortusStore>((set, get) => {
  const registerEventListeners = async () => {
    if (listenersRegistered) return;
    listenersRegistered = true;

    await onTerminalData(({ sessionId, dataBase64 }) => {
      terminalStreamHub.pushBase64(sessionId, dataBase64);
    });

    await onTerminalStatus(({ sessionId, status, message }) => {
      if (status === "disconnected") {
        const current = get().sessions[sessionId];
        if (!current) {
          pendingTerminalStatuses.set(sessionId, { status, message });
          return;
        }
        if (current.status !== "error") {
          terminalStreamHub.clearSession(sessionId);
          set((state) => {
            const removed = removeSessionFromWorkspaceState(
              state.tabs,
              state.activeTabId,
              state.sessions,
              state.broadcastSessionIds,
              sessionId
            );
            if (!removed.changed) return state;
            return {
              tabs: removed.tabs,
              activeTabId: removed.activeTabId,
              sessions: removed.sessions,
              broadcastSessionIds: removed.broadcastSessionIds,
            };
          });
        }
        return;
      }

      set((state) => {
        const existing = state.sessions[sessionId];
        if (!existing) {
          pendingTerminalStatuses.set(sessionId, { status, message });
          return state;
        }
        return {
          sessions: {
            ...state.sessions,
            [sessionId]: {
              ...existing,
              status,
              statusMessage: message ?? existing.statusMessage,
            },
          },
        };
      });
    });

    await onSftpProgress((evt: SftpProgressEvent) => {
      set((state) => {
        const idx = state.transfers.findIndex(
          (t) => t.transferId === evt.transferId
        );
        if (idx === -1) return state;
        const next = [...state.transfers];
        next[idx] = {
          ...next[idx],
          bytesTransferred: evt.bytesTransferred,
          totalBytes: evt.totalBytes,
          status: evt.status,
          error: evt.error ?? null,
        };
        return { transfers: next };
      });
    });

    await onTunnelStats((stats) => {
      set((state) => ({
        tunnelStats: {
          ...state.tunnelStats,
          [stats.ruleId]: stats,
        },
      }));
    });

    await onSyncStatus((status) => {
      if (status.offline || Boolean(status.lastError)) {
        lastSyncFailureAtMs = lastSyncFailureAtMs || Date.now();
      } else if (!status.syncing) {
        lastSyncFailureAtMs = 0;
      }
      set({ syncStatus: status });
    });

    await onSyncUpdated(async (res) => {
      lastSyncFailureAtMs = 0;
      const latestSyncStatus = await fetchSyncStatus().catch(() => null);
      set((state) => ({
        syncStatus: {
          ...(latestSyncStatus ?? state.syncStatus),
          lastSyncedAt: res.syncedAt,
          serverCursor: res.serverCursor,
          syncing: false,
          lastError: null,
          offline: false,
          offlineReason: null,
        },
      }));
      if (res.pulled > 0 || res.conflictsResolved > 0) {
        await get().refreshVaultEntities();
      }
    });
  };

  const attachSessionToWorkspace = (
    info: TerminalSessionInfo,
    title: string,
    hostId: string | null,
    options?: {
      splitTabId?: string;
      splitPaneId?: string;
      splitDirection?: SplitDirection;
    }
  ) => {
    const pending = pendingTerminalStatuses.get(info.sessionId);
    if (pending) {
      pendingTerminalStatuses.delete(info.sessionId);
    }
    if (pending?.status === "disconnected") {
      terminalStreamHub.clearSession(info.sessionId);
      return;
    }
    const meta: TerminalSessionMeta = {
      sessionId: info.sessionId,
      title: info.hostName || title,
      protocol: info.protocol,
      hostId,
      hostName: info.hostName ?? title,
      status: pending?.status ?? "connecting",
      statusMessage: pending?.message ?? null,
      moshPort: info.moshPort,
      moshKey: info.moshKey,
      createdAt: new Date().toISOString(),
    };

    const newPaneId = genId("pane");

    set((state) => {
      const nextSessions = {
        ...state.sessions,
        [info.sessionId]: meta,
      };

      if (
        options?.splitTabId &&
        options?.splitPaneId &&
        options?.splitDirection
      ) {
        const nextTabs = state.tabs.map((tab) => {
          if (tab.id !== options.splitTabId) return tab;
          return {
            ...tab,
            root: splitLeafInTree(
              tab.root,
              options.splitPaneId!,
              options.splitDirection!,
              genId("split"),
              newPaneId,
              info.sessionId
            ),
            focusedPaneId: newPaneId,
          };
        });
        return {
          sessions: nextSessions,
          tabs: nextTabs,
          activeTabId: options.splitTabId,
          activeSection: "terminal",
        };
      }

      const tabId = genId("tab");
      const newTab: TerminalTab = {
        id: tabId,
        title: meta.title,
        root: {
          type: "leaf",
          paneId: newPaneId,
          sessionId: info.sessionId,
        },
        focusedPaneId: newPaneId,
      };

      return {
        sessions: nextSessions,
        tabs: [...state.tabs, newTab],
        activeTabId: tabId,
        activeSection: "terminal",
      };
    });
  };

  return {
    bootstrapped: false,
    loadingData: false,
    settingsLoaded: false,
    platform: null,
    vaultStatus: {
      initialized: false,
      unlocked: false,
      savedServerUrl: null,
      lockTimeoutMinutes: null,
      reloginRequired: false,
      reloginReason: null,
      sessionExpiresAt: null,
    },
    activeSection: "hosts",
    mobileSettingsFocus: "all",
    mobileMoreScrollTop: 0,
    commandPaletteOpen: false,
    toasts: [],

    hosts: [],
    groups: [],
    keys: [],
    snippets: [],
    tunnels: [],
    tunnelStats: {},
    history: [],
    settings: DEFAULT_SETTINGS,
    syncStatus: {
      configured: false,
      loggedIn: false,
      serverCursor: 0,
      syncing: false,
      wsConnected: false,
    },
    devices: [],

    sessions: {},
    tabs: [],
    activeTabId: null,
    broadcastEnabled: false,
    broadcastSessionIds: [],

    activeSftpHostId: null,
    transfers: [],
    batchExecJob: null,
    batchExecModalOpen: false,

    bootstrap: async () => {
      await registerEventListeners();
      try {
        const [platform, vStatus, sStatus] = await Promise.all([
          appPlatformInfo(),
          vaultTryAutoUnlock(),
          fetchSyncStatus().catch(() => get().syncStatus),
        ]);
        set({
          platform,
          vaultStatus: vStatus,
          syncStatus: sStatus,
          bootstrapped: true,
        });
        if (vStatus.unlocked) {
          await get().refreshAllData();
        }
      } catch (err) {
        set({ bootstrapped: true });
        get().pushToast({
          kind: "error",
          title: "Initialization error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    refreshVaultStatus: async () => {
      const [vStatus, sStatus] = await Promise.all([
        vaultStatus(),
        fetchSyncStatus().catch(() => get().syncStatus),
      ]);
      set((state) => ({
        vaultStatus: vStatus,
        syncStatus: sStatus,
        ...(!vStatus.unlocked
          ? {
              hosts: [],
              groups: [],
              keys: [],
              snippets: [],
              tunnels: [],
              tunnelStats: {},
              history: [],
              devices: [],
              settingsLoaded: false,
            }
          : { hosts: state.hosts }),
      }));
      if (vStatus.unlocked) {
        await get().refreshAllData();
      }
    },

    refreshAllData: async () => {
      set({ loadingData: true });
      try {
        // Phase A: Load local offline vault / cache immediately for instant startup.
        const [
          hosts,
          groups,
          keys,
          snippets,
          tunnels,
          tunnelStatsArr,
          history,
          settings,
          rawSyncStatus,
        ] = await Promise.all([
          hostList(),
          groupList(),
          keyList(),
          snippetList(),
          tunnelRuleList(),
          tunnelStatusList().catch(() => [] as TunnelStats[]),
          historyList(15).catch(() => [] as ConnectionHistory[]),
          settingsGet().catch(() => DEFAULT_SETTINGS),
          fetchSyncStatus().catch(() => get().syncStatus),
        ]);

        const tunnelStatsMap: Record<string, TunnelStats> = {};
        for (const st of tunnelStatsArr) {
          tunnelStatsMap[st.ruleId] = st;
        }

        const currentSettings = get().settings;
        const normalizedLang = localLanguageChangedBeforeUnlock
          ? normalizeLanguage(currentSettings.language)
          : normalizeLanguage(settings.language);
        const normalizedUiTheme = localUiThemeChangedBeforeUnlock
          ? normalizeUiThemeMode(currentSettings.uiTheme)
          : normalizeUiThemeMode(settings.uiTheme);
        const needsLocalSave =
          localLanguageChangedBeforeUnlock || localUiThemeChangedBeforeUnlock;
        localLanguageChangedBeforeUnlock = false;
        localUiThemeChangedBeforeUnlock = false;

        persistLanguagePreference(normalizedLang);
        setActiveStoreLanguage(normalizedLang);
        writeCachedUiThemeMode(getThemeStorage(), normalizedUiTheme);
        const normalizedCursor = normalizeCursorStyle(settings.cursorStyle);

        const mergedSettings: AppSettings = {
          ...DEFAULT_SETTINGS,
          ...settings,
          virtualKeyboardKeys:
            settings.virtualKeyboardKeys?.length > 0
              ? settings.virtualKeyboardKeys
              : DEFAULT_SETTINGS.virtualKeyboardKeys,
          language: normalizedLang,
          uiTheme: normalizedUiTheme,
          cursorStyle: normalizedCursor,
        };

        if (needsLocalSave) {
          void settingsSave(mergedSettings).catch(() => {});
        }

        set((state) => ({
          hosts,
          groups,
          keys,
          snippets,
          tunnels,
          tunnelStats: tunnelStatsMap,
          history,
          settings: mergedSettings,
          syncStatus: rawSyncStatus,
          activeSection:
            state.activeSection === "admin" && rawSyncStatus.role !== "admin"
              ? "hosts"
              : state.activeSection,
          loadingData: false,
          settingsLoaded: true,
        }));

        // Phase B: Non-blocking background profile/device refresh & incremental sync.
        if (rawSyncStatus.loggedIn || rawSyncStatus.configured) {
          void (async () => {
            if (rawSyncStatus.loggedIn) {
              const [updatedStatus, devices] = await Promise.all([
                syncRefreshProfile().catch(() => null),
                syncListDevices().catch(() => null),
              ]);
              if (!get().vaultStatus.unlocked) return;
              set((state) => {
                const nextStatus = updatedStatus ?? state.syncStatus;
                return {
                  syncStatus: nextStatus,
                  ...(devices ? { devices } : {}),
                  activeSection:
                    state.activeSection === "admin" && nextStatus.role !== "admin"
                      ? "hosts"
                      : state.activeSection,
                };
              });
            }
            if (
              get().vaultStatus.unlocked &&
              rawSyncStatus.offlineReason !== "auth_failed" &&
              !get().syncStatus.syncing
            ) {
              await get().backgroundSync();
            }
          })();
        }
      } catch (err) {
        set({ loadingData: false, settingsLoaded: true });
        get().pushToast({
          kind: "error",
          title: tStore("toast.loadVaultFailed"),
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    refreshVaultEntities: async () => {
      try {
        const [hosts, groups, keys, snippets, tunnels, history] =
          await Promise.all([
            hostList(),
            groupList(),
            keyList(),
            snippetList(),
            tunnelRuleList(),
            historyList(15).catch(() => get().history),
          ]);
        // Per-device settings are intentionally NOT overwritten by background sync.
        set({
          hosts,
          groups,
          keys,
          snippets,
          tunnels,
          history,
        });
      } catch {
        // Ignore transient read errors if vault locked concurrently.
      }
    },

    setupVault: async (masterPassword: string) => {
      const vStatus = await vaultSetup(masterPassword);
      set({ vaultStatus: vStatus });
      if (vStatus.unlocked) {
        await get().refreshAllData();
      }
    },

    unlockVault: async (masterPassword: string) => {
      const vStatus = await vaultUnlock(masterPassword);
      set({ vaultStatus: vStatus });
      if (vStatus.unlocked) {
        await get().refreshAllData();
      }
    },

    setLockTimeout: async (minutes: number | null) => {
      const vStatus = await vaultSetLockTimeout(minutes);
      set({ vaultStatus: vStatus });
    },

    handleAuthRevoked: async (reason?: string) => {
      clearPendingFontSizePersist();
      const activeIds = Object.keys(get().sessions);
      await Promise.allSettled(activeIds.map((id) => terminalClose(id)));
      activeIds.forEach((id) => terminalStreamHub.clearSession(id));
      const [vStatus, sStatus] = await Promise.all([
        vaultStatus().catch(() => get().vaultStatus),
        fetchSyncStatus().catch(() => ({
          configured: false,
          loggedIn: false,
          serverCursor: 0,
          syncing: false,
          wsConnected: false,
        })),
      ]);
      set({
        vaultStatus: vStatus,
        syncStatus: sStatus,
        activeSection: "hosts",
        mobileMoreScrollTop: 0,
        settingsLoaded: false,
        hosts: [],
        groups: [],
        keys: [],
        snippets: [],
        tunnels: [],
        tunnelStats: {},
        history: [],
        devices: [],
        sessions: {},
        tabs: [],
        activeTabId: null,
        activeSftpHostId: null,
        transfers: [],
        broadcastEnabled: false,
        broadcastSessionIds: [],
      });
      get().pushToast({
        kind: "warning",
        title: tStore("toast.sessionRevoked"),
        message: reason
          ? sanitizeUserError(reason, { fallback: tStore("auth.reauthDefault") })
          : tStore("auth.reauthDefault"),
      });
    },

    lockVault: async () => {
      clearPendingFontSizePersist();
      const activeIds = Object.keys(get().sessions);
      await Promise.allSettled(activeIds.map((id) => terminalClose(id)));
      activeIds.forEach((id) => terminalStreamHub.clearSession(id));
      const vStatus = await vaultLock();
      const sStatus = await fetchSyncStatus().catch(() => ({
        configured: false,
        loggedIn: false,
        serverCursor: 0,
        syncing: false,
        wsConnected: false,
      }));
      set({
        vaultStatus: vStatus,
        activeSection: "hosts",
        mobileMoreScrollTop: 0,
        settingsLoaded: false,
        hosts: [],
        groups: [],
        keys: [],
        snippets: [],
        tunnels: [],
        tunnelStats: {},
        history: [],
        devices: [],
        syncStatus: sStatus,
        sessions: {},
        tabs: [],
        activeTabId: null,
        activeSftpHostId: null,
        transfers: [],
        broadcastEnabled: false,
        broadcastSessionIds: [],
      });
    },

    setActiveSection: (section) => set({ activeSection: section }),
    setMobileSettingsFocus: (focus) => set({ mobileSettingsFocus: focus }),
    setMobileMoreScrollTop: (top) => set({ mobileMoreScrollTop: Math.max(0, top) }),
    openMobileSettings: (focus) =>
      set({ mobileSettingsFocus: focus, activeSection: "settings" }),
    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

    pushToast: (toast) => {
      const id = genId("toast");
      const normalizedToast =
        toast.kind === "error" && toast.message
          ? { ...toast, message: sanitizeUserError(toast.message) }
          : toast;
      set((state) => ({
        toasts: [...state.toasts.slice(-3), { ...normalizedToast, id }],
      }));
      setTimeout(() => {
        get().dismissToast(id);
      }, 4500);
    },

    dismissToast: (id) =>
      set((state) => ({
        toasts: state.toasts.filter((t) => t.id !== id),
      })),

    saveHost: async (host) => {
      const saved = await hostSave(host);
      set((state) => {
        const exists = state.hosts.some((h) => h.id === saved.id);
        return {
          hosts: exists
            ? state.hosts.map((h) => (h.id === saved.id ? saved : h))
            : [saved, ...state.hosts],
        };
      });
      return saved;
    },

    deleteHost: async (id) => {
      await hostDelete(id);
      set((state) => ({
        hosts: state.hosts.filter((h) => h.id !== id),
      }));
    },

    saveGroup: async (group) => {
      const saved = await groupSave(group);
      set((state) => {
        const exists = state.groups.some((g) => g.id === saved.id);
        return {
          groups: exists
            ? state.groups.map((g) => (g.id === saved.id ? saved : g))
            : [...state.groups, saved],
        };
      });
      return saved;
    },

    deleteGroup: async (id) => {
      await groupDelete(id);
      set((state) => ({
        groups: state.groups.filter((g) => g.id !== id),
        hosts: state.hosts.map((h) =>
          h.groupId === id ? { ...h, groupId: null } : h
        ),
      }));
    },

    saveKey: async (key) => {
      const saved = await keySave(key);
      set((state) => {
        const exists = state.keys.some((k) => k.id === saved.id);
        return {
          keys: exists
            ? state.keys.map((k) => (k.id === saved.id ? saved : k))
            : [saved, ...state.keys],
        };
      });
      return saved;
    },

    deleteKey: async (id) => {
      await keyDelete(id);
      set((state) => ({
        keys: state.keys.filter((k) => k.id !== id),
      }));
    },

    saveSnippet: async (snippet) => {
      const saved = await snippetSave(snippet);
      set((state) => {
        const exists = state.snippets.some((s) => s.id === saved.id);
        return {
          snippets: exists
            ? state.snippets.map((s) => (s.id === saved.id ? saved : s))
            : [saved, ...state.snippets],
        };
      });
      return saved;
    },

    deleteSnippet: async (id) => {
      await snippetDelete(id);
      set((state) => ({
        snippets: state.snippets.filter((s) => s.id !== id),
      }));
    },

    setBatchExecModalOpen: (open) => {
      set({ batchExecModalOpen: open });
    },

    cancelSnippetBatchExec: () => {
      activeBatchRunToken += 1;
      activeBatchAbortController?.abort();
      activeBatchAbortController = null;
      set((state) => {
        if (!state.batchExecJob || state.batchExecJob.status !== "running") {
          return {};
        }
        return {
          batchExecJob: cancelBatchJob(state.batchExecJob),
        };
      });
    },

    startSnippetBatchExec: async (snippet, hostIds, variables) => {
      if (hostIds.length === 0) return;
      const allHosts = get().hosts;
      const hostMap = new Map(allHosts.map((h) => [h.id, h]));
      const targets = hostIds.map((id) => {
        const h = hostMap.get(id);
        return {
          id,
          name: h?.name ?? id,
          hostname: h?.hostname,
          icon: h?.icon ?? null,
        };
      });
      const renderedCommand = renderSnippetCommand(snippet.command, variables);
      const job = createInitialBatchJob({
        id: genId("batch"),
        snippetId: snippet.id,
        snippetName: snippet.name,
        renderedCommand,
        variables,
        hosts: targets,
      });

      activeBatchAbortController?.abort();
      const controller = new AbortController();
      activeBatchAbortController = controller;
      const runToken = ++activeBatchRunToken;

      set({
        batchExecJob: job,
        batchExecModalOpen: true,
      });

      try {
        const results = await snippetExecOnHosts(
          snippet.id,
          hostIds,
          variables,
          controller.signal
        );
        if (runToken !== activeBatchRunToken) return;
        activeBatchAbortController = null;
        const current = get().batchExecJob;
        if (!current || current.id !== job.id) return;
        const updated = applyBatchResultsToJob(current, results, hostIds);
        set({ batchExecJob: updated });
        if (!get().batchExecModalOpen) {
          get().pushToast({
            kind: updated.status === "success" ? "success" : "warning",
            title: tStore("snippets.batchCompletedToast", {
              name: updated.snippetName,
            }),
          });
        }
      } catch (err) {
        if (runToken !== activeBatchRunToken) return;
        activeBatchAbortController = null;
        const message = err instanceof Error ? err.message : String(err);
        const current = get().batchExecJob;
        if (!current || current.id !== job.id) return;
        const updated = applyBatchErrorToJob(current, message, hostIds);
        set({ batchExecJob: updated });
        if (!get().batchExecModalOpen) {
          get().pushToast({
            kind: "error",
            title: tStore("snippets.batchFailed"),
            message,
          });
        }
      }
    },

    retrySnippetBatchExec: async (mode) => {
      const current = get().batchExecJob;
      if (!current || current.status === "running") return;
      const targetIds = getRetryableHostIds(current, mode);
      if (targetIds.length === 0) return;

      activeBatchAbortController?.abort();
      const controller = new AbortController();
      activeBatchAbortController = controller;
      const runToken = ++activeBatchRunToken;

      set({
        batchExecJob: markBatchHostsRunning(current, targetIds),
        batchExecModalOpen: true,
      });

      try {
        const results = await snippetExecOnHosts(
          current.snippetId,
          targetIds,
          current.variables,
          controller.signal
        );
        if (runToken !== activeBatchRunToken) return;
        activeBatchAbortController = null;
        const latest = get().batchExecJob;
        if (!latest || latest.id !== current.id) return;
        const updated = applyBatchResultsToJob(latest, results, targetIds);
        set({ batchExecJob: updated });
        if (!get().batchExecModalOpen) {
          get().pushToast({
            kind: updated.status === "success" ? "success" : "warning",
            title: tStore("snippets.batchCompletedToast", {
              name: updated.snippetName,
            }),
          });
        }
      } catch (err) {
        if (runToken !== activeBatchRunToken) return;
        activeBatchAbortController = null;
        const message = err instanceof Error ? err.message : String(err);
        const latest = get().batchExecJob;
        if (!latest || latest.id !== current.id) return;
        const updated = applyBatchErrorToJob(latest, message, targetIds);
        set({ batchExecJob: updated });
        if (!get().batchExecModalOpen) {
          get().pushToast({
            kind: "error",
            title: tStore("snippets.batchFailed"),
            message,
          });
        }
      }
    },

    saveTunnel: async (rule) => {
      const saved = await tunnelRuleSave(rule);
      set((state) => {
        const exists = state.tunnels.some((t) => t.id === saved.id);
        return {
          tunnels: exists
            ? state.tunnels.map((t) => (t.id === saved.id ? saved : t))
            : [saved, ...state.tunnels],
        };
      });
      return saved;
    },

    deleteTunnel: async (id) => {
      await tunnelRuleDelete(id);
      set((state) => {
        const nextStats = { ...state.tunnelStats };
        delete nextStats[id];
        return {
          tunnels: state.tunnels.filter((t) => t.id !== id),
          tunnelStats: nextStats,
        };
      });
    },

    startTunnel: async (ruleId) => {
      const stats = await tunnelStart(ruleId);
      set((state) => ({
        tunnelStats: {
          ...state.tunnelStats,
          [ruleId]: stats,
        },
      }));
    },

    stopTunnel: async (ruleId) => {
      const stats = await tunnelStop(ruleId);
      set((state) => ({
        tunnelStats: {
          ...state.tunnelStats,
          [ruleId]: stats,
        },
      }));
    },

    saveSettings: async (newSettings) => {
      clearPendingFontSizePersist();
      const seq = ++settingsSaveSeq;
      const normalizedLang = normalizeLanguage(newSettings.language);
      persistLanguagePreference(normalizedLang);
      setActiveStoreLanguage(normalizedLang);
      const normalizedUiTheme = normalizeUiThemeMode(newSettings.uiTheme);
      writeCachedUiThemeMode(getThemeStorage(), normalizedUiTheme);
      const normalizedCursor = normalizeCursorStyle(newSettings.cursorStyle);
      const optimistic: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...newSettings,
        virtualKeyboardKeys:
          newSettings.virtualKeyboardKeys?.length > 0
            ? newSettings.virtualKeyboardKeys
            : DEFAULT_SETTINGS.virtualKeyboardKeys,
        language: normalizedLang,
        uiTheme: normalizedUiTheme,
        cursorStyle: normalizedCursor,
      };
      set({ settings: optimistic });
      const saved = await settingsSave(optimistic);
      if (seq === settingsSaveSeq) {
        const savedLang = normalizeLanguage(saved.language);
        persistLanguagePreference(savedLang);
        setActiveStoreLanguage(savedLang);
        const savedUiTheme = normalizeUiThemeMode(saved.uiTheme);
        writeCachedUiThemeMode(getThemeStorage(), savedUiTheme);
        const savedCursor = normalizeCursorStyle(saved.cursorStyle);
        set({
          settings: {
            ...DEFAULT_SETTINGS,
            ...saved,
            language: savedLang,
            uiTheme: savedUiTheme,
            cursorStyle: savedCursor,
          },
        });
      }
    },

    setLanguage: async (lang) => {
      const normalized = normalizeLanguage(lang);
      persistLanguagePreference(normalized);
      setActiveStoreLanguage(normalized);
      const next: AppSettings = { ...get().settings, language: normalized };
      set({ settings: next });
      if (get().vaultStatus.unlocked) {
        try {
          await get().saveSettings(next);
        } catch (err) {
          get().pushToast({
            kind: "error",
            title: tStore("settings.saveFailed"),
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        localLanguageChangedBeforeUnlock = true;
      }
    },

    setUiTheme: async (mode) => {
      const normalized = normalizeUiThemeMode(mode);
      writeCachedUiThemeMode(getThemeStorage(), normalized);
      const next: AppSettings = { ...get().settings, uiTheme: normalized };
      set({ settings: next });
      if (get().vaultStatus.unlocked) {
        try {
          await get().saveSettings(next);
        } catch (err) {
          get().pushToast({
            kind: "error",
            title: tStore("settings.saveFailed"),
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        localUiThemeChangedBeforeUnlock = true;
      }
    },

    setCursorStyle: async (style) => {
      const normalized = normalizeCursorStyle(style);
      const next: AppSettings = { ...get().settings, cursorStyle: normalized };
      set({ settings: next });
      if (get().vaultStatus.unlocked) {
        try {
          await get().saveSettings(next);
        } catch (err) {
          get().pushToast({
            kind: "error",
            title: tStore("settings.saveFailed"),
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },

    deleteHistoryEntry: async (id) => {
      await historyDelete(id);
      set((state) => ({
        history: state.history.filter((entry) => entry.id !== id),
      }));
    },

    clearHistory: async () => {
      await historyClear();
      set({ history: [] });
    },

    setFontSize: (fontSize) => {
      const clamped = Math.min(
        MAX_TERMINAL_FONT_SIZE,
        Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(fontSize))
      );
      if (get().settings.fontSize === clamped) return;
      set((state) => ({
        settings: { ...state.settings, fontSize: clamped },
      }));
      clearPendingFontSizePersist();
      const seq = ++settingsSaveSeq;
      fontSizePersistTimer = setTimeout(() => {
        fontSizePersistTimer = null;
        if (seq !== settingsSaveSeq) return;
        const snapshot = get().settings;
        void settingsSave(snapshot)
          .then((saved) => {
            if (seq === settingsSaveSeq) {
              set({ settings: saved });
            }
          })
          .catch((err) => {
            get().pushToast({
              kind: "error",
              title: tStore("settings.fontSizeSaveFailed"),
              message: err instanceof Error ? err.message : String(err),
            });
          });
      }, 350);
    },

    triggerSyncNow: async () => {
      set((state) => ({
        syncStatus: { ...state.syncStatus, syncing: true, lastError: null },
      }));
      try {
        const res = await syncNow();
        lastSyncFailureAtMs = 0;
        await get().refreshAllData();
        set((state) => ({
          syncStatus: {
            ...state.syncStatus,
            offline: false,
            offlineReason: null,
            lastError: null,
          },
        }));
        get().pushToast({
          kind: "success",
          title: tStore("toast.vaultSynced"),
          message: tStore("toast.vaultSyncedMsg", {
            pushed: res.pushed,
            pulled: res.pulled,
            cursor: res.serverCursor,
          }),
        });
      } catch (err) {
        lastSyncFailureAtMs = Date.now();
        const rawMsg = err instanceof Error ? err.message : String(err);
        const online =
          typeof navigator === "undefined" || typeof navigator.onLine !== "boolean"
            ? true
            : navigator.onLine;
        const offlineReason = classifyOfflineReason(rawMsg, null, online);
        const friendlyMsg = sanitizeUserError(rawMsg);
        set((state) => ({
          syncStatus: {
            ...state.syncStatus,
            syncing: false,
            offline: true,
            offlineReason,
            lastError: friendlyMsg,
          },
        }));
        get().pushToast({
          kind: "error",
          title: tStore("toast.syncFailed"),
          message: friendlyMsg,
        });
      }
    },

    backgroundSync: async () => {
      const { vaultStatus, syncStatus } = get();
      const canRetry =
        syncStatus.loggedIn ||
        (syncStatus.configured &&
          syncStatus.offline &&
          syncStatus.offlineReason !== "auth_failed");
      if (!vaultStatus.unlocked || !canRetry || syncStatus.syncing) {
        return;
      }
      if (shouldDeferBackgroundSyncRetry(lastSyncFailureAtMs, Date.now())) {
        return;
      }
      try {
        await syncNow();
        lastSyncFailureAtMs = 0;
      } catch {
        lastSyncFailureAtMs = Date.now();
        // Silent catch: offline/error status remains visible in syncStatus via sync:status
      }
    },

    refreshSyncState: async () => {
      const raw = await fetchSyncStatus();
      const sStatus = raw.loggedIn
        ? await syncRefreshProfile().catch(() => raw)
        : raw;
      let devices: SyncDevice[] = [];
      if (sStatus.loggedIn) {
        devices = await syncListDevices().catch(() => []);
      }
      set({ syncStatus: sStatus, devices });
    },

    markNetworkOffline: () => {
      const { syncStatus } = get();
      if (!syncStatus.configured && !syncStatus.loggedIn) return;
      set((state) => ({
        syncStatus: {
          ...state.syncStatus,
          offline: true,
          offlineReason: "network_offline",
          wsConnected: false,
          lastError: state.syncStatus.lastError ?? tStore("offline.reasonNetworkOffline"),
        },
      }));
    },

    connectHostTerminal: async (host, options) => {
      const cols = 100;
      const rows = 30;
      try {
        const info =
          host.protocol === "mosh"
            ? await moshConnect(host.id, cols, rows)
            : await sshConnect(host.id, cols, rows);

        attachSessionToWorkspace(info, host.name, host.id, options);
        historyList(15)
          .then((history) => set({ history }))
          .catch(() => {});
      } catch (err) {
        get().pushToast({
          kind: "error",
          title: tStore("toast.connectFailed", { name: host.name }),
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    openLocalTerminal: async (options) => {
      try {
        const info = await localPtyOpen(options?.shell ?? null, 100, 30);
        attachSessionToWorkspace(info, tStore("nav.localTerminal"), null, options);
      } catch (err) {
        get().pushToast({
          kind: "error",
          title: tStore("toast.localTerminalFailed"),
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },

    setActiveTab: (tabId) => set({ activeTabId: tabId }),

    renameTab: (tabId, title) =>
      set((state) => ({
        tabs: renameTabInList(state.tabs, tabId, title),
      })),

    focusPane: (tabId, paneId) =>
      set((state) => ({
        tabs: state.tabs.map((tab) =>
          tab.id === tabId ? { ...tab, focusedPaneId: paneId } : tab
        ),
      })),

    updateSplitRatio: (tabId, splitId, ratio) =>
      set((state) => ({
        tabs: state.tabs.map((tab) =>
          tab.id === tabId
            ? { ...tab, root: updateRatioInTree(tab.root, splitId, ratio) }
            : tab
        ),
      })),

    closePane: async (tabId, paneId) => {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab) return;

      const { node: nextRoot, removedSessionId } = removePaneFromTree(
        tab.root,
        paneId
      );

      if (removedSessionId) {
        await terminalClose(removedSessionId).catch(() => {});
        terminalStreamHub.clearSession(removedSessionId);
      }

      set((state) => {
        const nextSessions = { ...state.sessions };
        if (removedSessionId) {
          delete nextSessions[removedSessionId];
        }
        const nextBroadcastIds = removedSessionId
          ? state.broadcastSessionIds.filter((id) => id !== removedSessionId)
          : state.broadcastSessionIds;

        if (!nextRoot) {
          const remainingTabs = state.tabs.filter((t) => t.id !== tabId);
          const nextActiveTabId =
            state.activeTabId === tabId
              ? remainingTabs[remainingTabs.length - 1]?.id ?? null
              : state.activeTabId;
          return {
            sessions: nextSessions,
            tabs: remainingTabs,
            activeTabId: nextActiveTabId,
            broadcastSessionIds: nextBroadcastIds,
          };
        }

        const remainingPaneIds = collectPaneIds(nextRoot);
        const nextFocused = remainingPaneIds.includes(tab.focusedPaneId)
          ? tab.focusedPaneId
          : remainingPaneIds[0];

        return {
          sessions: nextSessions,
          tabs: state.tabs.map((t) =>
            t.id === tabId
              ? { ...t, root: nextRoot, focusedPaneId: nextFocused }
              : t
          ),
          broadcastSessionIds: nextBroadcastIds,
        };
      });
    },

    closeTab: async (tabId) => {
      const tab = get().tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const sessionIds = collectSessionIds(tab.root);
      await Promise.allSettled(sessionIds.map((sid) => terminalClose(sid)));
      sessionIds.forEach((sid) => terminalStreamHub.clearSession(sid));

      set((state) => {
        const nextSessions = { ...state.sessions };
        for (const sid of sessionIds) {
          delete nextSessions[sid];
        }
        const remainingTabs = state.tabs.filter((t) => t.id !== tabId);
        const nextActiveTabId =
          state.activeTabId === tabId
            ? remainingTabs[remainingTabs.length - 1]?.id ?? null
            : state.activeTabId;
        return {
          sessions: nextSessions,
          tabs: remainingTabs,
          activeTabId: nextActiveTabId,
          broadcastSessionIds: state.broadcastSessionIds.filter(
            (id) => !sessionIds.includes(id)
          ),
        };
      });
    },

    setBroadcastEnabled: (enabled) =>
      set((state) => {
        if (enabled && state.broadcastSessionIds.length === 0) {
          return {
            broadcastEnabled: true,
            broadcastSessionIds: Object.keys(state.sessions),
          };
        }
        return { broadcastEnabled: enabled };
      }),

    toggleBroadcastSession: (sessionId) =>
      set((state) => {
        const exists = state.broadcastSessionIds.includes(sessionId);
        return {
          broadcastSessionIds: exists
            ? state.broadcastSessionIds.filter((id) => id !== sessionId)
            : [...state.broadcastSessionIds, sessionId],
        };
      }),

    setBroadcastSessionIds: (sessionIds) =>
      set({ broadcastSessionIds: sessionIds }),

    openHostInSftp: (hostId) =>
      set({
        activeSftpHostId: hostId,
        activeSection: "sftp",
      }),

    clearActiveSftpHost: () =>
      set({
        activeSftpHostId: null,
      }),

    queueUpload: async (sftpId, localPath, remotePath, resume = false) => {
      const transferId = genId("tx");
      const fileName =
        localPath.split(/[\\/]/).filter(Boolean).pop() ?? localPath;
      const item: SftpTransferItem = {
        transferId,
        sftpId,
        direction: "upload",
        localPath,
        remotePath,
        fileName,
        bytesTransferred: 0,
        totalBytes: 0,
        status: "running",
        startedAt: new Date().toISOString(),
      };
      set((state) => ({
        transfers: [item, ...state.transfers],
      }));
      try {
        await sftpUpload(sftpId, transferId, localPath, remotePath, resume);
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.transferId === transferId && t.status === "running"
              ? {
                  ...t,
                  status: "completed",
                  bytesTransferred: t.totalBytes || t.bytesTransferred,
                }
              : t
          ),
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.transferId === transferId
              ? { ...t, status: "error", error: message }
              : t
          ),
        }));
      }
    },

    queueFileUploads: async (sftpId, remoteDir, filesOrBatch) => {
      const batch: DroppedUploadBatch = isDroppedUploadBatch(filesOrBatch)
        ? filesOrBatch
        : extractInputFilesWithRelativePaths(filesOrBatch);
      const isTauri = isTauriRuntime();
      const STREAM_CHUNK_BYTES = 256 * 1024;

      const createdDirs = new Set<string>();
      for (const emptyDir of batch.emptyDirs) {
        const parts = emptyDir
          .replace(/\\/g, "/")
          .split("/")
          .map((seg) => seg.trim())
          .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
        let prefix = "";
        for (const part of parts) {
          prefix = prefix ? `${prefix}/${part}` : part;
          const targetDir = normalizeRelativeUploadPath(remoteDir, prefix);
          if (createdDirs.has(targetDir)) continue;
          createdDirs.add(targetDir);
          try {
            await sftpMkdir(sftpId, targetDir);
          } catch {
            // Directory may already exist on the remote host.
          }
        }
      }

      for (const entry of batch.files) {
        const { file, relativePath } = entry;
        const transferId = genId("tx");
        const remotePath = normalizeRelativeUploadPath(remoteDir, relativePath);
        const displayName = relativePath || file.name;
        const item: SftpTransferItem = {
          transferId,
          sftpId,
          direction: "upload",
          localPath: displayName,
          remotePath,
          fileName: displayName,
          bytesTransferred: 0,
          totalBytes: file.size,
          status: "running",
          startedAt: new Date().toISOString(),
        };
        set((state) => ({
          transfers: [item, ...state.transfers],
        }));
        try {
          if (!isTauri) {
            const written = await sftpWebUploadFile(
              sftpId,
              transferId,
              remoteDir,
              file,
              relativePath
            );
            set((state) => ({
              transfers: state.transfers.map((t) =>
                t.transferId === transferId
                  ? {
                      ...t,
                      status: "completed",
                      bytesTransferred: written,
                      totalBytes: file.size || written,
                    }
                  : t
              ),
            }));
          } else {
            await sftpUploadStreamStart(
              sftpId,
              transferId,
              displayName,
              remotePath,
              file.size
            );
            let offset = 0;
            while (offset < file.size) {
              const slice = file.slice(offset, offset + STREAM_CHUNK_BYTES);
              const buf = new Uint8Array(await slice.arrayBuffer());
              const b64 = uint8ArrayToBase64(buf);
              await sftpUploadStreamChunk(transferId, b64);
              offset += buf.byteLength;
            }
            await sftpUploadStreamFinish(transferId, false);
            set((state) => ({
              transfers: state.transfers.map((t) =>
                t.transferId === transferId
                  ? {
                      ...t,
                      status: "completed",
                      bytesTransferred: offset,
                      totalBytes: file.size || offset,
                    }
                  : t
              ),
            }));
          }
        } catch (err) {
          if (isTauri) {
            await sftpUploadStreamFinish(transferId, true).catch(() => {});
          }
          const message = err instanceof Error ? err.message : String(err);
          set((state) => ({
            transfers: state.transfers.map((t) =>
              t.transferId === transferId
                ? { ...t, status: "error", error: message }
                : t
            ),
          }));
          get().pushToast({
            kind: "error",
            title: tStore("transfer.uploadFailed", { name: displayName }),
            message,
          });
        }
      }
    },

    queueWebUploads: async (sftpId, remoteDir, files) => {
      await get().queueFileUploads(sftpId, remoteDir, files);
    },

    queueDownload: async (sftpId, remotePath, localPath, resume = false) => {
      const transferId = genId("tx");
      const fileName =
        remotePath.split("/").filter(Boolean).pop() ?? remotePath;
      const item: SftpTransferItem = {
        transferId,
        sftpId,
        direction: "download",
        localPath,
        remotePath,
        fileName,
        bytesTransferred: 0,
        totalBytes: 0,
        status: "running",
        startedAt: new Date().toISOString(),
      };
      set((state) => ({
        transfers: [item, ...state.transfers],
      }));
      try {
        await sftpDownload(sftpId, transferId, remotePath, localPath, resume);
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.transferId === transferId && t.status === "running"
              ? {
                  ...t,
                  status: "completed",
                  bytesTransferred: t.totalBytes || t.bytesTransferred,
                }
              : t
          ),
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        set((state) => ({
          transfers: state.transfers.map((t) =>
            t.transferId === transferId
              ? { ...t, status: "error", error: message }
              : t
          ),
        }));
      }
    },

    retryTransfer: async (transfer) => {
      if (!isTauriRuntime()) {
        get().pushToast({
          kind: "info",
          title: tStore("transfer.reselectUpload"),
          message: tStore("transfer.reselectUploadMsg"),
        });
        return;
      }
      if (transfer.direction === "upload") {
        await get().queueUpload(
          transfer.sftpId,
          transfer.localPath,
          transfer.remotePath,
          true
        );
      } else {
        await get().queueDownload(
          transfer.sftpId,
          transfer.remotePath,
          transfer.localPath,
          true
        );
      }
    },

    clearCompletedTransfers: () =>
      set((state) => ({
        transfers: state.transfers.filter((t) => t.status === "running"),
      })),
  };
});
