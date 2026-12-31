import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Pin, Search, Server, X } from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { filterSftpHosts, groupSftpHosts } from "../lib/sftpHostPicker";
import type { Host, HostGroup } from "../types";
import { HostIconBadge } from "./HostIconBadge";

interface SftpHostSelectProps {
  hosts: Host[];
  groups: HostGroup[];
  selectedHostId: string;
  connectedHostId: string | null;
  connecting: boolean;
  disabled?: boolean;
  className?: string;
  onSelectHost: (hostId: string) => void;
}

export const SftpHostSelect: React.FC<SftpHostSelectProps> = ({
  hosts,
  groups,
  selectedHostId,
  connectedHostId,
  connecting,
  disabled = false,
  className,
  onSelectHost,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | null>(
    null
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) ?? null,
    [hosts, selectedHostId]
  );

  const filteredBuckets = useMemo(() => {
    const filtered = filterSftpHosts(hosts, groups, query);
    return groupSftpHosts(filtered, groups);
  }, [hosts, groups, query]);

  const totalMatches = useMemo(
    () => filteredBuckets.reduce((sum, b) => sum + b.hosts.length, 0),
    [filteredBuckets]
  );

  useLayoutEffect(() => {
    if (!open) {
      setPopoverStyle(null);
      return;
    }

    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger || typeof window === "undefined") return;
      const rect = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (vw < 640) {
        const top = Math.min(Math.max(rect.bottom + 8, 56), Math.max(56, vh - 240));
        const maxHeight = Math.max(
          180,
          Math.min(vh - top - 24, Math.floor(vh * 0.65))
        );
        setPopoverStyle({
          left: 16,
          width: Math.max(200, vw - 32),
          top,
          maxHeight,
        });
      } else {
        const width = Math.min(340, vw - 32);
        const left = Math.min(Math.max(rect.left, 16), vw - width - 16);
        const spaceBelow = vh - rect.bottom - 16;
        const spaceAbove = rect.top - 16;
        if (spaceBelow < 220 && spaceAbove > spaceBelow) {
          const maxHeight = Math.min(420, Math.max(180, rect.top - 24));
          const top = Math.max(16, rect.top - maxHeight - 8);
          setPopoverStyle({ left, width, top, maxHeight });
        } else {
          const top = rect.bottom + 8;
          const maxHeight = Math.min(420, Math.max(200, vh - top - 16));
          setPopoverStyle({ left, width, top, maxHeight });
        }
      }
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const overlayId = pushBackOverlay(() => setOpen(false));
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    window.addEventListener("keydown", onKeyDown);

    const isWide =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(min-width: 768px)").matches;
    if (isWide) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    }

    return () => {
      popBackOverlay(overlayId);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const isSelectedConnected =
    Boolean(selectedHostId) && selectedHostId === connectedHostId;

  const popoverNode =
    open && typeof document !== "undefined"
      ? createPortal(
          <>
            <div
              className="fixed inset-0 z-[90] bg-black/20 sm:bg-transparent"
              onClick={() => setOpen(false)}
              aria-hidden="true"
            />
            <div
              ref={popoverRef}
              role="listbox"
              style={popoverStyle ?? undefined}
              onClick={(e) => e.stopPropagation()}
              className="liquid-glass-modal fixed z-[95] flex flex-col overflow-hidden rounded-3xl shadow-2xl"
            >
          <div className="border-b border-line p-2.5">
            <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface-muted px-3 py-1.5 focus-within:border-brand">
              <Search
                className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("sftp.searchHostPlaceholder")}
                className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder-ink-muted outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={t("hosts.clearFilter")}
                  className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {hosts.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-ink-muted">
                {t("sftp.noHostsAvailable")}
              </div>
            ) : totalMatches === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-ink-muted">
                {t("sftp.noMatchingHosts")}
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredBuckets.map((bucket) => (
                  <div key={bucket.groupId ?? "__ungrouped__"}>
                    <div className="px-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-ink-muted">
                      {bucket.groupName ?? t("sftp.ungrouped")}
                    </div>
                    <div className="space-y-1">
                      {bucket.hosts.map((h) => {
                        const isSelected = h.id === selectedHostId;
                        const isConnected = h.id === connectedHostId;
                        return (
                          <button
                            key={h.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={() => {
                              setOpen(false);
                              onSelectHost(h.id);
                            }}
                            className={`flex w-full items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left transition ${
                              isConnected
                                ? "bg-emerald-500/12 ring-1 ring-inset ring-emerald-500/30"
                                : isSelected
                                  ? "bg-brand-soft text-brand-text"
                                  : "hover:bg-surface-hover"
                            }`}
                          >
                            <HostIconBadge
                              icon={h.icon}
                              seed={h.id || h.name}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-ink">
                                  {h.name}
                                </span>
                                {h.pinned && (
                                  <Pin className="h-3 w-3 shrink-0 text-amber-500" />
                                )}
                              </div>
                              <div className="truncate font-mono text-[10px] text-ink-muted">
                                {h.username}@{h.hostname}:{h.port}
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-col items-end gap-0.5">
                              {isConnected ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  <Check className="h-2.5 w-2.5" />
                                  <span>{t("sftp.connectedBadge")}</span>
                                </span>
                              ) : (
                                <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[9px] font-semibold uppercase text-ink-secondary">
                                  {h.protocol}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
          </>,
          document.body
        )
      : null;

  return (
    <div
      ref={containerRef}
      className={`relative min-w-0 max-w-full ${className ?? ""}`}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`liquid-glass-pill flex h-9 w-full items-center gap-2 rounded-full pl-2 pr-2.5 text-left text-xs transition hover:border-line-strong sm:w-auto sm:max-w-[320px] ${
          open ? "border-brand ring-2 ring-brand/20" : ""
        } disabled:opacity-50`}
      >
        {selectedHost ? (
          <HostIconBadge
            icon={selectedHost.icon}
            seed={selectedHost.id || selectedHost.name}
            size="xs"
          />
        ) : (
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-surface-muted text-ink-muted">
            <Server className="h-3.5 w-3.5" />
          </span>
        )}

        <div className="min-w-0 flex-1">
          {selectedHost ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-semibold text-ink">
                {selectedHost.name}
              </span>
              <span className="hidden truncate font-mono text-[10px] text-ink-muted sm:inline">
                {selectedHost.username}@{selectedHost.hostname}
              </span>
            </div>
          ) : (
            <span className="truncate font-medium text-ink-muted">
              {t("sftp.selectHost")}
            </span>
          )}
        </div>

        {selectedHost && (
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              connecting
                ? "animate-pulse bg-amber-400"
                : isSelectedConnected
                  ? "bg-emerald-500"
                  : "bg-ink-muted/35"
            }`}
            aria-hidden="true"
          />
        )}

        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {popoverNode}
    </div>
  );
};
