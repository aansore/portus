import React, { useState } from "react";
import {
  Anchor,
  Cloud,
  Code2,
  FolderSync,
  KeyRound,
  Lock,
  MoreHorizontal,
  Network,
  RefreshCw,
  Search,
  Server,
  Settings,
  Terminal,
  TerminalSquare,
  Users,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { ActiveSection } from "../types";

export const MobileHeader: React.FC = () => {
  const { t } = useI18n();
  const setCommandPaletteOpen = usePortusStore((s) => s.setCommandPaletteOpen);
  const openLocalTerminal = usePortusStore((s) => s.openLocalTerminal);
  const lockVault = usePortusStore((s) => s.lockVault);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const activeSection = usePortusStore((s) => s.activeSection);
  const platform = usePortusStore((s) => s.platform);
  const isTauri = isTauriRuntime();
  const canUseLocalTerminal =
    isTauri && Boolean(platform?.isDesktop) && !platform?.isMobile;

  const titles: Record<ActiveSection, string> = {
    hosts: t("nav.hosts"),
    terminal: t("nav.terminal"),
    sftp: t("nav.sftpFiles"),
    keychain: t("nav.keychain"),
    tunnels: t("nav.portForwarding"),
    snippets: t("nav.snippets"),
    admin: t("nav.users"),
    settings: t("nav.settings"),
  };

  return (
    <header className="pt-safe flex h-12 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#0e131d] px-3 md:hidden">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-md bg-sky-500/15 text-sky-400">
          <Anchor className="h-4 w-4" />
        </div>
        <span className="text-sm font-semibold text-slate-100">
          {titles[activeSection]}
        </span>
      </div>
      <div className="flex items-center gap-1">
        {syncStatus.loggedIn && (
          <button
            type="button"
            onClick={() => void triggerSyncNow()}
            disabled={syncStatus.syncing}
            className="relative rounded-lg p-2 text-slate-300 active:bg-slate-800 disabled:opacity-60"
            aria-label={t("nav.syncTooltip")}
            title={
              syncStatus.lastError
                ? t("nav.syncError", { msg: syncStatus.lastError })
                : syncStatus.wsConnected
                  ? t("nav.liveSyncTap")
                  : t("nav.tapToSync")
            }
          >
            {syncStatus.syncing ? (
              <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
            ) : (
              <Cloud
                className={`h-4 w-4 ${
                  syncStatus.lastError
                    ? "text-amber-400"
                    : syncStatus.wsConnected
                      ? "text-emerald-400"
                      : "text-slate-300"
                }`}
              />
            )}
            {syncStatus.wsConnected && !syncStatus.syncing && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
          </button>
        )}
        {canUseLocalTerminal && (
          <button
            type="button"
            onClick={() => void openLocalTerminal()}
            className="rounded-lg p-2 text-sky-400 active:bg-slate-800"
            aria-label={t("nav.openLocalShell")}
          >
            <Terminal className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="rounded-lg p-2 text-slate-300 active:bg-slate-800"
          aria-label={t("common.search")}
        >
          <Search className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => void lockVault()}
          className="rounded-lg p-2 text-slate-400 active:bg-slate-800"
          aria-label={t("nav.lockVault")}
        >
          <Lock className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
};

export const MobileNav: React.FC = () => {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const activeSection = usePortusStore((s) => s.activeSection);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const tabs = usePortusStore((s) => s.tabs);
  const syncStatus = usePortusStore((s) => s.syncStatus);

  const primaryItems: Array<{
    id: ActiveSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "hosts", label: t("nav.hosts"), icon: Server },
    { id: "terminal", label: t("nav.terminal"), icon: TerminalSquare },
    { id: "sftp", label: t("nav.sftp"), icon: FolderSync },
    { id: "settings", label: t("nav.settings"), icon: Settings },
  ];

  const secondaryItems: Array<{
    id: ActiveSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "keychain", label: t("nav.keychain"), icon: KeyRound },
    { id: "tunnels", label: t("nav.tunnels"), icon: Network },
    { id: "snippets", label: t("nav.snippets"), icon: Code2 },
    ...(syncStatus.role === "admin"
      ? [{ id: "admin" as const, label: t("nav.users"), icon: Users }]
      : []),
  ];

  const isSecondaryActive = secondaryItems.some((i) => i.id === activeSection);

  return (
    <>
      {moreOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end bg-black/60 md:hidden"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="pb-safe w-full rounded-t-2xl border-t border-slate-700/70 bg-[#111622] p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                {t("nav.workspaceTools")}
              </span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="rounded-md p-1 text-slate-400"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {secondaryItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMoreOpen(false);
                    }}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs font-medium ${
                      active
                        ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                        : "border-slate-800 bg-[#0b0e14] text-slate-300"
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <nav className="pb-safe flex h-14 shrink-0 items-center justify-around border-t border-slate-800/80 bg-[#0e131d] px-1 md:hidden">
        {primaryItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium ${
                active ? "text-sky-400" : "text-slate-400"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
              {item.id === "terminal" && tabs.length > 0 && (
                <span className="absolute right-[24%] top-0.5 rounded-full bg-sky-500 px-1 text-[9px] font-semibold text-white">
                  {tabs.length}
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium ${
            isSecondaryActive ? "text-sky-400" : "text-slate-400"
          }`}
        >
          <MoreHorizontal className="h-4 w-4" />
          <span>{t("nav.more")}</span>
        </button>
      </nav>
    </>
  );
};
