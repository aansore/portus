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
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { ActiveSection } from "../types";

export const MobileHeader: React.FC = () => {
  const setCommandPaletteOpen = usePortusStore((s) => s.setCommandPaletteOpen);
  const openLocalTerminal = usePortusStore((s) => s.openLocalTerminal);
  const lockVault = usePortusStore((s) => s.lockVault);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const activeSection = usePortusStore((s) => s.activeSection);
  const isTauri = isTauriRuntime();

  const titles: Record<ActiveSection, string> = {
    hosts: "Hosts",
    terminal: "Terminal",
    sftp: "SFTP Files",
    keychain: "Keychain",
    tunnels: "Port Forwarding",
    snippets: "Snippets",
    admin: "Users",
    settings: "Settings",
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
            aria-label="Sync E2EE Vault"
            title={
              syncStatus.lastError
                ? `Sync error: ${syncStatus.lastError}`
                : syncStatus.wsConnected
                  ? "Live E2EE sync connected (tap to sync now)"
                  : "Tap to sync encrypted vault now"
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
        {isTauri && (
          <button
            type="button"
            onClick={() => void openLocalTerminal()}
            className="rounded-lg p-2 text-sky-400 active:bg-slate-800"
            aria-label="Open Local Terminal"
          >
            <Terminal className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="rounded-lg p-2 text-slate-300 active:bg-slate-800"
          aria-label="Search"
        >
          <Search className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => void lockVault()}
          className="rounded-lg p-2 text-slate-400 active:bg-slate-800"
          aria-label="Lock Vault"
        >
          <Lock className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
};

export const MobileNav: React.FC = () => {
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
    { id: "hosts", label: "Hosts", icon: Server },
    { id: "terminal", label: "Terminal", icon: TerminalSquare },
    { id: "sftp", label: "SFTP", icon: FolderSync },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  const secondaryItems: Array<{
    id: ActiveSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "keychain", label: "Keychain", icon: KeyRound },
    { id: "tunnels", label: "Tunnels", icon: Network },
    { id: "snippets", label: "Snippets", icon: Code2 },
    ...(syncStatus.role === "admin"
      ? [{ id: "admin" as const, label: "Users", icon: Users }]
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
                Workspace Tools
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

      <nav className="pb-safe flex h-14 shrink-0 items-center justify-around border-t border-slate-800/80 bg-[#0e131d] md:hidden">
        {primaryItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              className={`relative flex min-w-[56px] flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${
                active ? "text-sky-400" : "text-slate-400"
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
              {item.id === "terminal" && tabs.length > 0 && (
                <span className="absolute right-2 top-1 rounded-full bg-sky-500 px-1 text-[9px] font-bold text-white">
                  {tabs.length}
                </span>
              )}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className={`flex min-w-[56px] flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${
            isSecondaryActive ? "text-sky-400" : "text-slate-400"
          }`}
        >
          <MoreHorizontal className="h-5 w-5" />
          <span>Tools</span>
        </button>
      </nav>
    </>
  );
};
