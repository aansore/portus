import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronUp,
  Download,
  Edit3,
  File,
  Folder,
  FolderPlus,
  FolderSync,
  FolderUp,
  HardDrive,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  Unplug,
  Upload,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import {
  buildPortusDragPayload,
  extractDroppedWebItems,
  extractInputFilesWithRelativePaths,
  hitTestPane,
  parsePortusDragPayload,
  type DroppedUploadBatch,
  type PortusDragEntry,
} from "../lib/sftpDragDrop";
import {
  getAndroidStorageState,
  isTauriRuntime,
  onAndroidStoragePermissionChange,
  requestAndroidStoragePermission,
  sftpChmod,
  sftpClose,
  sftpDelete,
  sftpListDir,
  sftpListLocalDir,
  sftpMkdir,
  sftpOpen,
  sftpRename,
  sftpWebDownloadUrl,
  sftpWebEnsureAuth,
} from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import { resolveSftpHostSelection } from "../lib/sftpHostPicker";
import type { SftpEntry } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { RemoteEditorModal } from "./RemoteEditorModal";
import { SftpHostSelect } from "./SftpHostSelect";
import { TransferQueue } from "./TransferQueue";

function joinRemotePath(base: string, name: string): string {
  if (base === "/" || !base) return `/${name}`;
  return `${base.replace(/\/+$/, "")}/${name}`;
}

function joinLocalPath(base: string, name: string): string {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const trimmed = base.replace(/[\\/]+$/, "");
  return trimmed ? `${trimmed}${sep}${name}` : `${sep}${name}`;
}

