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
  Lock,
  RefreshCw,
  Server,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  isTauriRuntime,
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
import type { SftpEntry } from "../types";
import { RemoteEditorModal } from "./RemoteEditorModal";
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
  const hosts = usePortusStore((s) => s.hosts);
  const activeSftpHostId = usePortusStore((s) => s.activeSftpHostId);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const queueUpload = usePortusStore((s) => s.queueUpload);
  const queueWebUploads = usePortusStore((s) => s.queueWebUploads);
  const queueDownload = usePortusStore((s) => s.queueDownload);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isWeb = !isTauriRuntime();
  const webFileInputRef = useRef<HTMLInputElement>(null);

  const [selectedHostId, setSelectedHostId] = useState<string>(
    activeSftpHostId || hosts[0]?.id || ""
  );
  const [sftpId, setSftpId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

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

  const loadLocalDir = useCallback(
    async (targetPath?: string | null) => {
      if (isWeb) return;
      setLoadingLocal(true);
      try {
        const res = await sftpListLocalDir(targetPath ?? null);
        setLocalPath(res.path);
        setLocalEntries(res.entries);
        setLocalSelected(new Set());
      } catch (err) {
        pushToast({
          kind: "error",
          title: "Local directory error",
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setLoadingLocal(false);
      }
    },
    [isWeb, pushToast]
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
          title: "Remote directory error",
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setLoadingRemote(false);
      }
    },
    [pushToast]
  );

  const activeSection = usePortusStore((s) => s.activeSection);
  const localInitializedRef = useRef(false);

  useEffect(() => {
    if (!isWeb && activeSection === "sftp" && !localInitializedRef.current) {
      localInitializedRef.current = true;
      void loadLocalDir(null);
    }
  }, [activeSection, isWeb, loadLocalDir]);

  const connectSftpHost = useCallback(
    async (hostId: string) => {
      if (!hostId) return;
      if (sftpId) {
        await sftpClose(sftpId).catch(() => {});
        setSftpId(null);
      }
      setConnecting(true);
      try {
        const opened = await sftpOpen(hostId);
        setSftpId(opened.sftpId);
        setSelectedHostId(hostId);
        await loadRemoteDir(opened.sftpId, opened.homeDir || "/");
      } catch (err) {
        pushToast({
          kind: "error",
          title: "SFTP connection failed",
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setConnecting(false);
      }
    },
    [sftpId, loadRemoteDir, pushToast]
  );

  useEffect(() => {
    if (activeSftpHostId && activeSftpHostId !== selectedHostId) {
      void connectSftpHost(activeSftpHostId);
    }
  }, [activeSftpHostId, selectedHostId, connectSftpHost]);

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
    const files = localEntries.filter(
      (e) => localSelected.has(e.path) && !e.isDir
    );
    if (files.length === 0) {
      pushToast({
        kind: "warning",
        title: "Select files to upload",
        message: "Select one or more local files (non-directory).",
      });
      return;
    }
    for (const file of files) {
      await queueUpload(
        sftpId,
        file.path,
        joinRemotePath(remotePath, file.name),
        false
      );
    }
    await loadRemoteDir(sftpId, remotePath);
  };

  const handleDownloadSelected = async () => {
    if (!sftpId || remoteSelected.size === 0) return;
    const files = remoteEntries.filter(
      (e) => remoteSelected.has(e.path) && !e.isDir
    );
    if (files.length === 0) {
      pushToast({
        kind: "warning",
        title: "Select files to download",
        message: "Select one or more remote files (non-directory).",
      });
      return;
    }
    for (const file of files) {
      await queueDownload(
        sftpId,
        file.path,
        joinLocalPath(localPath, file.name),
        false
      );
    }
    await loadLocalDir(localPath);
  };

  const handleWebFileUploadList = async (files: FileList | File[]) => {
    if (!sftpId || files.length === 0) return;
    await queueWebUploads(sftpId, remotePath || "/", files);
    await loadRemoteDir(sftpId, remotePath || "/");
  };

  const handleWebDownloadFile = async (entry: SftpEntry) => {
    if (!sftpId || entry.isDir) return;
    try {
      await sftpWebEnsureAuth();
      const url = sftpWebDownloadUrl(sftpId, entry.path);
      const a = document.createElement("a");
      a.href = url;
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Download failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDropOnRemote = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverPane(null);
    if (!sftpId) return;

    if (isWeb && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await handleWebFileUploadList(e.dataTransfer.files);
      return;
    }

    const raw = e.dataTransfer.getData("application/x-portus-local");
    if (!raw) return;
    const paths = JSON.parse(raw) as string[];
    for (const lp of paths) {
      const name = lp.split(/[\\/]/).filter(Boolean).pop() ?? "file";
      await queueUpload(sftpId, lp, joinRemotePath(remotePath, name), false);
    }
    await loadRemoteDir(sftpId, remotePath);
  };

  const handleDropOnLocal = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverPane(null);
    if (!sftpId || isWeb) return;
    const raw = e.dataTransfer.getData("application/x-portus-remote");
    if (!raw) return;
    const paths = JSON.parse(raw) as string[];
    for (const rp of paths) {
      const name = rp.split("/").filter(Boolean).pop() ?? "file";
      await queueDownload(sftpId, rp, joinLocalPath(localPath, name), false);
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
        title: "Create folder failed",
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
        title: "Rename failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDeleteRemoteEntry = async (entry: SftpEntry) => {
    if (!sftpId) return;
    try {
      await sftpDelete(sftpId, entry.path, entry.isDir);
      await loadRemoteDir(sftpId, remotePath);
      pushToast({ kind: "info", title: `Deleted ${entry.name}` });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Delete failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveChmod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sftpId || !chmodTarget) return;
    const parsed = parseInt(chmodTarget.octal.trim(), 8);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 0o7777) {
      pushToast({
        kind: "error",
        title: "Invalid octal mode",
        message: "Use octal notation like 755 or 644.",
      });
      return;
    }
    try {
      await sftpChmod(sftpId, chmodTarget.entry.path, parsed);
      setChmodTarget(null);
      await loadRemoteDir(sftpId, remotePath);
      pushToast({ kind: "success", title: "Permissions updated" });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "chmod failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0b0e14]">
      <input
        ref={webFileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleWebFileUploadList(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Connection Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0e131d] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <FolderSync className="h-4 w-4 text-sky-400" />
            <span>SFTP File Manager</span>
          </div>

          <select
            value={selectedHostId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedHostId(id);
              openHostInSftp(id);
            }}
            className="rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
          >
            <option value="">Select SSH host...</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name} ({h.username}@{h.hostname})
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={!selectedHostId || connecting}
            onClick={() => void connectSftpHost(selectedHostId)}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {connecting ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Server className="h-3.5 w-3.5" />
            )}
            {sftpId ? "Reconnect" : "Connect SFTP"}
          </button>
        </div>

        {/* Batch Transfer / Web Upload Buttons */}
        <div className="flex items-center gap-2">
          {isWeb ? (
            <button
              type="button"
              disabled={!sftpId}
              onClick={() => webFileInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Files
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={!sftpId || localSelected.size === 0}
                onClick={() => void handleUploadSelected()}
                className="flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
              >
                Upload ({localSelected.size})
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!sftpId || remoteSelected.size === 0}
                onClick={() => void handleDownloadSelected()}
                className="flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Download ({remoteSelected.size})
              </button>
            </>
          )}
        </div>
      </div>

      {/* Mobile Tab Switcher (Desktop/Mobile Native dual-pane only) */}
      {!isWeb && (
        <div className="grid grid-cols-2 border-b border-slate-800 bg-[#111622] p-1 md:hidden">
          <button
            type="button"
            onClick={() => setMobileTab("local")}
            className={`rounded-md py-1.5 text-xs font-semibold ${
              mobileTab === "local"
                ? "bg-[#1a2234] text-slate-100"
                : "text-slate-400"
            }`}
          >
            Local Files
          </button>
          <button
            type="button"
            onClick={() => setMobileTab("remote")}
            className={`rounded-md py-1.5 text-xs font-semibold ${
              mobileTab === "remote"
                ? "bg-[#1a2234] text-slate-100"
                : "text-slate-400"
            }`}
          >
            Remote ({selectedHost?.name ?? "Disconnected"})
          </button>
        </div>
      )}

      {/* File Browser(s) */}
      <div
        className={`grid min-h-0 flex-1 grid-cols-1 ${
          isWeb
            ? ""
            : "divide-y divide-slate-800 md:grid-cols-2 md:divide-x md:divide-y-0"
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
            className={`flex min-h-0 flex-col bg-[#0b0e14] ${
              mobileTab === "local" ? "flex" : "hidden md:flex"
            } ${dragOverPane === "local" ? "ring-2 ring-inset ring-emerald-500/60" : ""}`}
          >
            <div className="flex items-center gap-2 border-b border-slate-800/80 bg-[#111622] px-3 py-2">
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                Local
              </span>
              <button
                type="button"
                onClick={() => void loadLocalDir(parentPath(localPath))}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                title="Up directory"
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
                className="min-w-0 flex-1 rounded border border-slate-800 bg-[#0b0e14] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus:border-sky-500"
              />
              <button
                type="button"
                onClick={() => void loadLocalDir(localPath)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                title="Refresh"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingLocal ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-800/40">
              {localEntries.map((entry) => {
                const checked = localSelected.has(entry.path);
                return (
                  <div
                    key={entry.path}
                    draggable={!entry.isDir}
                    onDragStart={(e) => {
                      const list = checked
                        ? Array.from(localSelected)
                        : [entry.path];
                      e.dataTransfer.setData(
                        "application/x-portus-local",
                        JSON.stringify(list)
                      );
                    }}
                    onDoubleClick={() => {
                      if (entry.isDir) void loadLocalDir(entry.path);
                    }}
                    className={`flex items-center justify-between gap-2 px-3 py-2 text-xs transition hover:bg-[#141b29] ${
                      checked ? "bg-sky-500/10" : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          toggleSelect(setLocalSelected, entry.path)
                        }
                        className="h-3.5 w-3.5 rounded accent-sky-500"
                      />
                      {entry.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-amber-400" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-slate-400" />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.isDir) void loadLocalDir(entry.path);
                          else toggleSelect(setLocalSelected, entry.path);
                        }}
                        className="truncate text-left font-medium text-slate-200 hover:text-sky-300"
                      >
                        {entry.name}
                      </button>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-slate-500">
                      <span>{formatSize(entry.size, entry.isDir)}</span>
                      <span className="hidden sm:inline">
                        {entry.permissions}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Remote Pane */}
        <div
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
          className={`flex min-h-0 flex-col bg-[#0b0e14] ${
            !isWeb && mobileTab !== "remote" ? "hidden md:flex" : "flex"
          } ${dragOverPane === "remote" ? "ring-2 ring-inset ring-sky-500/60" : ""}`}
        >
          <div className="flex items-center gap-2 border-b border-slate-800/80 bg-[#111622] px-3 py-2">
            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-300">
              Remote
            </span>
            <button
              type="button"
              disabled={!sftpId}
              onClick={() =>
                sftpId && void loadRemoteDir(sftpId, parentPath(remotePath))
              }
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
              title="Up directory"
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
              className="min-w-0 flex-1 rounded border border-slate-800 bg-[#0b0e14] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus:border-sky-500 disabled:opacity-50"
            />
            <button
              type="button"
              disabled={!sftpId}
              onClick={() => setMkdirModalOpen(true)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
              title="New Remote Folder"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!sftpId}
              onClick={() => sftpId && void loadRemoteDir(sftpId, remotePath)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
              title="Refresh"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingRemote ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {!sftpId ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
              <Server className="h-8 w-8 text-slate-600" />
              <p className="mt-2 text-xs font-medium text-slate-300">
                {selectedHost
                  ? `Ready to connect to ${selectedHost.name} — click Connect SFTP`
                  : "Select a host and click Connect SFTP"}
              </p>
              <p className="mt-1 max-w-md text-[11px] text-slate-500">
                {isWeb
                  ? "Upload files via Upload Files or drag-and-drop from your computer, download files directly, edit remote text files inline, and adjust permissions."
                  : "Drag files between Local and Remote panes, edit remote text files inline, and adjust permissions."}
              </p>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto divide-y divide-slate-800/40">
              {remoteEntries.map((entry) => {
                const checked = remoteSelected.has(entry.path);
                return (
                  <div
                    key={entry.path}
                    draggable={!isWeb && !entry.isDir}
                    onDragStart={(e) => {
                      if (isWeb) return;
                      const list = checked
                        ? Array.from(remoteSelected)
                        : [entry.path];
                      e.dataTransfer.setData(
                        "application/x-portus-remote",
                        JSON.stringify(list)
                      );
                    }}
                    onDoubleClick={() => {
                      if (entry.isDir) {
                        void loadRemoteDir(sftpId, entry.path);
                      } else {
                        setEditorPath(entry.path);
                      }
                    }}
                    className={`group flex items-center justify-between gap-2 px-3 py-2 text-xs transition hover:bg-[#141b29] ${
                      checked ? "bg-sky-500/10" : ""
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
                          className="h-3.5 w-3.5 rounded accent-sky-500"
                        />
                      )}
                      {entry.isDir ? (
                        <Folder className="h-4 w-4 shrink-0 text-sky-400" />
                      ) : (
                        <File className="h-4 w-4 shrink-0 text-slate-400" />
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
                        className="truncate text-left font-medium text-slate-200 hover:text-sky-300"
                      >
                        {entry.name}
                      </button>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-mono text-[11px] tabular-nums text-slate-500">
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
                        title="Change permissions (chmod)"
                        className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <Lock className="h-3 w-3 sm:hidden" />
                        <span className="hidden sm:inline">
                          {entry.permissions}
                        </span>
                      </button>
                      {isWeb && !entry.isDir && (
                        <button
                          type="button"
                          onClick={() => void handleWebDownloadFile(entry)}
                          title="Download file"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!entry.isDir && (
                        <button
                          type="button"
                          onClick={() => setEditorPath(entry.path)}
                          title="Edit remote text file"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setRenameTarget({ entry, newName: entry.name })
                        }
                        title="Rename"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <span className="text-[10px] font-medium">Mv</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRemoteEntry(entry)}
                        title="Delete"
                        className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleCreateMkdir}
            className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-slate-100">
              Create Remote Directory
            </h3>
            <input
              type="text"
              autoFocus
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
              placeholder="new-folder"
              className="mt-3 w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMkdirModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleConfirmRename}
            className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-slate-100">
              Rename {renameTarget.entry.name}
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
              className="mt-3 w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white"
              >
                Rename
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
            { label: "Owner", shift: 6 },
            { label: "Group", shift: 3 },
            { label: "Others", shift: 0 },
          ];
          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
              <form
                onSubmit={handleSaveChmod}
                className="w-full max-w-sm rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Permissions (chmod)
                  </h3>
                  <button
                    type="button"
                    onClick={() => setChmodTarget(null)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-slate-400">
                  {chmodTarget.entry.path}
                </div>

                <div className="mt-4 space-y-2 rounded-lg border border-slate-800 bg-[#0b0e14] p-3 text-xs">
                  <div className="grid grid-cols-4 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <span>Scope</span>
                    <span className="text-center">Read</span>
                    <span className="text-center">Write</span>
                    <span className="text-center">Exec</span>
                  </div>
                  {scopes.map((sc) => (
                    <div
                      key={sc.label}
                      className="grid grid-cols-4 items-center"
                    >
                      <span className="text-slate-300">{sc.label}</span>
                      {[4, 2, 1].map((permBit) => {
                        const bit = permBit << sc.shift;
                        const checked = (numericMode & bit) !== 0;
                        return (
                          <div key={permBit} className="flex justify-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBit(bit)}
                              className="h-3.5 w-3.5 accent-sky-500"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>

                <div className="mt-3">
                  <label className="mb-1 block text-xs text-slate-300">
                    Octal Mode (e.g. 755, 644, 600)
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
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-500"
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
                      className="rounded border border-slate-700 bg-[#0b0e14] px-2 py-1 font-mono text-xs text-slate-300 hover:border-sky-500"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="mt-5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setChmodTarget(null)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white"
                  >
                    Apply chmod
                  </button>
                </div>
              </form>
            </div>
          );
        })()}
    </div>
  );
};
