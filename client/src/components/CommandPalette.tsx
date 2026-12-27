import React, { useEffect, useMemo, useRef, useState } from "react";
import {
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
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import { HostIconBadge } from "./HostIconBadge";

interface PaletteItem {
  id: string;
  category: string;
  title: string;
  subtitle: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
  hostIcon?: string | null;
  hostSeed?: string;
  onSelect: () => void;
}

function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const target = text.toLowerCase();
  if (target.includes(q)) return 100 - target.indexOf(q);
  let qi = 0;
  let score = 0;
  for (let ti = 0; ti < target.length && qi < q.length; ti++) {
    if (target[ti] === q[qi]) {
      score += 2;
      qi += 1;
    }
  }
  return qi === q.length ? score : 0;
}

export const CommandPalette: React.FC = () => {
  const { t } = useI18n();
  const open = usePortusStore((s) => s.commandPaletteOpen);
  const setOpen = usePortusStore((s) => s.setCommandPaletteOpen);
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const snippets = usePortusStore((s) => s.snippets);
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const platform = usePortusStore((s) => s.platform);
  const connectHostTerminal = usePortusStore((s) => s.connectHostTerminal);
  const openLocalTerminal = usePortusStore((s) => s.openLocalTerminal);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const startTunnel = usePortusStore((s) => s.startTunnel);
  const stopTunnel = usePortusStore((s) => s.stopTunnel);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const lockVault = usePortusStore((s) => s.lockVault);

  const canUseLocalTerminal =
    isTauriRuntime() && Boolean(platform?.isDesktop) && !platform?.isMobile;

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!open);
      } else if (e.key === "Escape" && open) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 10);
    const id = pushBackOverlay(() => setOpen(false));
    return () => popBackOverlay(id);
  }, [open, setOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const groupMap = new Map(groups.map((g) => [g.id, g.name]));
    const list: PaletteItem[] = [];

    for (const host of hosts) {
      const groupName = host.groupId ? groupMap.get(host.groupId) ?? "" : "";
      list.push({
        id: `host-${host.id}`,
        category: t("palette.catHost"),
        title: host.name,
        subtitle: `${host.username}@${host.hostname}:${host.port} • ${host.protocol.toUpperCase()}${
          groupName ? ` • ${groupName}` : ""
        }`,
        keywords: `${host.name} ${host.hostname} ${host.username} ${groupName} ${host.tags.join(
          " "
        )}`,
        icon: Server,
        hostIcon: host.icon,
        hostSeed: host.id || host.name,
        onSelect: () => {
          setOpen(false);
          void connectHostTerminal(host);
        },
      });
      list.push({
        id: `sftp-${host.id}`,
        category: t("palette.catSftp"),
        title: `SFTP: ${host.name}`,
        subtitle: `${host.username}@${host.hostname}`,
        keywords: `sftp files ${host.name} ${host.hostname} ${host.tags.join(" ")}`,
        icon: FolderSync,
        onSelect: () => {
          setOpen(false);
          openHostInSftp(host.id);
        },
      });
    }

    for (const grp of groups) {
      list.push({
        id: `group-${grp.id}`,
        category: t("hosts.groups"),
        title: grp.name,
        subtitle: t("hosts.title"),
        keywords: `group ${grp.name}`,
        icon: Server,
        onSelect: () => {
          setOpen(false);
          setActiveSection("hosts");
        },
      });
    }

    for (const snip of snippets) {
      list.push({
        id: `snip-${snip.id}`,
        category: t("palette.catSnippet"),
        title: snip.name,
        subtitle: snip.command,
        keywords: `snippet ${snip.name} ${snip.groupName} ${snip.command}`,
        icon: Code2,
        onSelect: () => {
          setOpen(false);
          setActiveSection("snippets");
        },
      });
    }

    for (const tun of tunnels) {
      const active = Boolean(tunnelStats[tun.id]?.active);
      list.push({
        id: `tun-${tun.id}`,
        category: t("palette.catTunnel"),
        title: active
          ? t("palette.stopTunnel", { name: tun.name })
          : t("palette.startTunnel", { name: tun.name }),
        subtitle: `${tun.forwardType.toUpperCase()} ${tun.bindAddress}:${
          tun.bindPort
        }${tun.targetHost ? ` → ${tun.targetHost}:${tun.targetPort}` : ""}`,
        keywords: `tunnel port forward ${tun.name} ${tun.bindPort} ${
          tun.targetHost ?? ""
        }`,
        icon: Network,
        onSelect: () => {
          setOpen(false);
          if (active) {
            void stopTunnel(tun.id);
          } else {
            void startTunnel(tun.id);
          }
        },
      });
    }

    if (canUseLocalTerminal) {
      list.push({
        id: "act-local-pty",
        category: t("palette.catAction"),
        title: t("palette.openLocalTitle"),
        subtitle: t("palette.openLocalSub"),
        keywords: "local terminal shell pty bash zsh",
        icon: Terminal,
        onSelect: () => {
          setOpen(false);
          void openLocalTerminal();
        },
      });
    }

    list.push(
      {
        id: "act-keychain",
        category: t("palette.catAction"),
        title: t("palette.openKeychainTitle"),
        subtitle: t("palette.openKeychainSub"),
        keywords: "keys keychain ed25519 ssh-copy-id",
        icon: KeyRound,
        onSelect: () => {
          setOpen(false);
          setActiveSection("keychain");
        },
      },
      {
        id: "act-sync",
        category: t("palette.catAction"),
        title: t("palette.syncTitle"),
        subtitle: t("palette.syncSub"),
        keywords: "sync e2ee push pull server",
        icon: RefreshCw,
        onSelect: () => {
          setOpen(false);
          void triggerSyncNow();
        },
      },
      {
        id: "act-settings",
        category: t("palette.catAction"),
        title: t("palette.settingsTitle"),
        subtitle: t("palette.settingsSub"),
        keywords: "settings preferences language theme font lock sync update",
        icon: Settings,
        onSelect: () => {
          setOpen(false);
          setActiveSection("settings");
        },
      },
      {
        id: "act-lock",
        category: t("palette.catAction"),
        title: t("palette.lockTitle"),
        subtitle: t("palette.lockSub"),
        keywords: "lock vault security logout",
        icon: Lock,
        onSelect: () => {
          setOpen(false);
          void lockVault();
        },
      }
    );

    return list;
  }, [
    hosts,
    groups,
    snippets,
    tunnels,
    tunnelStats,
    canUseLocalTerminal,
    connectHostTerminal,
    openHostInSftp,
    openLocalTerminal,
    setActiveSection,
    startTunnel,
    stopTunnel,
    triggerSyncNow,
    lockVault,
    setOpen,
    t,
  ]);

  const filtered = useMemo(() => {
    if (!query.trim()) return items.slice(0, 12);
    return items
      .map((item) => ({
        item,
        score: fuzzyScore(query, `${item.title} ${item.keywords}`),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 15)
      .map((r) => r.item);
  }, [items, query]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) =>
        filtered.length ? (i - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === "Enter" && filtered[selectedIndex]) {
      e.preventDefault();
      filtered[selectedIndex].onSelect();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-[max(3.5rem,calc(var(--portus-safe-top)+1.5rem))] backdrop-blur-md dark:bg-black/65 sm:pt-24"
      onClick={() => setOpen(false)}
    >
      <div
        className="liquid-glass-modal w-full max-w-xl overflow-hidden rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3.5">
          <Search
            className="h-4 w-4 shrink-0 text-ink-muted"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t("palette.placeholder")}
            className="w-full bg-transparent text-sm text-ink placeholder-ink-muted outline-none"
          />
          <kbd className="rounded-md border border-line bg-surface-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-ink-muted">
              {t("palette.noResults")}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.onSelect}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition ${
                    selected
                      ? "bg-brand-soft"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {item.hostSeed ? (
                      <HostIconBadge
                        icon={item.hostIcon}
                        seed={item.hostSeed}
                        size="xs"
                      />
                    ) : (
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          selected ? "text-brand-text" : "text-ink-muted"
                        }`}
                      />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-ink">
                        {item.title}
                      </div>
                      <div className="truncate font-mono text-[11px] text-ink-secondary">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <span className="ml-3 shrink-0 rounded-full bg-surface-muted px-2.5 py-0.5 text-[10px] font-semibold text-ink-secondary">
                    {item.category}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