function parentPath(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (!clean || clean === "/") return "/";
  if (/^[A-Za-z]:$/.test(clean)) return `${clean}\\`;
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (idx < 0) return "/";
  if (idx === 0) return "/";
  const parent = clean.slice(0, idx);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

function formatSize(size: number, isDir: boolean): string {
  if (isDir) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024)
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const SftpView: React.FC = () => {
  const { t } = useI18n();
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const platform = usePortusStore((s) => s.platform);
  const activeSection = usePortusStore((s) => s.activeSection);
  const activeSftpHostId = usePortusStore((s) => s.activeSftpHostId);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const clearActiveSftpHost = usePortusStore((s) => s.clearActiveSftpHost);
  const queueUpload = usePortusStore((s) => s.queueUpload);
  const queueFileUploads = usePortusStore((s) => s.queueFileUploads);
  const queueDownload = usePortusStore((s) => s.queueDownload);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();
  const isWeb = !isTauri;
  const isAndroid = isTauri && platform?.os === "android";
  const isMobileNative = isTauri && Boolean(platform?.isMobile);
  const [isDesktopLayout, setIsDesktopLayout] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => setIsDesktopLayout(e.matches);
    setIsDesktopLayout(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);
  const allowHtmlDrag = isDesktopLayout && !isMobileNative;
  const filePickerRef = useRef<HTMLInputElement>(null);
  const folderPickerRef = useRef<HTMLInputElement>(null);
  const remotePaneRef = useRef<HTMLDivElement>(null);

  const [selectedHostId, setSelectedHostId] = useState<string>(
    activeSftpHostId || hosts[0]?.id || ""
  );
  const [connectedHostId, setConnectedHostId] = useState<string | null>(null);
  const [sftpId, setSftpId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const sftpIdRef = useRef<string | null>(null);
  const remotePathRef = useRef<string>("");
  const lastAutoConnectHostRef = useRef<string | null>(null);

  const [androidStorage, setAndroidStorage] = useState(() =>
    getAndroidStorageState()
  );
  const appLocalFallbackRef = useRef<string>("");

  const [localPath, setLocalPath] = useState("");
  const [localEntries, setLocalEntries] = useState<SftpEntry[]>([]);
  const [localSelected, setLocalSelected] = useState<Set<string>>(new Set());
  const [loadingLocal, setLoadingLocal] = useState(false);

  const [remotePath, setRemotePath] = useState("");
  const [remoteEntries, setRemoteEntries] = useState<SftpEntry[]>([]);
  const [remoteSelected, setRemoteSelected] = useState<Set<string>>(new Set());
  const [loadingRemote, setLoadingRemote] = useState(false);

  const [mobileTab, setMobileTab] = useState<"remote" | "local">("remote");
  const [dragOverPane, setDragOverPane] = useState<"local" | "remote" | null>(
    null
  );
  const [dragOverTargetDir, setDragOverTargetDir] = useState<string | null>(
    null
  );
  const [draggingWebRemote, setDraggingWebRemote] =
    useState<PortusDragEntry | null>(null);
  const [downloadDockOver, setDownloadDockOver] = useState(false);

  // Modals
  const [editorPath, setEditorPath] = useState<string | null>(null);
  const [chmodTarget, setChmodTarget] = useState<{
    entry: SftpEntry;
    octal: string;
  } | null>(null);
  const [mkdirModalOpen, setMkdirModalOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [renameTarget, setRenameTarget] = useState<{
    entry: SftpEntry;
    newName: string;
  } | null>(null);
  const [pendingDeleteEntry, setPendingDeleteEntry] = useState<SftpEntry | null>(
    null
  );
  const [deletingEntry, setDeletingEntry] = useState(false);

  useEffect(() => {
    if (!mkdirModalOpen) return;
    const id = pushBackOverlay(() => setMkdirModalOpen(false));
    return () => popBackOverlay(id);
  }, [mkdirModalOpen]);

  useEffect(() => {
    if (!renameTarget) return;
    const id = pushBackOverlay(() => setRenameTarget(null));
    return () => popBackOverlay(id);
  }, [renameTarget]);

  useEffect(() => {
    if (!chmodTarget) return;
    const id = pushBackOverlay(() => setChmodTarget(null));
    return () => popBackOverlay(id);
  }, [chmodTarget]);

  useEffect(() => {
    sftpIdRef.current = sftpId;
  }, [sftpId]);

  useEffect(() => {
    remotePathRef.current = remotePath;
  }, [remotePath]);

  useEffect(() => {
    return () => {
      if (sftpIdRef.current) {
        void sftpClose(sftpIdRef.current).catch(() => {});
        sftpIdRef.current = null;
      }
    };
  }, []);

  const loadLocalDir = useCallback(
    async (targetPath?: string | null, silentOnError = false) => {
      if (isWeb) return;
      setLoadingLocal(true);
      try {
        const res = await sftpListLocalDir(targetPath ?? null);
        setLocalPath(res.path);
        if (!targetPath && !appLocalFallbackRef.current) {
          appLocalFallbackRef.current = res.path;
        }
        setLocalEntries(res.entries);
        setLocalSelected(new Set());
      } catch (err) {
        if (!silentOnError) {
          pushToast({
            kind: "error",
            title: t("sftp.localDirError"),
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        setLoadingLocal(false);
      }
    },
    [isWeb, pushToast, t]
  );

  const loadRemoteDir = useCallback(
    async (sid: string, targetPath: string) => {
      setLoadingRemote(true);
      try {
        const res = await sftpListDir(sid, targetPath);
        setRemotePath(res.path);
        setRemoteEntries(res.entries);
        setRemoteSelected(new Set());
      } catch (err) {
        pushToast({
          kind: "error",
          title: t("sftp.remoteDirError"),
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setLoadingRemote(false);
      }
    },
    [pushToast, t]
  );

  // Desktop Tauri external OS drag-and-drop (files AND folders)
  useEffect(() => {
    if (!isTauri || isMobileNative || activeSection !== "sftp") return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent(async (event) => {
          if (!active) return;
          const payload = event.payload as {
            type: "enter" | "over" | "drop" | "leave";
            paths?: string[];
            position?: { x: number; y: number };
          };
          if (payload.type === "leave") {
            setDragOverPane(null);
            return;
          }
          const rect = remotePaneRef.current?.getBoundingClientRect() ?? null;
          const overRemote = payload.position
            ? hitTestPane(payload.position, window.devicePixelRatio || 1, rect)
            : false;

          if (payload.type === "enter" || payload.type === "over") {
            setDragOverPane(overRemote && sftpIdRef.current ? "remote" : null);
            return;
          }
          if (payload.type === "drop") {
            setDragOverPane(null);
            const sid = sftpIdRef.current;
            if (!sid || !overRemote || !payload.paths?.length) return;
            const targetBase = remotePathRef.current || "/";
            for (const localFileOrDir of payload.paths) {
              const name =
                localFileOrDir.split(/[\\/]/).filter(Boolean).pop() ?? "item";
              await queueUpload(
                sid,
                localFileOrDir,
                joinRemotePath(targetBase, name),
                false
              );
            }
            await loadRemoteDir(sid, targetBase);
          }
        })
      )
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // Ignore if runtime lacks webview drag-drop hook
      });

    return () => {
      active = false;
      unlisten?.();
      setDragOverPane(null);
    };
  }, [isTauri, isMobileNative, activeSection, queueUpload, loadRemoteDir]);

  const localInitializedRef = useRef(false);

  useEffect(() => {
    if (!isAndroid) return;
    setAndroidStorage(getAndroidStorageState());
    return onAndroidStoragePermissionChange((next) => {
      setAndroidStorage((prev) => {
        if (!prev.granted && next.granted) {
          pushToast({
            kind: "success",
            title: t("sftp.storageGrantedToast"),
          });
          void loadLocalDir(next.path || "/storage/emulated/0");
        }
        return {
          available: true,
          granted: next.granted,
          path: next.path || "/storage/emulated/0",
        };
      });
    });
  }, [isAndroid, loadLocalDir, pushToast, t]);

  useEffect(() => {
    if (!isWeb && activeSection === "sftp" && !localInitializedRef.current) {
      localInitializedRef.current = true;
      if (isAndroid) {
        const st = getAndroidStorageState();
        setAndroidStorage(st);
        if (st.granted) {
          void loadLocalDir(st.path || "/storage/emulated/0");
        } else {
          void loadLocalDir(null, true);
        }
      } else {
        void loadLocalDir(null);
      }
    }
  }, [activeSection, isAndroid, isWeb, loadLocalDir]);

  const connectSftpHost = useCallback(
    async (hostId: string) => {
      if (!hostId) return;
      if (sftpIdRef.current) {
        await sftpClose(sftpIdRef.current).catch(() => {});
        setSftpId(null);
        setConnectedHostId(null);
      }
      setConnecting(true);
      try {
        const opened = await sftpOpen(hostId);
        if (isWeb) {
          await sftpWebEnsureAuth().catch(() => {});
        }
        setSftpId(opened.sftpId);
        setSelectedHostId(hostId);
        setConnectedHostId(hostId);
        setEditorPath(null);
        setMkdirModalOpen(false);
        setRenameTarget(null);
        setChmodTarget(null);
        await loadRemoteDir(opened.sftpId, opened.homeDir || "/");
      } catch (err) {
        pushToast({
          kind: "error",
          title: t("sftp.connFailed"),
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setConnecting(false);
      }
    },
    [isWeb, loadRemoteDir, pushToast, t]
  );

  const handleDisconnectSftp = useCallback(async () => {
    const sid = sftpIdRef.current;
    if (!sid || disconnecting) return;
    setDisconnecting(true);
    try {
      await sftpClose(sid);
      setSftpId(null);
      setConnectedHostId(null);
      setRemotePath("");
      setRemoteEntries([]);
      setRemoteSelected(new Set());
      setEditorPath(null);
      setMkdirModalOpen(false);
      setRenameTarget(null);
      setChmodTarget(null);
      lastAutoConnectHostRef.current = null;
      clearActiveSftpHost();
      pushToast({
        kind: "info",
        title: t("sftp.disconnectedTitle"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.disconnectFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDisconnecting(false);
    }
  }, [clearActiveSftpHost, disconnecting, pushToast, t]);

  const handleSelectHost = useCallback(
    (hostId: string) => {
      const action = resolveSftpHostSelection({
        nextHostId: hostId,
        currentConnectedHostId: connectedHostId,
        hasActiveSession: Boolean(sftpIdRef.current),
      });
      setSelectedHostId(hostId);
      if (action === "clear") {
        clearActiveSftpHost();
        return;
      }
      if (action === "noop") {
        return;
      }
      lastAutoConnectHostRef.current = hostId;
      openHostInSftp(hostId);
      void connectSftpHost(hostId);
    },
    [clearActiveSftpHost, connectedHostId, connectSftpHost, openHostInSftp]
  );

  useEffect(() => {
    if (selectedHostId && !hosts.some((h) => h.id === selectedHostId)) {
      setSelectedHostId("");
    }
  }, [hosts, selectedHostId]);

  useEffect(() => {
    if (!activeSftpHostId) {
      lastAutoConnectHostRef.current = null;
      return;
    }
    setSelectedHostId(activeSftpHostId);
    if (
      (!sftpId || activeSftpHostId !== connectedHostId) &&
      lastAutoConnectHostRef.current !== activeSftpHostId
    ) {
      lastAutoConnectHostRef.current = activeSftpHostId;
      void connectSftpHost(activeSftpHostId);
    }
  }, [activeSftpHostId, connectedHostId, connectSftpHost, sftpId]);

  const selectedHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) ?? null,
    [hosts, selectedHostId]
  );

  const toggleSelect = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    path: string
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleUploadSelected = async () => {
    if (!sftpId || localSelected.size === 0) return;
    const entries = localEntries.filter((e) => localSelected.has(e.path));
    if (entries.length === 0) return;
    for (const entry of entries) {
      await queueUpload(
        sftpId,
        entry.path,
        joinRemotePath(remotePath, entry.name),
        false
      );
    }
    await loadRemoteDir(sftpId, remotePath);
  };

  const handleDownloadSelected = async () => {
    if (!sftpId || remoteSelected.size === 0) return;
    const entries = remoteEntries.filter((e) => remoteSelected.has(e.path));
    if (entries.length === 0) return;
    for (const entry of entries) {
      await queueDownload(
        sftpId,
        entry.path,
        joinLocalPath(localPath, entry.name),
        false
      );
    }
    await loadLocalDir(localPath);
  };

  const handlePickedUploadBatch = async (
    batchOrFiles: FileList | File[] | DroppedUploadBatch,
    targetDir?: string
  ) => {
    if (!sftpId) {
      pushToast({
        kind: "warning",
        title: t("sftp.connectFirstToUpload"),
      });
      return;
    }
    const base = targetDir || remotePath || "/";
    await queueFileUploads(sftpId, base, batchOrFiles);
    await loadRemoteDir(sftpId, remotePath || "/");
  };

  const handleWebDownloadEntry = async (entry: PortusDragEntry) => {
    if (!sftpId) return;
    try {
      await sftpWebEnsureAuth();
      const url = sftpWebDownloadUrl(sftpId, entry.path);
      const a = document.createElement("a");
      a.href = url;
      a.download = entry.isDir ? `${entry.name}.zip` : entry.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.downloadFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDropOnRemote = async (
    e: React.DragEvent,
    targetDirOverride?: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPane(null);
    setDragOverTargetDir(null);
    if (!sftpId) return;

    const targetDir = targetDirOverride || remotePath || "/";

    if (isWeb) {
      const batch = await extractDroppedWebItems(e.dataTransfer);
      if (batch.files.length > 0 || batch.emptyDirs.length > 0) {
        await handlePickedUploadBatch(batch, targetDir);
      }
      return;
    }

    const raw = e.dataTransfer.getData("application/x-portus-local");
    if (!raw) return;
    const entries = parsePortusDragPayload(raw);
    for (const entry of entries) {
      const name =
        entry.name || entry.path.split(/[\\/]/).filter(Boolean).pop() || "item";
      await queueUpload(
        sftpId,
        entry.path,
        joinRemotePath(targetDir, name),
        false
      );
    }
    await loadRemoteDir(sftpId, remotePath || "/");
  };

  const handleDropOnLocal = async (
    e: React.DragEvent,
    targetDirOverride?: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPane(null);
    setDragOverTargetDir(null);
    if (!sftpId || isWeb) return;
    const raw = e.dataTransfer.getData("application/x-portus-remote");
    if (!raw) return;
    const targetDir = targetDirOverride || localPath;
    const entries = parsePortusDragPayload(raw);
    for (const entry of entries) {
      const name =
        entry.name || entry.path.split("/").filter(Boolean).pop() || "item";
      await queueDownload(
        sftpId,
        entry.path,
        joinLocalPath(targetDir, name),
        false
      );
    }
    await loadLocalDir(localPath);
  };

  const handleCreateMkdir = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sftpId || !mkdirName.trim()) return;
    const target = joinRemotePath(remotePath, mkdirName.trim());
    try {
      await sftpMkdir(sftpId, target);
      setMkdirModalOpen(false);
      setMkdirName("");
      await loadRemoteDir(sftpId, remotePath);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.mkdirFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sftpId || !renameTarget || !renameTarget.newName.trim()) return;
    const nextPath = joinRemotePath(
      parentPath(renameTarget.entry.path),
      renameTarget.newName.trim()
    );
    try {
      await sftpRename(sftpId, renameTarget.entry.path, nextPath);
      setRenameTarget(null);
      await loadRemoteDir(sftpId, remotePath);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.renameFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDeleteRemoteEntry = async (entry: SftpEntry) => {
    if (!sftpId) return;
    try {
      await sftpDelete(sftpId, entry.path, entry.isDir);
      await loadRemoteDir(sftpId, remotePath);
      pushToast({
        kind: "info",
        title: t("sftp.deletedToast", { name: entry.name }),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.deleteFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmDeleteEntry = async () => {
    if (!pendingDeleteEntry) return;
    setDeletingEntry(true);
    try {
      await handleDeleteRemoteEntry(pendingDeleteEntry);
      setPendingDeleteEntry(null);
    } finally {
      setDeletingEntry(false);
    }
  };

  const handleSaveChmod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sftpId || !chmodTarget) return;
    const parsed = parseInt(chmodTarget.octal.trim(), 8);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 0o7777) {
      pushToast({
        kind: "error",
        title: t("sftp.invalidOctal"),
        message: t("sftp.invalidOctalMsg"),
      });
      return;
    }
    try {
      await sftpChmod(sftpId, chmodTarget.entry.path, parsed);
      setChmodTarget(null);
      await loadRemoteDir(sftpId, remotePath);
      pushToast({ kind: "success", title: t("sftp.permsUpdated") });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("sftp.chmodFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const androidExtRoot = androidStorage.path || "/storage/emulated/0";
  const androidShortcuts = useMemo(
    () => [
      { label: t("sftp.shortcutStorage"), path: androidExtRoot },
      { label: t("sftp.shortcutDownload"), path: `${androidExtRoot}/Download` },
      { label: t("sftp.shortcutDocuments"), path: `${androidExtRoot}/Documents` },
      ...(appLocalFallbackRef.current
        ? [{ label: t("sftp.shortcutApp"), path: appLocalFallbackRef.current }]
        : []),
    ],
    [androidExtRoot, t]
  );

  return (
    <div className="mobile-nav-clearance relative flex h-full flex-col overflow-hidden">
      <input
        ref={filePickerRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handlePickedUploadBatch(e.target.files);
            e.target.value = "";
          }
        }}
      />
      <input
        ref={folderPickerRef}
        type="file"
        multiple
        className="hidden"
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            const batch = extractInputFilesWithRelativePaths(e.target.files);
            void handlePickedUploadBatch(batch);
            e.target.value = "";
          }
        }}
      />

      {/* Connection Header */}
      <div className="mobile-header-safe liquid-glass relative z-30 flex flex-col gap-2.5 rounded-none border-x-0 border-t-0 px-4 pb-3 shadow-none lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex items-center gap-2 text-sm font-bold text-ink">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
              <FolderSync className="h-4 w-4" />
            </span>
            <span>{t("sftp.title")}</span>
            <span
              className={`h-2 w-2 rounded-full transition-colors ${
                connecting
                  ? "animate-pulse bg-amber-400"
                  : sftpId
                    ? "bg-emerald-500"
                    : "bg-ink-muted/40"
              }`}
              aria-hidden="true"
            />
          </div>

          <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <SftpHostSelect
              className="min-w-0 flex-1 sm:flex-initial"
              hosts={hosts}
              groups={groups}
              selectedHostId={selectedHostId}
              connectedHostId={connectedHostId}
              connecting={connecting}
              disabled={disconnecting}
              onSelectHost={handleSelectHost}
            />

            <button
              type="button"
              disabled={!selectedHostId || connecting || disconnecting}
              onClick={() => void connectSftpHost(selectedHostId)}
              className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-brand px-3.5 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover disabled:opacity-50"
            >
              {connecting ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Server className="h-3.5 w-3.5" />
              )}
              <span>{sftpId ? t("sftp.reconnect") : t("sftp.connect")}</span>
            </button>

            {sftpId && (
              <button
                type="button"
                disabled={disconnecting || connecting}
                onClick={() => void handleDisconnectSftp()}
                className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-rose-500/40 bg-rose-500/12 px-3 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
              >
                {disconnecting ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Unplug className="h-3.5 w-3.5" />
                )}
                <span>
                  {disconnecting ? t("sftp.disconnecting") : t("sftp.disconnect")}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Batch Transfer / System File & Folder Picker Upload Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {isWeb ? (
            <>
              <button
                type="button"
                disabled={!sftpId}
                onClick={() => filePickerRef.current?.click()}
                className="liquid-glass-pill flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-ink transition hover:opacity-90 disabled:opacity-40"
              >
                <Upload className="h-3.5 w-3.5 text-brand-text" />
                <span>{t("sftp.uploadFiles")}</span>
              </button>
              <button
                type="button"
                disabled={!sftpId}
                onClick={() => folderPickerRef.current?.click()}
                className="flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-3 py-1.5 text-xs font-semibold text-brand-text transition hover:opacity-90 disabled:opacity-40"
              >
                <FolderUp className="h-3.5 w-3.5" />
                <span>{t("sftp.uploadFolder")}</span>
              </button>
            </>
          ) : (
            <>
              {isMobileNative && (
                <button
                  type="button"
                  disabled={!sftpId}
                  onClick={() => filePickerRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-3 py-1.5 text-xs font-semibold text-brand-text hover:opacity-90 disabled:opacity-40"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{t("sftp.pickAndUpload")}</span>
                </button>
              )}
              <button
                type="button"
                disabled={!sftpId || localSelected.size === 0}
                onClick={() => void handleUploadSelected()}
                className="flex items-center gap-1 rounded-full border border-brand/40 bg-brand-soft px-3 py-1.5 text-xs font-semibold text-brand-text hover:opacity-90 disabled:opacity-40"
              >
                <span>{t("sftp.uploadCount", { count: localSelected.size })}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!sftpId || remoteSelected.size === 0}
                onClick={() => void handleDownloadSelected()}
                className="flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-40 dark:text-emerald-300"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>
                  {t("sftp.downloadCount", { count: remoteSelected.size })}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Mobile Tab Switcher (Desktop/Mobile Native dual-pane only) */}
      {!isWeb && (
        <div className="px-3 pt-2.5 md:hidden">
          <div className="liquid-glass-pill grid grid-cols-2 gap-1 rounded-full p-1">
            <button
              type="button"
              onClick={() => setMobileTab("local")}
              className={`rounded-full py-1.5 text-xs font-semibold transition ${
                mobileTab === "local"
                  ? "bg-brand text-white shadow-sm"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {t("sftp.localFiles")}
            </button>
            <button
              type="button"
              onClick={() => setMobileTab("remote")}
              className={`truncate rounded-full px-2 py-1.5 text-xs font-semibold transition ${
                mobileTab === "remote"
                  ? "bg-brand text-white shadow-sm"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {t("sftp.remoteTab", {
                name: selectedHost?.name ?? t("sftp.disconnectedLabel"),
              })}
            </button>
          </div>
        </div>
      )}

      {/* File Browser(s) */}
      <div
        className={`grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 ${
          isWeb ? "" : "md:grid-cols-2"
        }`}
      >
        {/* Local Pane (Tauri native only) */}
        {!isWeb && (
          <div
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("application/x-portus-remote")) {
                e.preventDefault();
                setDragOverPane("local");
              }
            }}
            onDragLeave={() => setDragOverPane(null)}
            onDrop={(e) => void handleDropOnLocal(e)}
            className={`liquid-glass-card flex min-h-0 flex-col overflow-hidden rounded-3xl transition ${
              mobileTab === "local" ? "flex" : "hidden md:flex"
            } ${
              dragOverPane === "local"
                ? "border-emerald-500 ring-2 ring-emerald-500/30"
                : ""
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-muted/40 px-3 py-2.5">
              <span className="rounded-full bg-surface px-2 py-0.5 text-[10px] font-bold uppercase text-ink-secondary shadow-sm">
                {t("sftp.localBadge")}
              </span>
              <button
                type="button"
                onClick={() => void loadLocalDir(parentPath(localPath))}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                title={t("common.upDir")}
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <input
                type="text"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadLocalDir(localPath);
                }}
                className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1 font-mono text-xs text-ink outline-none focus:border-brand"
              />
              <button
                type="button"
                onClick={() => void loadLocalDir(localPath)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                title={t("common.refresh")}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingLocal ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            {/* Android Storage Permission Banner or Quick-Jump Pills */}
            {isAndroid && androidStorage.available && !androidStorage.granted && (
              <div className="flex flex-col gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs">
                <div className="flex items-start gap-2 text-amber-700 dark:text-amber-200">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <div>
                    <div className="font-semibold">
                      {t("sftp.storagePermTitle")}
                    </div>
                    <p className="mt-0.5 text-[11px] opacity-90">
                      {t("sftp.storagePermDesc")}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      requestAndroidStoragePermission();
                    }}
                    className="flex items-center gap-1.5 rounded-full bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <HardDrive className="h-3.5 w-3.5" />
                    <span>{t("sftp.grantFileAccess")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!sftpId}
                    onClick={() => filePickerRef.current?.click()}
                    className="flex items-center gap-1.5 rounded-full border border-brand/40 bg-brand-soft px-3 py-1 text-[11px] font-semibold text-brand-text hover:opacity-90 disabled:opacity-40"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t("sftp.pickAndUpload")}</span>
                  </button>
                </div>
              </div>
            )}

            {isAndroid && androidStorage.granted && (
              <div className="flex items-center gap-1.5 overflow-x-auto border-b border-line bg-surface-muted/30 px-3 py-1.5">
                {androidShortcuts.map((sc) => (
                  <button
                    key={sc.path}
                    type="button"
                    onClick={() => void loadLocalDir(sc.path)}
                    className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      localPath === sc.path
                        ? "border-brand/40 bg-brand-soft text-brand-text"
                        : "border-line bg-surface text-ink-secondary hover:text-ink"
                    }`}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 divide-y divide-line overflow-y-auto">
              {localEntries.length === 0 && !loadingLocal && (
                <div className="px-4 py-10 text-center text-xs text-ink-muted">
                  {t("sftp.emptyLocalDir")}
                </div>
              )}
              {localEntries.map((entry) => {
                const checked = localSelected.has(entry.path);
                const isDropTarget =
                  entry.isDir && dragOverTargetDir === `local:${entry.path}`;
                return (
                  <div
                    key={entry.path}
                    draggable={allowHtmlDrag}
                    onDragStart={(e) => {
                      const list: PortusDragEntry[] = checked
                        ? localEntries
                            .filter((item) => localSelected.has(item.path))
                            .map((item) => ({
                              path: item.path,
                              name: item.name,
                              isDir: item.isDir,
                            }))
                        : [
                            {
                              path: entry.path,
                              name: entry.name,
                              isDir: entry.isDir,
                            },
                          ];
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData(
                        "application/x-portus-local",
                        buildPortusDragPayload(list)
                      );
                    }}
                    onDragOver={(e) => {
                      if (
                        entry.isDir &&
                        e.dataTransfer.types.includes(
                          "application/x-portus-remote"
                        )
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverPane("local");
                        setDragOverTargetDir(`local:${entry.path}`);
                      }
                    }}
                    onDragLeave={() => {
                      if (isDropTarget) setDragOverTargetDir(null);
                    }}
                    onDrop={(e) => {
                      if (
                        entry.isDir &&
                        e.dataTransfer.types.includes(
                          "application/x-portus-remote"
                        )
                      ) {
                        void handleDropOnLocal(e, entry.path);
                      }
                    }}
                    onDoubleClick={() => {
                      if (entry.isDir) void loadLocalDir(entry.path);
                    }}
                    className={`flex items-center justify-between gap-2 px-3 py-2.5 text-xs transition hover:bg-surface-hover ${
                      checked ? "bg-brand-soft/60" : ""
                    } ${
                      isDropTarget
                        ? "bg-emerald-500/15 ring-1 ring-inset ring-emerald-500"
                        : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          toggleSelect(setLocalSelected, entry.path)
                        }
                        className="h-3.5 w-3.5 rounded accent-blue-600"
                      />
                      {entry.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-ink-muted" />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDir) void loadLocalDir(entry.path);
                          else toggleSelect(setLocalSelected, entry.path);
                        }}
                        className="truncate text-left font-medium text-ink hover:text-brand-text"
                      >
                        {entry.name}
                      </button>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-ink-muted">
                      <span>{formatSize(entry.size, entry.isDir)}</span>
                      <span className="hidden sm:inline">
                        {entry.permissions}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            {localEntries.length > 0 && (
              <div className="flex items-center justify-between border-t border-line bg-surface-muted/30 px-3 py-1.5 text-[11px] text-ink-muted">
                <span className="tabular-nums">
                  {t("sftp.itemsCount", { count: localEntries.length })}
                </span>
                {localSelected.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setLocalSelected(new Set())}
                    className="rounded-full bg-brand-soft px-2.5 py-0.5 font-semibold text-brand-text hover:opacity-85"
                  >
                    {t("sftp.selectedCount", { count: localSelected.size })} ·{" "}
                    {t("sftp.clearSelection")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Remote Pane */}
        <div
          ref={remotePaneRef}
          onDragOver={(e) => {
            if (
              (isWeb && e.dataTransfer.types.includes("Files")) ||
              (!isWeb &&
                e.dataTransfer.types.includes("application/x-portus-local"))
            ) {
              e.preventDefault();
              setDragOverPane("remote");
            }
          }}
          onDragLeave={() => setDragOverPane(null)}
          onDrop={(e) => void handleDropOnRemote(e)}
          className={`liquid-glass-card flex min-h-0 flex-col overflow-hidden rounded-3xl transition ${
            !isWeb && mobileTab !== "remote" ? "hidden md:flex" : "flex"
          } ${
            dragOverPane === "remote"
              ? "border-brand ring-2 ring-brand/30"
              : ""
          }`}
        >
          <div className="flex items-center gap-2 border-b border-line bg-surface-muted/40 px-3 py-2.5">
            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-bold uppercase text-brand-text">
              {t("sftp.remoteBadge")}
            </span>
            <button
              type="button"
              disabled={!sftpId}
              onClick={() =>
                sftpId && void loadRemoteDir(sftpId, parentPath(remotePath))
              }
              className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
              title={t("common.upDir")}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <input
              type="text"
              disabled={!sftpId}
              value={remotePath}
              onChange={(e) => setRemotePath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && sftpId) {
                  void loadRemoteDir(sftpId, remotePath);
                }
              }}
              placeholder="/home/user"
              className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1 font-mono text-xs text-ink outline-none focus:border-brand disabled:opacity-50"
            />
            <button
              type="button"
              disabled={!sftpId}
              onClick={() => setMkdirModalOpen(true)}
              className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
              title={t("sftp.newRemoteFolder")}
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!sftpId}
              onClick={() => sftpId && void loadRemoteDir(sftpId, remotePath)}
              className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-40"
              title={t("common.refresh")}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingRemote ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {!sftpId ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-soft text-brand-text shadow-sm">
                <Server className="h-7 w-7" />
              </div>
              <p className="mt-4 text-sm font-bold text-ink">
                {selectedHost
                  ? t("sftp.readyToConnect", { name: selectedHost.name })
                  : t("sftp.selectAndConnect")}
              </p>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-ink-secondary">
                {isWeb
                  ? t("sftp.hintWeb")
                  : isMobileNative
                    ? t("sftp.hintMobile")
                    : t("sftp.hintDesktop")}
              </p>
              {selectedHost && (
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => void connectSftpHost(selectedHost.id)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand px-5 py-2 text-xs font-semibold text-white shadow-card transition hover:bg-brand-hover disabled:opacity-50"
                >
                  {connecting ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderSync className="h-3.5 w-3.5" />
                  )}
                  <span>{t("sftp.connect")}</span>
                </button>
              )}
              <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-muted/60 px-3 py-1 text-[11px] font-medium text-ink-muted">
                <FolderUp className="h-3 w-3 text-brand-text" />
                <span>{t("sftp.dragDropCapabilityHint")}</span>
              </div>
            </div>
          ) : (
            <div className="relative flex-1 divide-y divide-line overflow-y-auto">
              {dragOverPane === "remote" && !dragOverTargetDir && (
                <div className="pointer-events-none sticky top-2 z-10 mx-3 mt-2 rounded-xl border border-dashed border-brand bg-brand-soft/95 px-3 py-2 text-center text-xs font-semibold text-brand-text shadow-sm backdrop-blur">
                  {t("sftp.dropToUploadHint")}
                </div>
              )}

              {remoteEntries.length === 0 && !loadingRemote && (
                <div className="px-4 py-10 text-center text-xs text-ink-muted">
                  {t("sftp.emptyRemoteDir")}
                </div>
              )}
              {remoteEntries.map((entry) => {
                const checked = remoteSelected.has(entry.path);
                const isDropTarget =
                  entry.isDir && dragOverTargetDir === `remote:${entry.path}`;
                return (
                  <div
                    key={entry.path}
                    draggable={allowHtmlDrag}
                    onDragStart={(e) => {
                      const dragList: PortusDragEntry[] =
                        !isWeb && checked
                          ? remoteEntries
                              .filter((item) => remoteSelected.has(item.path))
                              .map((item) => ({
                                path: item.path,
                                name: item.name,
                                isDir: item.isDir,
                              }))
                          : [
                              {
                                path: entry.path,
                                name: entry.name,
                                isDir: entry.isDir,
                              },
                            ];
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData(
                        "application/x-portus-remote",
                        buildPortusDragPayload(dragList)
                      );
                      if (isWeb && sftpId) {
                        const url = sftpWebDownloadUrl(sftpId, entry.path);
                        const mime = entry.isDir
                          ? "application/zip"
                          : "application/octet-stream";
                        const fileName = entry.isDir
                          ? `${entry.name}.zip`
                          : entry.name;
                        try {
                          e.dataTransfer.setData(
                            "DownloadURL",
                            `${mime}:${fileName}:${url}`
                          );
                        } catch {
                          // Browser may ignore DownloadURL
                        }
                        setDraggingWebRemote({
                          path: entry.path,
                          name: entry.name,
                          isDir: entry.isDir,
                        });
                      }
                    }}
                    onDragEnd={() => {
                      setDraggingWebRemote(null);
                      setDownloadDockOver(false);
                      setDragOverTargetDir(null);
                    }}
                    onDragOver={(e) => {
                      if (
                        entry.isDir &&
                        ((isWeb && e.dataTransfer.types.includes("Files")) ||
                          (!isWeb &&
                            e.dataTransfer.types.includes(
                              "application/x-portus-local"
                            )))
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverPane("remote");
                        setDragOverTargetDir(`remote:${entry.path}`);
                      }
                    }}
                    onDragLeave={() => {
                      if (isDropTarget) setDragOverTargetDir(null);
                    }}
                    onDrop={(e) => {
                      if (
                        entry.isDir &&
                        ((isWeb && e.dataTransfer.types.includes("Files")) ||
                          (!isWeb &&
                            e.dataTransfer.types.includes(
                              "application/x-portus-local"
                            )))
                      ) {
                        void handleDropOnRemote(e, entry.path);
                      }
                    }}
                    onDoubleClick={() => {
                      if (entry.isDir) {
                        void loadRemoteDir(sftpId, entry.path);
                      } else {
                        setEditorPath(entry.path);
                      }
                    }}
                    className={`group flex items-center justify-between gap-2 px-3 py-2.5 text-xs transition hover:bg-surface-hover ${
                      checked ? "bg-brand-soft/60" : ""
                    } ${
                      isDropTarget
                        ? "bg-brand-soft ring-1 ring-inset ring-brand"
                        : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {!isWeb && (
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            toggleSelect(setRemoteSelected, entry.path)
                          }
                          className="h-3.5 w-3.5 rounded accent-blue-600"
                        />
                      )}
                      {entry.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-brand" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-ink-muted" />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDir) {
                            void loadRemoteDir(sftpId, entry.path);
                          } else {
                            setEditorPath(entry.path);
                          }
                        }}
                        className="truncate text-left font-medium text-ink hover:text-brand-text"
                      >
                        {entry.name}
                      </button>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                        {formatSize(entry.size, entry.isDir)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setChmodTarget({
                            entry,
                            octal: (entry.mode & 0o777)
                              .toString(8)
                              .padStart(3, "0"),
                          })
                        }
                        title={t("sftp.chmodTitle")}
                        className="flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10px] text-ink-muted hover:bg-surface-muted hover:text-ink"
                      >
                        <Lock className="h-3 w-3 sm:hidden" />
                        <span className="hidden sm:inline">
                          {entry.permissions}
                        </span>
                      </button>
                      {isWeb && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleWebDownloadEntry({
                              path: entry.path,
                              name: entry.name,
                              isDir: entry.isDir,
                            })
                          }
                          title={
                            entry.isDir
                              ? t("sftp.downloadFolderZip")
                              : t("sftp.downloadFile")
                          }
                          className="rounded-md p-1 text-ink-muted hover:bg-emerald-500/12 hover:text-emerald-600 dark:hover:text-emerald-300"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!entry.isDir && (
                        <button
                          type="button"
                          onClick={() => setEditorPath(entry.path)}
                          title={t("sftp.editRemoteFile")}
                          className="rounded-md p-1 text-ink-muted hover:bg-brand-soft hover:text-brand-text"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setRenameTarget({ entry, newName: entry.name })
                        }
                        title={t("common.rename")}
                        className="rounded-md p-1 text-ink-muted hover:bg-surface-muted hover:text-ink"
                      >
                        <span className="text-[10px] font-semibold">
                          {t("sftp.mvShort")}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteEntry(entry)}
                        title={t("common.delete")}
                        className="rounded-md p-1 text-ink-muted hover:bg-rose-500/12 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {sftpId && remoteEntries.length > 0 && (
            <div className="flex items-center justify-between border-t border-line bg-surface-muted/30 px-3 py-1.5 text-[11px] text-ink-muted">
              <span className="tabular-nums">
                {t("sftp.itemsCount", { count: remoteEntries.length })}
              </span>
              {!isWeb && remoteSelected.size > 0 && (
                <button
                  type="button"
                  onClick={() => setRemoteSelected(new Set())}
                  className="rounded-full bg-brand-soft px-2.5 py-0.5 font-semibold text-brand-text hover:opacity-85"
                >
                  {t("sftp.selectedCount", { count: remoteSelected.size })} ·{" "}
                  {t("sftp.clearSelection")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Floating Web Drop-to-Download Dock */}
      {isWeb && draggingWebRemote && (
        <div
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("application/x-portus-remote")) {
              e.preventDefault();
              setDownloadDockOver(true);
            }
          }}
          onDragLeave={() => setDownloadDockOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDownloadDockOver(false);
            const raw = e.dataTransfer.getData("application/x-portus-remote");
            const entries = parsePortusDragPayload(raw);
            const target = entries[0] ?? draggingWebRemote;
            setDraggingWebRemote(null);
            if (target) {
              void handleWebDownloadEntry(target);
            }
          }}
          className={`fixed bottom-24 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border-2 border-dashed px-6 py-3 text-xs font-bold shadow-[var(--shadow-floating)] backdrop-blur-xl transition md:bottom-8 ${
            downloadDockOver
              ? "scale-105 border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-200"
              : "border-brand bg-surface/95 text-brand-text"
          }`}
        >
          <Download className="h-4 w-4" />
          <span>
            {draggingWebRemote.isDir
              ? t("sftp.dropToDownloadFolder", { name: draggingWebRemote.name })
              : t("sftp.dropToDownloadFile", { name: draggingWebRemote.name })}
          </span>
        </div>
      )}

      <TransferQueue />

      {sftpId && editorPath && (
        <RemoteEditorModal
          open={Boolean(editorPath)}
          sftpId={sftpId}
          remotePath={editorPath}
          onClose={() => setEditorPath(null)}
          onSaved={() => void loadRemoteDir(sftpId, remotePath)}
        />
      )}

      {/* New Folder Modal */}
      {mkdirModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleCreateMkdir}
            className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
          >
            <h3 className="text-sm font-bold text-ink">
              {t("sftp.createDirTitle")}
            </h3>
            <input
              type="text"
              autoFocus
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder="new-folder"
              className="mt-3 w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMkdirModalOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                {t("common.create")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleConfirmRename}
            className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
          >
            <h3 className="text-sm font-bold text-ink">
              {t("sftp.renameTitle", { name: renameTarget.entry.name })}
            </h3>
            <input
              type="text"
              autoFocus
              value={renameTarget.newName}
              onChange={(e) =>
                setRenameTarget((r) =>
                  r ? { ...r, newName: e.target.value } : null
                )
              }
              className="mt-3 w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                {t("common.rename")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Chmod Permissions Modal */}
      {chmodTarget &&
        (() => {
          const numericMode = Number.isNaN(parseInt(chmodTarget.octal, 8))
            ? 0
            : parseInt(chmodTarget.octal, 8) & 0o777;
          const toggleBit = (bit: number) => {
            const next = numericMode ^ bit;
            setChmodTarget((c) =>
              c ? { ...c, octal: next.toString(8).padStart(3, "0") } : null
            );
          };
          const scopes = [
            { label: t("sftp.owner"), shift: 6 },
            { label: t("sftp.group"), shift: 3 },
            { label: t("sftp.others"), shift: 0 },
          ];
          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
              <form
                onSubmit={handleSaveChmod}
                className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-ink">
                    {t("sftp.chmodModalTitle")}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setChmodTarget(null)}
                    className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                  {chmodTarget.entry.path}
                </div>

                <div className="mt-4 space-y-2 rounded-xl border border-line bg-surface-muted p-3 text-xs">
                  <div className="grid grid-cols-4 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                    <span>{t("sftp.scope")}</span>
                    <span className="text-center">{t("sftp.read")}</span>
                    <span className="text-center">{t("sftp.write")}</span>
                    <span className="text-center">{t("sftp.exec")}</span>
                  </div>
                  {scopes.map((sc) => (
                    <div
                      key={sc.shift}
                      className="grid grid-cols-4 items-center"
                    >
                      <span className="text-ink-secondary">{sc.label}</span>
                      {[4, 2, 1].map((permBit) => {
                        const bit = permBit << sc.shift;
                        const checked = (numericMode & bit) !== 0;
                        return (
                          <div key={permBit} className="flex justify-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBit(bit)}
                              className="h-3.5 w-3.5 accent-blue-600"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="mt-3">
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("sftp.octalMode")}
                  </label>
                  <input
                    type="text"
                    autoFocus
                    value={chmodTarget.octal}
                    onChange={(e) =>
                      setChmodTarget((c) =>
                        c ? { ...c, octal: e.target.value } : null
                      )
                    }
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-sm text-ink outline-none focus:border-brand"
                  />
                </div>
                <div className="mt-2.5 flex gap-1.5">
                  {["600", "644", "755", "775"].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setChmodTarget((c) =>
                          c ? { ...c, octal: preset } : null
                        )
                      }
                      className="rounded-full border border-line bg-surface-muted px-3 py-1 font-mono text-xs font-medium text-ink-secondary hover:border-brand hover:text-brand-text"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="mt-5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setChmodTarget(null)}
                    className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
                  >
                    {t("sftp.applyChmod")}
                  </button>
                </div>
              </form>
            </div>
          );
        })()}

      <ConfirmDialog
        open={Boolean(pendingDeleteEntry)}
        title={t("confirm.deleteRemoteFileTitle")}
        message={
          pendingDeleteEntry?.isDir
            ? t("confirm.deleteRemoteFolderMessage", {
                name: pendingDeleteEntry.name,
              })
            : t("confirm.deleteRemoteFileMessage", {
                name: pendingDeleteEntry?.name ?? "",
              })
        }
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={deletingEntry}
        onConfirm={handleConfirmDeleteEntry}
        onCancel={() => {
          if (!deletingEntry) setPendingDeleteEntry(null);
        }}
      />
    </div>
  );
};
