import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Edit3,
  FileCode,
  Folder,
  FolderPlus,
  FolderSync,
  Plus,
  RefreshCw,
  Search,
  Server,
  Star,
  Tag,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  collectDescendantGroupIds,
  readHostGroupsCollapsed,
  writeHostGroupsCollapsed,
} from "../lib/hostGroupsUi";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import {
  getSyncButtonClasses,
  getSyncButtonState,
  isSyncConnectionError,
} from "../lib/syncUi";
import { usePortusStore } from "../store/usePortusStore";
import type { ConnectionHistory, Host, HostGroup } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { HostIconBadge } from "./HostIconBadge";
import { HostModal } from "./HostModal";
import { PortusLogo } from "./PortusLogo";
import { SshConfigModal } from "./SshConfigModal";

function getBrowserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

type HostSortMode = "pinned" | "recent" | "name";

export const HostsView: React.FC = () => {
  const { t } = useI18n();
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const history = usePortusStore((s) => s.history);
  const sessions = usePortusStore((s) => s.sessions);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const platform = usePortusStore((s) => s.platform);
  const saveHost = usePortusStore((s) => s.saveHost);
  const deleteHost = usePortusStore((s) => s.deleteHost);
  const saveGroup = usePortusStore((s) => s.saveGroup);
  const deleteGroup = usePortusStore((s) => s.deleteGroup);
  const deleteHistoryEntry = usePortusStore((s) => s.deleteHistoryEntry);
  const clearHistory = usePortusStore((s) => s.clearHistory);
  const connectHostTerminal = usePortusStore((s) => s.connectHostTerminal);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const setCommandPaletteOpen = usePortusStore((s) => s.setCommandPaletteOpen);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const openMobileSettings = usePortusStore((s) => s.openMobileSettings);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>("ALL");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<HostSortMode>("pinned");
  const [showAllHistoryMobile, setShowAllHistoryMobile] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: "host"; host: Host }
    | { kind: "group"; group: HostGroup }
    | { kind: "historyEntry"; entry: ConnectionHistory }
    | { kind: "clearHistory" }
    | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [manageGroupsOpen, setManageGroupsOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {}
  );

  const [isDesktopLayout, setIsDesktopLayout] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const [desktopFiltersCollapsed, setDesktopFiltersCollapsed] = useState<boolean>(
    () => readHostGroupsCollapsed(getBrowserStorage(), true)
  );
  const [mobileFiltersCollapsed, setMobileFiltersCollapsed] = useState<boolean>(
    () => readHostGroupsCollapsed(getBrowserStorage(), false)
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const handleChange = (e: MediaQueryListEvent) => {
      setIsDesktopLayout(e.matches);
    };
    setIsDesktopLayout(mq.matches);
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  const filtersCollapsed = isDesktopLayout
    ? desktopFiltersCollapsed
    : mobileFiltersCollapsed;

  const toggleFiltersCollapsed = () => {
    const next = !filtersCollapsed;
    if (isDesktopLayout) {
      setDesktopFiltersCollapsed(next);
      writeHostGroupsCollapsed(getBrowserStorage(), true, next);
    } else {
      setMobileFiltersCollapsed(next);
      writeHostGroupsCollapsed(getBrowserStorage(), false, next);
    }
  };

  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [editingHost, setEditingHost] = useState<Host | null>(null);
  const [sshConfigOpen, setSshConfigOpen] = useState(false);

  const [groupPrompt, setGroupPrompt] = useState<{
    open: boolean;
    parentId: string | null;
    editing: HostGroup | null;
    name: string;
    color: string;
  }>({
    open: false,
    parentId: null,
    editing: null,
    name: "",
    color: "#2563eb",
  });

  useEffect(() => {
    if (!manageGroupsOpen) return;
    const id = pushBackOverlay(() => setManageGroupsOpen(false));
    return () => popBackOverlay(id);
  }, [manageGroupsOpen]);

  useEffect(() => {
    if (!groupPrompt.open) return;
    const id = pushBackOverlay(() =>
      setGroupPrompt((p) => ({ ...p, open: false }))
    );
    return () => popBackOverlay(id);
  }, [groupPrompt.open]);

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    hosts.forEach((h) => h.tags.forEach((tag) => tagSet.add(tag)));
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [hosts]);

  const groupMap = useMemo(
    () => new Map(groups.map((g) => [g.id, g])),
    [groups]
  );

  const hostMap = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts]
  );

  const hostStatusMap = useMemo(() => {
    const map = new Map<string, "online" | "connecting">();
    Object.values(sessions).forEach((sess) => {
      if (!sess.hostId) return;
      if (sess.status === "connected") {
        map.set(sess.hostId, "online");
      } else if (
        (sess.status === "connecting" || sess.status === "reconnecting") &&
        map.get(sess.hostId) !== "online"
      ) {
        map.set(sess.hostId, "connecting");
      }
    });
    return map;
  }, [sessions]);

  const lastConnectedMap = useMemo(() => {
    const map = new Map<string, number>();
    history.forEach((entry) => {
      if (!entry.hostId) return;
      const ms = Date.parse(entry.connectedAt);
      if (!Number.isFinite(ms)) return;
      const prev = map.get(entry.hostId) ?? 0;
      if (ms > prev) map.set(entry.hostId, ms);
    });
    return map;
  }, [history]);

  const filteredHosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const allowedGroupIds =
      selectedGroupFilter !== "ALL" && selectedGroupFilter !== "UNGROUPED"
        ? collectDescendantGroupIds(groups, selectedGroupFilter)
        : null;

    const matched = hosts.filter((h) => {
      if (selectedGroupFilter === "UNGROUPED" && h.groupId) return false;
      if (
        allowedGroupIds &&
        (!h.groupId || !allowedGroupIds.has(h.groupId))
      ) {
        return false;
      }
      if (selectedTag && !h.tags.includes(selectedTag)) return false;
      if (q) {
        const hay = `${h.name} ${h.hostname} ${h.username} ${h.tags.join(
          " "
        )} ${h.notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...matched].sort((a, b) => {
      if (sortMode === "pinned") {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return a.name.localeCompare(b.name);
      }
      if (sortMode === "recent") {
        const ta = lastConnectedMap.get(a.id) ?? 0;
        const tb = lastConnectedMap.get(b.id) ?? 0;
        if (ta !== tb) return tb - ta;
        return a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [
    hosts,
    groups,
    selectedGroupFilter,
    selectedTag,
    searchQuery,
    sortMode,
    lastConnectedMap,
  ]);

  const sortedGroups = useMemo(
    () => [...groups].sort((a, b) => a.name.localeCompare(b.name)),
    [groups]
  );

  const ungroupedCount = useMemo(
    () => hosts.filter((h) => !h.groupId).length,
    [hosts]
  );

  const hasActiveFilter = selectedGroupFilter !== "ALL" || selectedTag !== null;

  const openNewHost = () => {
    setEditingHost(null);
    setHostModalOpen(true);
  };

  const openNewGroupPrompt = (parentId: string | null = null) =>
    setGroupPrompt({
      open: true,
      parentId,
      editing: null,
      name: "",
      color: "#2563eb",
    });

  const handleTogglePin = async (host: Host) => {
    await saveHost({
      ...host,
      pinned: !host.pinned,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleDeleteHost = async (host: Host) => {
    await deleteHost(host.id);
    pushToast({
      kind: "info",
      title: t("hosts.deletedHostToast", { name: host.name }),
    });
  };

  const handleDeleteHistory = async (id: string) => {
    try {
      await deleteHistoryEntry(id);
      pushToast({
        kind: "info",
        title: t("hosts.historyDeletedToast"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("common.error"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmDialogAction = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      if (pendingConfirm.kind === "host") {
        await handleDeleteHost(pendingConfirm.host);
      } else if (pendingConfirm.kind === "group") {
        if (selectedGroupFilter === pendingConfirm.group.id) {
          setSelectedGroupFilter("ALL");
        }
        await deleteGroup(pendingConfirm.group.id);
      } else if (pendingConfirm.kind === "historyEntry") {
        await handleDeleteHistory(pendingConfirm.entry.id);
      } else {
        await handleClearAllHistory();
      }
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleClearAllHistory = async () => {
    try {
      await clearHistory();
      pushToast({
        kind: "info",
        title: t("hosts.historyClearedToast"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("common.error"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveGroupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupPrompt.name.trim()) return;
    const now = new Date().toISOString();
    await saveGroup({
      id: groupPrompt.editing?.id ?? "",
      name: groupPrompt.name.trim(),
      parentId: groupPrompt.editing
        ? groupPrompt.editing.parentId ?? null
        : groupPrompt.parentId,
      icon: groupPrompt.editing?.icon ?? "folder",
      color: groupPrompt.color,
      createdAt: groupPrompt.editing?.createdAt ?? now,
      updatedAt: now,
    });
    setGroupPrompt({
      open: false,
      parentId: null,
      editing: null,
      name: "",
      color: "#2563eb",
    });
  };

  const handleReconnectHistory = (entry: ConnectionHistory) => {
    const host = entry.hostId
      ? hosts.find((h) => h.id === entry.hostId)
      : hosts.find(
          (h) =>
            h.hostname === entry.hostname &&
            h.username === entry.username &&
            h.port === entry.port
        );
    if (!host) {
      pushToast({
        kind: "warning",
        title: t("hosts.recordNotFound"),
        message: t("hosts.recordNotFoundMsg"),
      });
      return;
    }
    void connectHostTerminal(host);
  };

  const renderGroupTreeModal = (parentId: string | null = null, depth = 0) => {
    const children = groups
      .filter((g) => (g.parentId ?? null) === parentId)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (children.length === 0) return null;

    return children.map((group) => {
      const subChildren = groups.filter((g) => g.parentId === group.id);
      const hasChildren = subChildren.length > 0;
      const isExpanded = expandedGroups[group.id] ?? true;
      const descendantIds = collectDescendantGroupIds(groups, group.id);
      const hostCount = hosts.filter(
        (h) => h.groupId && descendantIds.has(h.groupId)
      ).length;

      return (
        <div key={group.id}>
          <div
            className="flex items-center justify-between rounded-xl px-2.5 py-2 transition hover:bg-surface-hover"
            style={{ paddingLeft: `${10 + depth * 18}px` }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedGroups((prev) => ({
                      ...prev,
                      [group.id]: !(prev[group.id] ?? true),
                    }))
                  }
                  className="rounded p-0.5 text-ink-muted hover:bg-surface-muted"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="w-4" />
              )}
              <Folder
                className="h-4 w-4 shrink-0"
                style={{ color: group.color || "#2563eb" }}
              />
              <span className="truncate text-sm font-medium text-ink">
                {group.name}
              </span>
              <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-ink-muted">
                {hostCount}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={t("hosts.addChildGroup")}
                onClick={() => openNewGroupPrompt(group.id)}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title={t("hosts.editGroup")}
                onClick={() =>
                  setGroupPrompt({
                    open: true,
                    parentId: group.parentId ?? null,
                    editing: group,
                    name: group.name,
                    color: group.color || "#2563eb",
                  })
                }
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title={t("hosts.deleteGroup")}
                onClick={() => setPendingConfirm({ kind: "group", group })}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-rose-500/15 hover:text-rose-500"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          {hasChildren &&
            isExpanded &&
            renderGroupTreeModal(group.id, depth + 1)}
        </div>
      );
    });
  };

  const renderStatusPill = (hostId: string) => {
    const st = hostStatusMap.get(hostId);
    if (!st) return null;
    if (st === "online") {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          {t("hosts.statusOnline")}
        </span>
      );
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
        {t("hosts.statusConnecting")}
      </span>
    );
  };

  const renderDesktopHostCard = (host: Host) => {
    const group = host.groupId ? groupMap.get(host.groupId) : null;
    const jumpHost = host.jumpHostId
      ? hosts.find((h) => h.id === host.jumpHostId)
      : null;

    return (
      <div
        key={host.id}
        className="liquid-glass-card group flex flex-col justify-between rounded-3xl p-4 transition hover:border-line-strong"
      >
        <div>
          <div className="flex items-start gap-3">
            <HostIconBadge
              icon={host.icon}
              groupColor={group?.color}
              seed={host.id || host.name}
              size="md"
            />

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[15px] font-bold text-ink">
                    {host.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleTogglePin(host)}
                    title={
                      host.pinned ? t("hosts.unpinHost") : t("hosts.pinHost")
                    }
                    className="shrink-0 rounded p-0.5 transition hover:bg-surface-hover"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        host.pinned
                          ? "fill-amber-400 text-amber-400"
                          : "text-ink-muted hover:text-amber-400"
                      }`}
                    />
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingHost(host);
                      setHostModalOpen(true);
                    }}
                    title={t("hosts.editHost")}
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingConfirm({ kind: "host", host })}
                    title={t("hosts.deleteHost")}
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-rose-500/12 hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                    host.protocol === "mosh"
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                      : "bg-brand-soft text-brand-text"
                  }`}
                >
                  {host.protocol}
                </span>
                {renderStatusPill(host.id)}
              </div>
            </div>
          </div>

          <div className="mt-3 truncate rounded-xl bg-surface-muted px-3 py-1.5 font-mono text-xs tabular-nums text-ink-secondary">
            {host.username}@{host.hostname}:{host.port}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {group && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: group.color || "#2563eb" }}
                />
                {group.name}
              </span>
            )}
            {jumpHost && (
              <span className="rounded-full border border-line bg-surface-muted px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                {t("hosts.viaJump", { name: jumpHost.name })}
              </span>
            )}
            {host.proxyType !== "none" && (
              <span className="rounded-full border border-line bg-surface-muted px-2 py-0.5 font-mono text-[10px] uppercase text-ink-muted">
                {host.proxyType}
              </span>
            )}
            {host.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() =>
                  setSelectedTag((cur) => (cur === tag ? null : tag))
                }
                className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition hover:bg-brand-soft hover:text-brand-text"
              >
                #{tag}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 border-t border-line pt-3">
          <button
            type="button"
            onClick={() => void connectHostTerminal(host)}
            className="flex items-center justify-center gap-1.5 rounded-full bg-brand px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>{t("hosts.connect")}</span>
          </button>
          <button
            type="button"
            onClick={() => openHostInSftp(host.id)}
            className="flex items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover"
          >
            <FolderSync className="h-3.5 w-3.5 text-ink-secondary" />
            <span>{t("hosts.openSftp")}</span>
          </button>
        </div>
      </div>
    );
  };

  const renderMobileHostRow = (host: Host) => {
    const group = host.groupId ? groupMap.get(host.groupId) : null;
    return (
      <div
        key={host.id}
        className="liquid-glass-card rounded-3xl p-3.5"
      >
        <div className="flex items-center gap-3">
          <HostIconBadge
            icon={host.icon}
            groupColor={group?.color}
            seed={host.id || host.name}
            size="md"
          />

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[15px] font-bold text-ink">
                {host.name}
              </span>
              {host.pinned && (
                <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
              )}
              {renderStatusPill(host.id)}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-ink-secondary">
              {host.username}@{host.hostname}:{host.port}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => openHostInSftp(host.id)}
              title={t("hosts.openSftp")}
              aria-label={t("hosts.openSftp")}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface-muted text-ink-secondary transition active:scale-95"
            >
              <FolderSync className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingHost(host);
                setHostModalOpen(true);
              }}
              title={t("hosts.editHost")}
              aria-label={t("hosts.editHost")}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface-muted text-ink-secondary transition active:scale-95"
            >
              <Edit3 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void connectHostTerminal(host)}
              title={t("hosts.connect")}
              aria-label={t("hosts.connect")}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-white shadow-sm transition active:scale-95"
            >
              <Terminal className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {(group || host.tags.length > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-[52px]">
            {group && (
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: group.color || "#2563eb" }}
                />
                {group.name}
              </span>
            )}
            {host.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-surface-muted px-2 py-0.5 text-[10px] font-medium text-ink-muted"
              >
                #{tag}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  const mobileHistoryItems = showAllHistoryMobile
    ? history.slice(0, 15)
    : history.slice(0, 5);

  const filterCard = (
    <div className="liquid-glass-card rounded-3xl p-3.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={toggleFiltersCollapsed}
          aria-expanded={!filtersCollapsed}
          className="flex min-w-0 items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted hover:text-ink"
        >
          {filtersCollapsed ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="truncate">{t("hosts.groupsFilterLabel")}</span>
          {hasActiveFilter && filtersCollapsed && (
            <span className="h-1.5 w-1.5 rounded-full bg-brand" />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {hasActiveFilter && (
            <button
              type="button"
              onClick={() => {
                setSelectedGroupFilter("ALL");
                setSelectedTag(null);
              }}
              className="rounded-full px-2 py-0.5 text-[11px] font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              {t("hosts.clearFilter")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setManageGroupsOpen(true)}
            className="rounded-full border border-line bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
          >
            {t("hosts.manageGroups")}
          </button>
        </div>
      </div>

      {!filtersCollapsed && (
        <div className="mt-3 space-y-2.5">
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap">
            <button
              type="button"
              onClick={() => setSelectedGroupFilter("ALL")}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                selectedGroupFilter === "ALL"
                  ? "bg-brand text-white shadow-sm"
                  : "bg-surface-muted text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              {t("hosts.allCount", { count: hosts.length })}
            </button>

            {sortedGroups.map((g) => {
              const descendantIds = collectDescendantGroupIds(groups, g.id);
              const count = hosts.filter(
                (h) => h.groupId && descendantIds.has(h.groupId)
              ).length;
              const active = selectedGroupFilter === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGroupFilter(g.id)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-brand text-white shadow-sm"
                      : "bg-surface-muted text-ink-secondary hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{
                      backgroundColor: active ? "#ffffff" : g.color || "#2563eb",
                    }}
                  />
                  <span>{g.name}</span>
                  <span className={active ? "opacity-80" : "text-ink-muted"}>
                    ({count})
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setSelectedGroupFilter("UNGROUPED")}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                selectedGroupFilter === "UNGROUPED"
                  ? "bg-brand text-white shadow-sm"
                  : "bg-surface-muted text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              {t("hosts.ungrouped")} ({ungroupedCount})
            </button>
          </div>

          {allTags.length > 0 && (
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-t border-line pt-2.5 md:flex-wrap">
              <span className="inline-flex shrink-0 items-center gap-1 pr-1 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <Tag className="h-3 w-3" />
                {t("hosts.tags")}
              </span>
              {allTags.map((tag) => {
                const active = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      setSelectedTag((cur) => (cur === tag ? null : tag))
                    }
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? "bg-brand-soft text-brand-text ring-1 ring-brand/40"
                        : "bg-surface-muted text-ink-secondary hover:bg-surface-hover hover:text-ink"
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const clearHistoryControl =
    history.length > 0 ? (
      <button
        type="button"
        onClick={() => setPendingConfirm({ kind: "clearHistory" })}
        className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-ink-secondary transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-500"
      >
        <Trash2 className="h-3 w-3" />
        <span>{t("hosts.clearHistory")}</span>
      </button>
    ) : null;

  return (
    <div className="h-full w-full overflow-y-auto">
      {/* ================= DESKTOP / WEB LAYOUT ================= */}
      <div className="hidden min-h-full flex-col md:flex">
        {/* Header Bar */}
        <header className="liquid-glass sticky top-0 z-10 flex items-center justify-between gap-4 rounded-none border-x-0 border-t-0 px-6 py-4 shadow-none">
          <h1 className="shrink-0 text-xl font-bold tracking-tight text-ink">
            {t("hosts.pageTitle")}
          </h1>

          <div className="mx-auto flex w-full max-w-md items-center gap-2.5 rounded-full border border-line bg-surface px-3.5 py-2 shadow-sm transition focus-within:border-brand">
            <Search
              className="h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("hosts.filterPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder-ink-muted outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={t("hosts.clearFilter")}
                className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSshConfigOpen(true)}
              className="liquid-glass-pill flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-ink transition hover:opacity-90"
            >
              <FileCode className="h-3.5 w-3.5 text-ink-secondary" />
              <span>{t("hosts.sshConfig")}</span>
            </button>
            <button
              type="button"
              onClick={openNewHost}
              className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("hosts.newHost")}</span>
            </button>
          </div>
        </header>

        <div className="mx-auto w-full max-w-7xl space-y-6 p-6">
          {/* Horizontal Filter Card */}
          {filterCard}

          {/* Hosts Section Header + Sort Switcher */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-ink">
                {t("hosts.hostsCountHeading", { count: filteredHosts.length })}
              </h2>
              <div className="liquid-glass-pill flex items-center rounded-full p-0.5">
                {(
                  [
                    { id: "pinned", label: t("hosts.sortPinned") },
                    { id: "recent", label: t("hosts.sortRecent") },
                    { id: "name", label: t("hosts.sortName") },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSortMode(opt.id)}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                      sortMode === opt.id
                        ? "bg-brand-soft text-brand-text"
                        : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredHosts.length === 0 ? (
              <div className="liquid-glass-card rounded-3xl border-dashed py-14 text-center">
                <Server className="mx-auto h-9 w-9 text-ink-muted" />
                <p className="mt-3 text-sm font-semibold text-ink">
                  {t("hosts.noMatch")}
                </p>
                <p className="mt-1 text-xs text-ink-secondary">
                  {t("hosts.noMatchHint")}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredHosts.map(renderDesktopHostCard)}
              </div>
            )}
          </section>

          {/* Recent Connection History Table */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-ink">
                <Clock className="h-4 w-4 text-ink-muted" />
                <span>{t("hosts.recentHistory")}</span>
                <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-ink-muted">
                  {history.length}
                </span>
              </div>
              {clearHistoryControl}
            </div>

            {history.length === 0 ? (
              <div className="liquid-glass-card rounded-3xl px-4 py-8 text-center text-xs text-ink-muted">
                {t("hosts.noSessionsRecorded")}
              </div>
            ) : (
              <div className="liquid-glass-card overflow-x-auto rounded-3xl">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-line bg-surface-muted/50 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    <tr>
                      <th className="px-4 py-3">{t("hosts.colHost")}</th>
                      <th className="px-4 py-3">{t("hosts.colEndpoint")}</th>
                      <th className="px-4 py-3">{t("hosts.colProtocol")}</th>
                      <th className="px-4 py-3">{t("hosts.colConnected")}</th>
                      <th className="px-4 py-3">{t("hosts.colDuration")}</th>
                      <th className="px-4 py-3 text-right">
                        {t("hosts.colAction")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {history.slice(0, 15).map((entry) => {
                      const entryHost = entry.hostId
                        ? hostMap.get(entry.hostId)
                        : undefined;
                      const entryGroup = entryHost?.groupId
                        ? groupMap.get(entryHost.groupId)
                        : undefined;
                      return (
                        <tr
                          key={entry.id}
                          className="transition hover:bg-surface-hover"
                        >
                          <td className="px-4 py-3 font-semibold text-ink">
                            <div className="flex items-center gap-2.5">
                              <HostIconBadge
                                icon={entryHost?.icon}
                                groupColor={entryGroup?.color}
                                seed={entry.hostId || entry.hostName}
                                size="xs"
                              />
                              <span className="truncate">{entry.hostName}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-ink-secondary">
                            {entry.username}@{entry.hostname}:{entry.port}
                          </td>
                          <td className="px-4 py-3">
                            <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-ink-secondary">
                              {entry.protocol}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-ink-secondary">
                            {new Date(entry.connectedAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums text-ink-secondary">
                            {entry.durationSecs != null
                              ? `${entry.durationSecs}s`
                              : entry.status}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReconnectHistory(entry)}
                                className="rounded-full bg-brand px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-brand-hover"
                              >
                                {t("hosts.reconnect")}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingConfirm({
                                    kind: "historyEntry",
                                    entry,
                                  })
                                }
                                title={t("hosts.deleteHistoryEntry")}
                                aria-label={t("hosts.deleteHistoryEntry")}
                                className="rounded-full p-1.5 text-ink-muted transition hover:bg-rose-500/12 hover:text-rose-500"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* ================= MOBILE LAYOUT ================= */}
      <div className="mobile-top-safe mobile-bottom-safe flex flex-col space-y-4 px-4 md:hidden">
        {/* Top Brand + Circular Action Cluster */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <PortusLogo className="h-9 w-9 shrink-0 shadow-sm" />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-bold leading-tight text-ink">
                Portus
              </div>
              <div className="truncate text-[11px] text-ink-muted">
                v{platform?.appVersion ?? "0.3.5"}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              aria-label={t("common.search")}
              className="liquid-glass-pill flex h-9 w-9 items-center justify-center rounded-full text-ink-secondary transition active:scale-95"
            >
              <Search className="h-4 w-4" />
            </button>
            {(() => {
              const syncBtnState = getSyncButtonState(syncStatus);
              const isError = isSyncConnectionError(syncBtnState);
              return (
                <button
                  type="button"
                  onClick={() => {
                    if (syncStatus.loggedIn || syncStatus.configured) {
                      void triggerSyncNow();
                    } else {
                      openMobileSettings("sync");
                    }
                  }}
                  aria-label={t("nav.syncTooltip")}
                  className={`flex h-9 w-9 items-center justify-center rounded-full transition active:scale-95 ${getSyncButtonClasses(
                    syncBtnState,
                    "icon"
                  )}`}
                >
                  <RefreshCw
                    className={`h-4 w-4 ${
                      syncStatus.syncing
                        ? isError
                          ? "animate-spin"
                          : "animate-spin text-brand"
                        : ""
                    }`}
                  />
                </button>
              );
            })()}
            <button
              type="button"
              onClick={openNewHost}
              aria-label={t("hosts.newHost")}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-white shadow-card transition active:scale-95"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Large Title + Search */}
        <div className="space-y-3">
          <div className="flex items-end justify-between gap-2">
            <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink">
              {t("hosts.pageTitle")}
            </h1>
            <button
              type="button"
              onClick={() => setSshConfigOpen(true)}
              className="liquid-glass-pill flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold text-ink-secondary"
            >
              <FileCode className="h-3 w-3" />
              <span>SSH</span>
            </button>
          </div>

          <div className="liquid-glass-card flex items-center gap-2.5 rounded-full px-3.5 py-2.5 focus-within:border-brand">
            <Search
              className="h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("hosts.filterPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder-ink-muted outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={t("hosts.clearFilter")}
                className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Horizontal Filter Card */}
        {filterCard}

        {/* Mobile Host Rows */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              {t("hosts.hostsCountHeading", { count: filteredHosts.length })}
            </h2>
          </div>

          {filteredHosts.length === 0 ? (
            <div className="liquid-glass-card rounded-3xl border-dashed py-10 text-center">
              <Server className="mx-auto h-8 w-8 text-ink-muted" />
              <p className="mt-2 text-sm font-semibold text-ink">
                {t("hosts.noMatch")}
              </p>
              <p className="mt-1 text-xs text-ink-secondary">
                {t("hosts.noMatchHint")}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredHosts.map(renderMobileHostRow)}
            </div>
          )}
        </section>

        {/* Mobile Inset Recent History Card */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
              <Clock className="h-3.5 w-3.5" />
              <span>{t("hosts.recentHistory")}</span>
            </h2>
            <div className="flex items-center gap-2">
              {clearHistoryControl}
              {history.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllHistoryMobile((v) => !v)}
                  className="text-[11px] font-semibold text-brand-text"
                >
                  {showAllHistoryMobile
                    ? t("hosts.showLess")
                    : t("hosts.viewAll")}
                </button>
              )}
            </div>
          </div>

          <div className="liquid-glass-card overflow-hidden rounded-3xl">
            {history.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-ink-muted">
                {t("hosts.noSessionsRecorded")}
              </div>
            ) : (
              mobileHistoryItems.map((entry, idx) => {
                const entryHost = entry.hostId
                  ? hostMap.get(entry.hostId)
                  : undefined;
                const entryGroup = entryHost?.groupId
                  ? groupMap.get(entryHost.groupId)
                  : undefined;
                return (
                  <div
                    key={entry.id}
                    className={`flex items-center gap-3 px-3.5 py-3 ${
                      idx > 0 ? "border-t border-line" : ""
                    }`}
                  >
                    <HostIconBadge
                      icon={entryHost?.icon}
                      groupColor={entryGroup?.color}
                      seed={entry.hostId || entry.hostName}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-ink">
                        {entry.hostName}
                      </div>
                      <div className="truncate font-mono text-[11px] text-ink-secondary">
                        {entry.username}@{entry.hostname}:{entry.port}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleReconnectHistory(entry)}
                        className="rounded-full bg-brand px-3 py-1 text-[11px] font-semibold text-white"
                      >
                        {t("hosts.reconnect")}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPendingConfirm({ kind: "historyEntry", entry })
                        }
                        aria-label={t("hosts.deleteHistoryEntry")}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-rose-500/12 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Manage Host Groups Modal */}
      {manageGroupsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65"
          onClick={() => setManageGroupsOpen(false)}
        >
          <div
            className="liquid-glass-modal w-full max-w-md overflow-hidden rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
              <h3 className="text-sm font-bold text-ink">
                {t("hosts.manageGroups")}
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openNewGroupPrompt(null)}
                  className="inline-flex items-center gap-1 rounded-full bg-brand px-3 py-1 text-[11px] font-semibold text-white hover:bg-brand-hover"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>{t("hosts.newShort")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManageGroupsOpen(false)}
                  className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="max-h-80 space-y-1 overflow-y-auto p-3">
              {groups.length === 0 ? (
                <div className="py-8 text-center text-xs text-ink-muted">
                  {t("hosts.noGroupsYet")}
                </div>
              ) : (
                renderGroupTreeModal(null, 0)
              )}
            </div>
          </div>
        </div>
      )}

      {/* Group Create/Edit Modal */}
      {groupPrompt.open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleSaveGroupSubmit}
            className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
          >
            <h3 className="text-sm font-bold text-ink">
              {groupPrompt.editing
                ? t("hosts.editGroup")
                : t("hosts.createGroupTitle")}
            </h3>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("hosts.groupNameLabel")}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={groupPrompt.name}
                  onChange={(e) =>
                    setGroupPrompt((p) => ({ ...p, name: e.target.value }))
                  }
                  placeholder="Production / US-East"
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink placeholder-ink-muted outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-ink-secondary">
                  {t("hosts.colorAccent")}
                </label>
                <div className="flex items-center gap-2">
                  {[
                    "#2563eb",
                    "#10b981",
                    "#f59e0b",
                    "#f43f5e",
                    "#6366f1",
                    "#64748b",
                  ].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setGroupPrompt((p) => ({ ...p, color: c }))
                      }
                      className={`h-6 w-6 rounded-full transition ${
                        groupPrompt.color === c
                          ? "ring-2 ring-brand ring-offset-2 ring-offset-surface"
                          : ""
                      }`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  setGroupPrompt((p) => ({ ...p, open: false }))
                }
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                {t("hosts.saveGroup")}
              </button>
            </div>
          </form>
        </div>
      )}

      {hostModalOpen && (
        <HostModal
          key={editingHost?.id ?? "new"}
          open={hostModalOpen}
          editingHost={editingHost}
          defaultGroupId={
            selectedGroupFilter !== "ALL" && selectedGroupFilter !== "UNGROUPED"
              ? selectedGroupFilter
              : null
          }
          onClose={() => setHostModalOpen(false)}
        />
      )}

      {sshConfigOpen && (
        <SshConfigModal
          open={sshConfigOpen}
          onClose={() => setSshConfigOpen(false)}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingConfirm)}
        title={
          pendingConfirm?.kind === "host"
            ? t("confirm.deleteHostTitle")
            : pendingConfirm?.kind === "group"
              ? t("confirm.deleteGroupTitle")
              : pendingConfirm?.kind === "historyEntry"
                ? t("confirm.deleteHistoryTitle")
                : t("confirm.clearHistoryTitle")
        }
        message={
          pendingConfirm?.kind === "host"
            ? t("confirm.deleteHostMessage", { name: pendingConfirm.host.name })
            : pendingConfirm?.kind === "group"
              ? t("confirm.deleteGroupMessage", {
                  name: pendingConfirm.group.name,
                })
              : pendingConfirm?.kind === "historyEntry"
                ? t("confirm.deleteHistoryMessage", {
                    name: pendingConfirm.entry.hostName,
                  })
                : t("confirm.clearHistoryMessage")
        }
        confirmLabel={
          pendingConfirm?.kind === "clearHistory"
            ? t("hosts.clearHistory")
            : t("common.delete")
        }
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={confirmBusy}
        onConfirm={handleConfirmDialogAction}
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null);
        }}
      />
    </div>
  );
};
