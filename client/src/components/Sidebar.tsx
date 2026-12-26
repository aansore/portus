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
  Terminal,
  TerminalSquare,
  Users,
} from "lucide-react";
import { useI18n } from "../i18n";
import { isTauriRuntime } from "../lib/tauri";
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
  const openLocalTerminal = usePortusStore((s) => s.openLocalTerminal);
  const lockVault = usePortusStore((s) => s.lockVault);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const tabs = usePortusStore((s) => s.tabs);
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const platform = usePortusStore((s) => s.platform);

  const isTauri = isTauriRuntime();
  const canUseLocalTerminal =
    isTauri && Boolean(platform?.isDesktop) && !platform?.isMobile;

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
      className={`hidden md:flex h-full shrink-0 flex-col border-r border-slate-800/80 bg-[#0e131d] transition-all duration-200 ${
        collapsed ? "w-16" : "w-56"
      }`}
    >
      {/* Brand + Collapse */}
      {collapsed ? (
        <div className="flex flex-col items-center justify-center gap-1.5 border-b border-slate-800/70 px-2 py-2.5">
          <button
            type="button"
            onClick={toggleCollapsed}
            title={t("nav.expandSidebar")}
            aria-label={t("nav.expandSidebar")}
            className="flex shrink-0 items-center justify-center rounded-lg transition hover:opacity-90"
          >
            <PortusLogo className="h-8 w-8 shrink-0" />
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="flex w-full items-center justify-center rounded-md py-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            title={t("nav.expandSidebar")}
            aria-label={t("nav.expandSidebar")}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex h-14 items-center justify-between border-b border-slate-800/70 px-3">
          <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
            <PortusLogo className="h-8 w-8 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-slate-100">
                Portus
              </div>
              <div className="truncate font-mono text-[10px] text-slate-500">
                v{platform?.appVersion ?? "0.2.6"}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="shrink-0 rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            title={t("nav.collapseSidebar")}
            aria-label={t("nav.collapseSidebar")}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Quick Actions */}
      <div className="space-y-1.5 p-2.5">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title={t("nav.quickPaletteTitle")}
          className={`flex w-full items-center gap-2 rounded-lg border border-slate-800 bg-[#141b29] px-2.5 py-2 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200 ${
            collapsed ? "justify-center px-0" : "justify-between"
          }`}
        >
          <span className="flex items-center gap-2">
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span>{t("nav.quickSearch")}</span>}
          </span>
          {!collapsed && (
            <kbd className="rounded border border-slate-700 bg-[#0b0e14] px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              ⌘K
            </kbd>
          )}
        </button>

        {canUseLocalTerminal && (
          <button
            type="button"
            onClick={() => void openLocalTerminal()}
            title={t("nav.openLocalShell")}
            className={`flex w-full items-center gap-2 rounded-lg bg-sky-600/15 px-2.5 py-2 text-xs font-medium text-sky-300 transition hover:bg-sky-600/25 ${
              collapsed ? "justify-center px-0" : ""
            }`}
          >
            <Terminal className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span>{t("nav.localTerminal")}</span>}
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-1">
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
              className={`group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                active
                  ? "bg-[#1a2234] text-slate-100"
                  : "text-slate-400 hover:bg-[#141b29] hover:text-slate-200"
              } ${collapsed ? "justify-center px-0" : "justify-between"}`}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active
                      ? "text-sky-400"
                      : "text-slate-400 group-hover:text-slate-300"
                  }`}
                />
                {!collapsed && <span>{item.label}</span>}
              </span>
              {!collapsed && badge !== null && (
                <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-sky-300">
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Footer Sync & Lock */}
      <div className="space-y-1.5 border-t border-slate-800/70 p-2.5">
        <button
          type="button"
          onClick={() => {
            if (syncStatus.loggedIn) {
              void triggerSyncNow();
            } else {
              setActiveSection("settings");
            }
          }}
          title={
            syncStatus.loggedIn
              ? t("nav.syncTooltip")
              : t("nav.configureSyncTooltip")
          }
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition hover:bg-[#141b29] ${
            collapsed ? "justify-center px-0" : "justify-between"
          }`}
        >
          <span className="flex items-center gap-2">
            {syncStatus.syncing ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400" />
            ) : syncStatus.loggedIn ? (
              <Cloud className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <CloudOff className="h-3.5 w-3.5 text-slate-500" />
            )}
            {!collapsed && (
              <span className="truncate text-slate-300">
                {syncStatus.syncing
                  ? t("nav.syncing")
                  : syncStatus.loggedIn
                    ? t("nav.e2eeSynced")
                    : t("nav.localOnly")}
              </span>
            )}
          </span>
          {!collapsed && syncStatus.wsConnected && (
            <span
              className="h-1.5 w-1.5 rounded-full bg-emerald-400"
              title={t("nav.liveWsConnected")}
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => void lockVault()}
          title={t("nav.lockVault")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-300 ${
            collapsed ? "justify-center px-0" : ""
          }`}
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          {!collapsed && <span>{t("nav.lockVault")}</span>}
        </button>
      </div>
    </aside>
  );
};
