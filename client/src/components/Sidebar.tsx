import React, { useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  Code2,
  FolderSync,
  KeyRound,
  Lock,
  Network,
  RefreshCw,
  Search,
  Server,
  Settings,
  TerminalSquare,
  Users,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  getSyncButtonClasses,
  getSyncButtonState,
  isSyncConnectionError,
} from "../lib/syncUi";
import { usePortusStore } from "../store/usePortusStore";
import type { ActiveSection } from "../types";
import { PortusLogo } from "./PortusLogo";

const SIDEBAR_COLLAPSED_KEY = "portus_sidebar_collapsed";

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface NavItem {
  id: ActiveSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const Sidebar: React.FC = () => {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<boolean>(readSidebarCollapsed);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage write failures (e.g., restricted webview storage)
      }
      return next;
    });
  };

  const activeSection = usePortusStore((s) => s.activeSection);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const setCommandPaletteOpen = usePortusStore((s) => s.setCommandPaletteOpen);
  const lockVault = usePortusStore((s) => s.lockVault);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const tabs = usePortusStore((s) => s.tabs);
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const platform = usePortusStore((s) => s.platform);

  const navItems = useMemo<NavItem[]>(() => {
    const items: NavItem[] = [
      { id: "hosts", label: t("nav.hosts"), icon: Server },
      { id: "terminal", label: t("nav.terminal"), icon: TerminalSquare },
      { id: "sftp", label: t("nav.sftp"), icon: FolderSync },
      { id: "keychain", label: t("nav.keychain"), icon: KeyRound },
      { id: "tunnels", label: t("nav.tunnels"), icon: Network },
      { id: "snippets", label: t("nav.snippets"), icon: Code2 },
    ];
    if (syncStatus.role === "admin") {
      items.push({ id: "admin", label: t("nav.users"), icon: Users });
    }
    items.push({ id: "settings", label: t("nav.settings"), icon: Settings });
    return items;
  }, [syncStatus.role, t]);

  const activeTunnelsCount = tunnels.filter(
    (tun) => tunnelStats[tun.id]?.active
  ).length;

  return (
    <aside
      className={`liquid-glass-sidebar hidden md:flex h-full shrink-0 flex-col transition-all duration-200 ${
        collapsed ? "w-16" : "w-60"
      }`}
    >
      {/* Brand + Collapse */}
      {collapsed ? (
        <div className="flex flex-col items-center justify-center gap-1.5 border-b border-line px-2 py-2.5">
          <button
            type="button"
            onClick={toggleCollapsed}
            title={t("nav.expandSidebar")}
            aria-label={t("nav.expandSidebar")}
            className="flex shrink-0 items-center justify-center rounded-xl transition hover:opacity-90"
          >
            <PortusLogo className="h-8 w-8 shrink-0" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="flex w-full items-center justify-center rounded-md py-1 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
            title={t("nav.expandSidebar")}
            aria-label={t("nav.expandSidebar")}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex h-16 items-center justify-between border-b border-line px-4">
          <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
            <PortusLogo className="h-9 w-9 shrink-0 shadow-sm" />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-bold tracking-tight text-ink">
                Portus
              </div>
              <div className="truncate font-mono text-[10px] font-medium text-ink-muted">
                v{platform?.appVersion ?? "0.3.5"}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="shrink-0 rounded-lg border border-line bg-surface-muted p-1.5 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
            title={t("nav.collapseSidebar")}
            aria-label={t("nav.collapseSidebar")}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Quick Search */}
      <div className="p-3">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title={t("nav.quickPaletteTitle")}
          className={`flex w-full items-center gap-2 rounded-full border border-line bg-surface-muted px-3 py-2 text-xs text-ink-muted transition hover:border-line-strong hover:text-ink ${
            collapsed ? "justify-center px-0" : "justify-between"
          }`}
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span className="truncate">{t("nav.quickSearch")}</span>}
          </span>
          {!collapsed && (
            <kbd className="rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
              ⌘K
            </kbd>
          )}
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          const badge =
            item.id === "terminal" && tabs.length > 0
              ? tabs.length
              : item.id === "tunnels" && activeTunnelsCount > 0
                ? activeTunnelsCount
                : null;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              title={item.label}
              className={`group flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13px] font-medium transition ${
                active
                  ? "bg-brand-soft text-brand-text shadow-sm ring-1 ring-inset ring-brand/20"
                  : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
              } ${collapsed ? "justify-center px-0" : "justify-between"}`}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active
                      ? "text-brand-text"
                      : "text-ink-muted group-hover:text-ink"
                  }`}
                />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </span>
              {!collapsed && badge !== null && (
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                    item.id === "terminal"
                      ? "bg-rose-500 text-white"
                      : "bg-brand/15 text-brand-text"
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer Sync & Lock */}
      <div className="space-y-1 border-t border-line p-3">
        {(() => {
          const syncBtnState = getSyncButtonState(syncStatus);
          const isUnconfigured = syncBtnState === "unconfigured";
          const isError = isSyncConnectionError(syncBtnState);
          return (
            <button
              type="button"
              onClick={() => {
                if (syncStatus.offline && syncStatus.offlineReason === "auth_failed") {
                  setActiveSection("settings");
                } else if (syncStatus.loggedIn || syncStatus.configured) {
                  void triggerSyncNow();
                } else {
                  setActiveSection("settings");
                }
              }}
              title={
                syncStatus.offline
                  ? t("offline.retrySyncBtn")
                  : syncStatus.loggedIn
                    ? t("nav.syncTooltip")
                    : t("nav.configureSyncTooltip")
              }
              className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs transition ${
                isError ? "font-semibold" : "font-medium"
              } ${getSyncButtonClasses(syncBtnState, "sidebar")} ${
                collapsed ? "justify-center px-0" : "justify-between"
              }`}
            >
              <span className="flex items-center gap-2.5">
                {syncStatus.syncing ? (
                  <RefreshCw
                    className={`h-3.5 w-3.5 shrink-0 animate-spin ${
                      isError ? "" : "text-brand"
                    }`}
                  />
                ) : syncStatus.offline ? (
                  <CloudOff
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isError ? "" : "text-amber-500"
                    }`}
                  />
                ) : syncStatus.loggedIn ? (
                  <Cloud
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isError ? "" : "text-emerald-500"
                    }`}
                  />
                ) : (
                  <CloudOff
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isError ? "" : "text-ink-muted"
                    }`}
                  />
                )}
                {!collapsed && (
                  <span className="truncate">
                    {syncStatus.syncing
                      ? t("nav.syncing")
                      : syncStatus.offline
                        ? t("nav.offlineMode")
                        : syncStatus.loggedIn
                          ? t("nav.e2eeSynced")
                          : t("nav.localOnly")}
                  </span>
                )}
              </span>
              {!collapsed && (syncStatus.pendingChanges ?? 0) > 0 ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                    isError
                      ? "bg-slate-950/15 font-bold text-slate-950"
                      : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {syncStatus.pendingChanges}
                </span>
              ) : !collapsed && syncStatus.wsConnected && !isUnconfigured ? (
                <span
                  className={`h-2 w-2 rounded-full ${
                    isError ? "bg-emerald-700" : "bg-emerald-500"
                  }`}
                  title={t("nav.liveWsConnected")}
                />
              ) : null}
            </button>
          );
        })()}

        <button
          type="button"
          onClick={() => void lockVault()}
          title={t("nav.lockVault")}
          className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-ink-secondary transition hover:bg-rose-500/10 hover:text-rose-500 ${
            collapsed ? "justify-center px-0" : ""
          }`}
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && <span className="truncate">{t("nav.lockVault")}</span>}
        </button>
      </div>
    </aside>
  );
};
