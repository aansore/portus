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
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  Plus,
  Search,
  Server,
  Tag,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  collectDescendantGroupIds,
  getActiveGroupSummary,
  readHostGroupsCollapsed,
  writeHostGroupsCollapsed,
} from "../lib/hostGroupsUi";
import { usePortusStore } from "../store/usePortusStore";
import type { ConnectionHistory, Host, HostGroup } from "../types";
import { HostModal } from "./HostModal";
import { SshConfigModal } from "./SshConfigModal";

function getBrowserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const HostsView: React.FC = () => {
  const { t } = useI18n();
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const history = usePortusStore((s) => s.history);
  const saveHost = usePortusStore((s) => s.saveHost);
  const deleteHost = usePortusStore((s) => s.deleteHost);
  const saveGroup = usePortusStore((s) => s.saveGroup);
  const deleteGroup = usePortusStore((s) => s.deleteGroup);
  const connectHostTerminal = usePortusStore((s) => s.connectHostTerminal);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>("ALL");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {}
  );
  const [isDesktopLayout, setIsDesktopLayout] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true
  );
  const [desktopCollapsed, setDesktopCollapsed] = useState<boolean>(() =>
    readHostGroupsCollapsed(getBrowserStorage(), true)
  );
  const [mobileCollapsed, setMobileCollapsed] = useState<boolean>(() =>
    readHostGroupsCollapsed(getBrowserStorage(), false)
  );

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const handleChange = (e: MediaQueryListEvent) => {
      setIsDesktopLayout(e.matches);
    };
    setIsDesktopLayout(mq.matches);
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  const groupsCollapsed = isDesktopLayout ? desktopCollapsed : mobileCollapsed;

  const setGroupsCollapsed = (next: boolean) => {
    if (isDesktopLayout) {
      setDesktopCollapsed(next);
      writeHostGroupsCollapsed(getBrowserStorage(), true, next);
    } else {
      setMobileCollapsed(next);
      writeHostGroupsCollapsed(getBrowserStorage(), false, next);
    }
  };

  const toggleGroupsCollapsed = () => {
    setGroupsCollapsed(!groupsCollapsed);
  };

  const selectGroupFilter = (filter: string) => {
    setSelectedGroupFilter(filter);
    if (!isDesktopLayout) {
      setMobileCollapsed(true);
      writeHostGroupsCollapsed(getBrowserStorage(), false, true);
    }
  };

  const clearGroupAndTagFilter = () => {
    setSelectedGroupFilter("ALL");
    setSelectedTag(null);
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
    color: "#38bdf8",
  });

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    hosts.forEach((h) => h.tags.forEach((t) => tagSet.add(t)));
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [hosts]);

  const groupMap = useMemo(
    () => new Map(groups.map((g) => [g.id, g])),
    [groups]
  );

  const filteredHosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const allowedGroupIds =
      selectedGroupFilter !== "ALL" && selectedGroupFilter !== "UNGROUPED"
        ? collectDescendantGroupIds(groups, selectedGroupFilter)
        : null;

    return hosts.filter((h) => {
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
  }, [hosts, groups, selectedGroupFilter, selectedTag, searchQuery]);

  const pinnedHosts = useMemo(
    () => filteredHosts.filter((h) => h.pinned),
    [filteredHosts]
  );
  const regularHosts = useMemo(
    () => filteredHosts.filter((h) => !h.pinned),
    [filteredHosts]
  );

  const toggleGroupExpand = (groupId: string) => {
    setExpandedGroups((prev) => ({
      ...prev,
      [groupId]: !(prev[groupId] ?? true),
    }));
  };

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
      color: "#38bdf8",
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

  const renderGroupTree = (parentId: string | null = null, depth = 0) => {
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
      const selected = selectedGroupFilter === group.id;

      return (
        <div key={group.id}>
          <div
            className={`group flex items-center justify-between rounded-lg py-1.5 pr-1.5 text-xs transition ${
              selected
                ? "bg-[#1a2234] text-slate-100"
                : "text-slate-400 hover:bg-[#141b29] hover:text-slate-200"
            }`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            <button
              type="button"
              onClick={() => selectGroupFilter(group.id)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {hasChildren ? (
                <span
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleGroupExpand(group.id);
                  }}
                  className="rounded p-0.5 hover:bg-slate-700/60"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                </span>
              ) : (
                <span className="w-4" />
              )}
              <Folder
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: group.color || "#38bdf8" }}
              />
              <span className="truncate font-medium">{group.name}</span>
              <span className="ml-auto font-mono text-[10px] text-slate-500">
                {hostCount}
              </span>
            </button>

            <div className="ml-1 flex items-center gap-0.5 opacity-80 transition lg:opacity-0 lg:group-hover:opacity-100">
              <button
                type="button"
                title={t("hosts.addChildGroup")}
                onClick={(e) => {
                  e.stopPropagation();
                  setGroupPrompt({
                    open: true,
                    parentId: group.id,
                    editing: null,
                    name: "",
                    color: group.color || "#38bdf8",
                  });
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t("hosts.editGroup")}
                onClick={(e) => {
                  e.stopPropagation();
                  setGroupPrompt({
                    open: true,
                    parentId: group.parentId ?? null,
                    editing: group,
                    name: group.name,
                    color: group.color || "#38bdf8",
                  });
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
              >
                <Edit3 className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t("hosts.deleteGroup")}
                onClick={(e) => {
                  e.stopPropagation();
                  if (selectedGroupFilter === group.id) {
                    setSelectedGroupFilter("ALL");
                  }
                  void deleteGroup(group.id);
                }}
                className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {hasChildren && isExpanded && renderGroupTree(group.id, depth + 1)}
        </div>
      );
    });
  };

  const renderHostCard = (host: Host) => {
    const group = host.groupId ? groupMap.get(host.groupId) : null;
    const jumpHost = host.jumpHostId
      ? hosts.find((h) => h.id === host.jumpHostId)
      : null;

    return (
      <div
        key={host.id}
        className="group flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#111622] p-4 transition hover:border-slate-700 hover:bg-[#141b29]"
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-slate-100">
                  {host.name}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                    host.protocol === "mosh"
                      ? "bg-amber-500/15 text-amber-300"
                      : "bg-sky-500/15 text-sky-300"
                  }`}
                >
                  {host.protocol}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-xs tabular-nums text-slate-400">
                {host.username}@{host.hostname}:{host.port}
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleTogglePin(host)}
                title={host.pinned ? t("hosts.unpinHost") : t("hosts.pinHost")}
                className={`rounded-md p-1.5 transition ${
                  host.pinned
                    ? "text-amber-400 hover:bg-amber-500/15"
                    : "text-slate-500 hover:bg-slate-800 hover:text-slate-300"
                }`}
              >
                {host.pinned ? (
                  <Pin className="h-3.5 w-3.5" />
                ) : (
                  <PinOff className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingHost(host);
                  setHostModalOpen(true);
                }}
                title={t("hosts.editHost")}
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteHost(host)}
                title={t("hosts.deleteHost")}
                className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {group && (
              <span
                className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#0b0e14] px-2 py-0.5 text-[11px] text-slate-300"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: group.color || "#38bdf8" }}
                />
                {group.name}
              </span>
            )}
            {jumpHost && (
              <span className="rounded-md border border-slate-800 bg-[#0b0e14] px-2 py-0.5 font-mono text-[10px] text-slate-400">
                {t("hosts.viaJump", { name: jumpHost.name })}
              </span>
            )}
            {host.proxyType !== "none" && (
              <span className="rounded-md border border-slate-800 bg-[#0b0e14] px-2 py-0.5 font-mono text-[10px] uppercase text-slate-400">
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
                className="rounded-md bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
              >
                #{tag}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 flex items-center gap-2 border-t border-slate-800/80 pt-3">
          <button
            type="button"
            onClick={() => void connectHostTerminal(host)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500"
          >
            <Terminal className="h-3.5 w-3.5" />
            {t("hosts.connect")}
          </button>
          <button
            type="button"
            onClick={() => openHostInSftp(host.id)}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
          >
            <FolderSync className="h-3.5 w-3.5" />
            {t("hosts.openSftp")}
          </button>
        </div>
      </div>
    );
  };

  const activeGroupSummary = useMemo(
    () => getActiveGroupSummary(selectedGroupFilter, groups, hosts),
    [selectedGroupFilter, groups, hosts]
  );
  const hasActiveFilter = selectedGroupFilter !== "ALL" || selectedTag !== null;
  const activeGroupLabel =
    activeGroupSummary.kind === "ungrouped"
      ? t("hosts.ungrouped")
      : activeGroupSummary.kind === "group"
        ? activeGroupSummary.name ?? t("hosts.allHosts")
        : t("hosts.allHosts");

  const openNewGroupPrompt = () =>
    setGroupPrompt({
      open: true,
      parentId: null,
      editing: null,
      name: "",
      color: "#38bdf8",
    });

  return (
    <div className="flex h-full flex-col overflow-hidden lg:flex-row">
      {/* Left Nested Groups Sidebar (Desktop slim rail / Mobile compact bar) */}
      <aside
        className={`flex w-full shrink-0 flex-col border-b border-slate-800/80 bg-[#0e131d]/70 transition-all duration-200 lg:border-b-0 lg:border-r ${
          desktopCollapsed ? "lg:w-12" : "lg:w-64"
        }`}
      >
        {isDesktopLayout && desktopCollapsed ? (
          <div className="flex flex-col items-center gap-2 py-2.5">
            <button
              type="button"
              onClick={toggleGroupsCollapsed}
              title={t("hosts.expandGroups")}
              aria-label={t("hosts.expandGroups")}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleGroupsCollapsed}
              title={
                hasActiveFilter
                  ? `${t("hosts.filteredBy")} ${activeGroupLabel}${
                      selectedTag ? ` #${selectedTag}` : ""
                    }`
                  : activeGroupLabel
              }
              aria-label={t("hosts.expandGroups")}
              className="relative flex h-8 w-8 items-center justify-center rounded-lg bg-[#141b29] transition hover:bg-[#1a2234]"
            >
              <Folder
                className="h-4 w-4"
                style={{ color: activeGroupSummary.color }}
              />
              {hasActiveFilter && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-sky-400" />
              )}
            </button>
            <button
              type="button"
              onClick={openNewGroupPrompt}
              title={t("hosts.newGroup")}
              aria-label={t("hosts.newGroup")}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-sky-400 transition hover:bg-sky-500/15"
            >
              <FolderPlus className="h-4 w-4" />
            </button>
          </div>
        ) : !isDesktopLayout && mobileCollapsed ? (
          <div className="flex h-10 items-center justify-between gap-2 px-3">
            <button
              type="button"
              onClick={toggleGroupsCollapsed}
              aria-expanded={false}
              aria-label={t("hosts.expandGroups")}
              className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left"
            >
              <Folder
                className="h-4 w-4 shrink-0"
                style={{ color: activeGroupSummary.color }}
              />
              <span className="truncate text-xs font-medium text-slate-100">
                {activeGroupLabel}
              </span>
              <span className="shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-400">
                {activeGroupSummary.count}
              </span>
              {selectedTag && (
                <span className="shrink-0 truncate rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] text-sky-300">
                  #{selectedTag}
                </span>
              )}
              <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-slate-400" />
            </button>
            <div className="flex shrink-0 items-center gap-1">
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={clearGroupAndTagFilter}
                  title={t("hosts.clearFilter")}
                  aria-label={t("hosts.clearFilter")}
                  className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={openNewGroupPrompt}
                title={t("hosts.newGroup")}
                aria-label={t("hosts.newGroup")}
                className="rounded-md p-1.5 text-sky-400 transition hover:bg-sky-500/15"
              >
                <FolderPlus className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-col p-3 lg:flex-1">
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              <div className="flex min-w-0 items-center gap-1.5">
                {!isDesktopLayout && (
                  <button
                    type="button"
                    onClick={toggleGroupsCollapsed}
                    aria-expanded={true}
                    aria-label={t("hosts.collapseGroups")}
                    title={t("hosts.collapseGroups")}
                    className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                  >
                    <ChevronUp className="h-4 w-4" />
                  </button>
                )}
                <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {t("hosts.hostGroups")}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={openNewGroupPrompt}
                  className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-sky-400 hover:bg-sky-500/15"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  {t("hosts.newShort")}
                </button>
                {isDesktopLayout && (
                  <button
                    type="button"
                    onClick={toggleGroupsCollapsed}
                    title={t("hosts.collapseGroups")}
                    aria-label={t("hosts.collapseGroups")}
                    className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                  >
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-48 space-y-0.5 overflow-y-auto lg:max-h-none lg:flex-1">
              <button
                type="button"
                onClick={() => selectGroupFilter("ALL")}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  selectedGroupFilter === "ALL"
                    ? "bg-[#1a2234] text-slate-100"
                    : "text-slate-400 hover:bg-[#141b29] hover:text-slate-200"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Server className="h-3.5 w-3.5 text-sky-400" />
                  {t("hosts.allHosts")}
                </span>
                <span className="font-mono text-[10px] text-slate-500">
                  {hosts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => selectGroupFilter("UNGROUPED")}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  selectedGroupFilter === "UNGROUPED"
                    ? "bg-[#1a2234] text-slate-100"
                    : "text-slate-400 hover:bg-[#141b29] hover:text-slate-200"
                }`}
              >
                <span>{t("hosts.ungrouped")}</span>
                <span className="font-mono text-[10px] text-slate-500">
                  {hosts.filter((h) => !h.groupId).length}
                </span>
              </button>

              <div className="pt-1">{renderGroupTree(null, 0)}</div>
            </div>

            {allTags.length > 0 && (
              <div className="mt-3 border-t border-slate-800/80 pt-3">
                <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <span className="flex items-center gap-1">
                    <Tag className="h-3 w-3" /> {t("hosts.tags")}
                  </span>
                  {selectedTag && (
                    <button
                      type="button"
                      onClick={() => setSelectedTag(null)}
                      className="text-[10px] font-normal text-sky-400 hover:underline"
                    >
                      {t("hosts.clearTag")}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {allTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() =>
                        setSelectedTag((cur) => (cur === tag ? null : tag))
                      }
                      className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                        selectedTag === tag
                          ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                          : "bg-slate-800/80 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </aside>

      {/* Main Host Inventory & History */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {/* Active filter chips when desktop groups rail is collapsed */}
        {isDesktopLayout && desktopCollapsed && hasActiveFilter && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-[#0e131d]/70 px-3 py-1.5 text-xs">
            <span className="text-[11px] text-slate-400">
              {t("hosts.filteredBy")}
            </span>
            {selectedGroupFilter !== "ALL" && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#141b29] px-2 py-0.5 text-[11px] text-slate-200">
                <Folder
                  className="h-3 w-3"
                  style={{ color: activeGroupSummary.color }}
                />
                {activeGroupLabel}
                <button
                  type="button"
                  onClick={() => setSelectedGroupFilter("ALL")}
                  aria-label={t("hosts.clearFilter")}
                  className="text-slate-400 hover:text-slate-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {selectedTag && (
              <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 text-[11px] text-sky-300">
                #{selectedTag}
                <button
                  type="button"
                  onClick={() => setSelectedTag(null)}
                  aria-label={t("hosts.clearTag")}
                  className="text-sky-300/80 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={clearGroupAndTagFilter}
              className="ml-auto text-[11px] text-sky-400 hover:underline"
            >
              {t("hosts.clearFilter")}
            </button>
          </div>
        )}

        {/* Top Toolbar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("hosts.filterPlaceholder")}
              className="w-full rounded-lg border border-slate-800 bg-[#111622] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSshConfigOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1a2234]"
            >
              <FileCode className="h-3.5 w-3.5 text-slate-400" />
              {t("hosts.sshConfig")}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingHost(null);
                setHostModalOpen(true);
              }}
              className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
            >
              <Plus className="h-3.5 w-3.5" />
              {t("hosts.newHost")}
            </button>
          </div>
        </div>

        {/* Pinned Hosts */}
        {pinnedHosts.length > 0 && (
          <section className="mt-6">
            <div className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-300/90">
              <Pin className="h-3.5 w-3.5" />
              {t("hosts.pinnedSection", { count: pinnedHosts.length })}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {pinnedHosts.map(renderHostCard)}
            </div>
          </section>
        )}

        {/* All Matching Hosts */}
        <section className="mt-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {t("hosts.regularSection", { count: regularHosts.length })}
            </h2>
          </div>

          {filteredHosts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#111622]/50 py-12 text-center">
              <Server className="mx-auto h-8 w-8 text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-300">
                {t("hosts.noMatch")}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {t("hosts.noMatchHint")}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {regularHosts.map(renderHostCard)}
            </div>
          )}
        </section>

        {/* Connection History */}
        <section className="mt-8">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <Clock className="h-3.5 w-3.5" />
            {t("hosts.recentHistory")}
          </div>

          {history.length === 0 ? (
            <div className="rounded-xl border border-slate-800/80 bg-[#111622] px-4 py-6 text-center text-xs text-slate-500">
              {t("hosts.noSessionsRecorded")}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-800/80 bg-[#111622]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">{t("hosts.colHost")}</th>
                    <th className="px-4 py-2.5">{t("hosts.colEndpoint")}</th>
                    <th className="px-4 py-2.5">{t("hosts.colProtocol")}</th>
                    <th className="px-4 py-2.5">{t("hosts.colConnected")}</th>
                    <th className="px-4 py-2.5">{t("hosts.colDuration")}</th>
                    <th className="px-4 py-2.5 text-right">{t("hosts.colAction")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {history.slice(0, 15).map((entry) => (
                    <tr
                      key={entry.id}
                      className="transition hover:bg-[#161c2c]"
                    >
                      <td className="px-4 py-2.5 font-medium text-slate-200">
                        {entry.hostName}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-400">
                        {entry.username}@{entry.hostname}:{entry.port}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                          {entry.protocol}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-400">
                        {new Date(entry.connectedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-400">
                        {entry.durationSecs != null
                          ? `${entry.durationSecs}s`
                          : entry.status}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleReconnectHistory(entry)}
                          className="rounded-md bg-sky-600/15 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-600/25"
                        >
                          {t("hosts.reconnect")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Group Create/Edit Modal */}
      {groupPrompt.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSaveGroupSubmit}
            className="w-full max-w-sm rounded-xl border border-slate-700/70 bg-[#111622] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-slate-100">
              {groupPrompt.editing
                ? t("hosts.editGroup")
                : t("hosts.createGroupTitle")}
            </h3>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-slate-300">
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
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("hosts.colorAccent")}
                </label>
                <div className="flex items-center gap-2">
                  {[
                    "#38bdf8",
                    "#10b981",
                    "#f59e0b",
                    "#f43f5e",
                    "#6366f1",
                    "#94a3b8",
                  ].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        setGroupPrompt((p) => ({ ...p, color: c }))
                      }
                      className={`h-6 w-6 rounded-full transition ${
                        groupPrompt.color === c
                          ? "ring-2 ring-white ring-offset-2 ring-offset-[#111622]"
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
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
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
    </div>
  );
};
