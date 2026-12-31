import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  Keyboard,
  Plus,
  Radio,
  Server,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Terminal,
  TerminalSquare,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { isTauriRuntime } from "../lib/tauri";
import { shouldShowVirtualKeyboard } from "../lib/terminalInput";
import { collectPaneIds } from "../lib/terminalTabs";
import { normalizeCursorStyle } from "../lib/theme";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  usePortusStore,
} from "../store/usePortusStore";
import type {
  SplitDirection,
  SplitPaneNode,
  TerminalCursorStyle,
  TerminalTab,
} from "../types";
import { BroadcastBar } from "./BroadcastBar";
import { ConfirmDialog } from "./ConfirmDialog";
import { HostIconBadge } from "./HostIconBadge";
import { SplitPaneTree } from "./SplitPaneTree";
import { VirtualKeyboardBar } from "./VirtualKeyboardBar";

function findSessionIdForPane(
  node: SplitPaneNode,
  paneId: string
): string | null {
  if (node.type === "leaf") {
    return node.paneId === paneId ? node.sessionId : null;
  }
  return (
    findSessionIdForPane(node.first, paneId) ??
    findSessionIdForPane(node.second, paneId)
  );
}

const CURSOR_STYLE_CYCLE: TerminalCursorStyle[] = ["block", "underline", "bar"];
const CURSOR_STYLE_GLYPH: Record<TerminalCursorStyle, string> = {
  block: "█",
  underline: "▁",
  bar: "│",
};

interface TerminalWorkspaceProps {
  keyboardOpen?: boolean;
}

export const TerminalWorkspace: React.FC<TerminalWorkspaceProps> = ({
  keyboardOpen = false,
}) => {
  const { t } = useI18n();
  const isTauri = isTauriRuntime();
  const tabs = usePortusStore((s) => s.tabs);
  const activeTabId = usePortusStore((s) => s.activeTabId);
  const hosts = usePortusStore((s) => s.hosts);
  const sessions = usePortusStore((s) => s.sessions);
  const platform = usePortusStore((s) => s.platform);
  const fontSize = usePortusStore((s) => s.settings.fontSize);
  const cursorStyle = normalizeCursorStyle(
    usePortusStore((s) => s.settings.cursorStyle)
  );
  const setFontSize = usePortusStore((s) => s.setFontSize);
  const setCursorStyle = usePortusStore((s) => s.setCursorStyle);
  const broadcastEnabled = usePortusStore((s) => s.broadcastEnabled);
  const setBroadcastEnabled = usePortusStore((s) => s.setBroadcastEnabled);
  const setActiveTab = usePortusStore((s) => s.setActiveTab);
  const renameTab = usePortusStore((s) => s.renameTab);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const focusPane = usePortusStore((s) => s.focusPane);
  const updateSplitRatio = usePortusStore((s) => s.updateSplitRatio);
  const closePane = usePortusStore((s) => s.closePane);
  const closeTab = usePortusStore((s) => s.closeTab);
  const connectHostTerminal = usePortusStore((s) => s.connectHostTerminal);
  const openLocalTerminal = usePortusStore((s) => s.openLocalTerminal);

  const canUseLocalTerminal =
    isTauri && Boolean(platform?.isDesktop) && !platform?.isMobile;

  const [hostPickerOpen, setHostPickerOpen] = useState(false);
  const [splitTarget, setSplitTarget] = useState<{
    tabId: string;
    paneId: string;
    direction: SplitDirection;
  } | null>(null);
  const [showVkbOverride, setShowVkbOverride] = useState<boolean | null>(null);
  const [stickyCtrl, setStickyCtrl] = useState(false);
  const [stickyAlt, setStickyAlt] = useState(false);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [inlineRenameValue, setInlineRenameValue] = useState("");
  const [renameModalTab, setRenameModalTab] = useState<TerminalTab | null>(null);
  const [modalRenameValue, setModalRenameValue] = useState("");
  const [pendingClose, setPendingClose] = useState<
    | { kind: "tab"; tabId: string; title: string; paneCount: number }
    | { kind: "pane"; tabId: string; paneId: string; title: string }
    | null
  >(null);
  const [closingTarget, setClosingTarget] = useState(false);

  const fontControlsRef = useRef<HTMLDivElement>(null);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const suppressedFontClickUntilRef = useRef(0);
  const tabLongPressTimerRef = useRef<number | null>(null);
  const tabLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressTabClickUntilRef = useRef(0);

  useEffect(() => {
    if (!renameModalTab) return;
    const id = pushBackOverlay(() => setRenameModalTab(null));
    return () => popBackOverlay(id);
  }, [renameModalTab]);

  useEffect(() => {
    return () => {
      if (tabLongPressTimerRef.current !== null) {
        window.clearTimeout(tabLongPressTimerRef.current);
      }
    };
  }, []);

  const clearTabLongPress = () => {
    if (tabLongPressTimerRef.current !== null) {
      window.clearTimeout(tabLongPressTimerRef.current);
      tabLongPressTimerRef.current = null;
    }
    tabLongPressOriginRef.current = null;
  };

  const commitInlineRename = (tabId: string) => {
    renameTab(tabId, inlineRenameValue);
    setEditingTabId(null);
  };

  const applyFontAction = (action: string | null) => {
    const cur = usePortusStore.getState().settings.fontSize;
    if (action === "dec") {
      usePortusStore.getState().setFontSize(cur - 1);
    } else if (action === "inc") {
      usePortusStore.getState().setFontSize(cur + 1);
    } else if (action === "reset") {
      usePortusStore.getState().setFontSize(DEFAULT_TERMINAL_FONT_SIZE);
    }
  };

  useEffect(() => {
    const el = fontControlsRef.current;
    if (!el) return;
    let activeAction: string | null = null;
    let activeTouchId: number | null = null;

    const onTouchStart = (e: TouchEvent) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-font-action]"
      );
      if (!btn) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      e.preventDefault();
      activeAction = btn.getAttribute("data-font-action");
      activeTouchId = touch.identifier;
      suppressedFontClickUntilRef.current = Date.now() + 600;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (activeTouchId === null || !activeAction) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId) {
          const action = activeAction;
          activeAction = null;
          activeTouchId = null;
          if (e.type !== "touchcancel") {
            applyFontAction(action);
          }
          break;
        }
      }
    };

    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [tabs.length]);

  const isMobileViewport =
    platform?.isMobile ||
    (typeof window !== "undefined" && window.innerWidth < 768);
  const showVirtualKeyboard = shouldShowVirtualKeyboard(
    showVkbOverride,
    Boolean(isMobileViewport)
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId]
  );

  const focusedSessionId = useMemo(() => {
    if (!activeTab) return null;
    return findSessionIdForPane(activeTab.root, activeTab.focusedPaneId);
  }, [activeTab]);

  const cycleCursorStyle = () => {
    const idx = CURSOR_STYLE_CYCLE.indexOf(cursorStyle);
    const next = CURSOR_STYLE_CYCLE[(idx + 1) % CURSOR_STYLE_CYCLE.length];
    void setCursorStyle(next);
  };

  const cursorLabel =
    cursorStyle === "underline"
      ? t("settings.cursorUnderline")
      : cursorStyle === "bar"
        ? t("settings.cursorBar")
        : t("settings.cursorBlock");

  const handleOpenSplitPicker = (
    tabId: string,
    paneId: string,
    direction: SplitDirection
  ) => {
    setSplitTarget({ tabId, paneId, direction });
    setHostPickerOpen(true);
  };

  const handlePickLocal = async () => {
    if (!canUseLocalTerminal) return;
    const target = splitTarget;
    setHostPickerOpen(false);
    setSplitTarget(null);
    await openLocalTerminal(
      target
        ? {
            splitTabId: target.tabId,
            splitPaneId: target.paneId,
            splitDirection: target.direction,
          }
        : undefined
    );
  };

  const handlePickHost = async (hostId: string) => {
    const host = hosts.find((h) => h.id === hostId);
    const target = splitTarget;
    setHostPickerOpen(false);
    setSplitTarget(null);
    if (!host) return;
    await connectHostTerminal(
      host,
      target
        ? {
            splitTabId: target.tabId,
            splitPaneId: target.paneId,
            splitDirection: target.direction,
          }
        : undefined
    );
  };

  const handleConfirmClose = async () => {
    if (!pendingClose) return;
    setClosingTarget(true);
    try {
      if (pendingClose.kind === "tab") {
        await closeTab(pendingClose.tabId);
      } else {
        await closePane(pendingClose.tabId, pendingClose.paneId);
      }
      setPendingClose(null);
    } finally {
      setClosingTarget(false);
    }
  };

  return (
    <div
      className={`flex h-full flex-col overflow-hidden ${
        !keyboardOpen
          ? "mobile-nav-clearance"
          : "pt-[var(--portus-safe-top)] md:pt-0"
      }`}
    >
      {/* Mobile Header (hidden when soft keyboard is open) */}
      {!keyboardOpen && (
        <div className="mobile-header-safe flex shrink-0 items-center justify-between gap-2 px-3 pb-2 md:hidden">
          <button
            type="button"
            onClick={() => setActiveSection("hosts")}
            className="liquid-glass-pill flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold text-ink transition active:scale-95"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>{t("nav.hosts")}</span>
          </button>

          <div className="min-w-0 flex-1 text-center">
            <div className="truncate text-sm font-bold text-ink">
              {activeTab?.title ?? t("nav.terminal")}
            </div>
          </div>

          <div className="liquid-glass-pill flex shrink-0 items-center gap-1 rounded-full p-1">
            <button
              type="button"
              disabled={!activeTab}
              onClick={() => {
                if (!activeTab) return;
                handleOpenSplitPicker(
                  activeTab.id,
                  activeTab.focusedPaneId,
                  "horizontal"
                );
              }}
              title={t("terminal.splitRight")}
              aria-label={t("terminal.splitRight")}
              className="rounded-full p-1.5 text-ink-secondary transition hover:bg-surface-hover hover:text-ink disabled:opacity-35"
            >
              <SplitSquareHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!activeTab}
              onClick={() => {
                if (!activeTab) return;
                handleOpenSplitPicker(
                  activeTab.id,
                  activeTab.focusedPaneId,
                  "vertical"
                );
              }}
              title={t("terminal.splitDown")}
              aria-label={t("terminal.splitDown")}
              className="rounded-full p-1.5 text-ink-secondary transition hover:bg-surface-hover hover:text-ink disabled:opacity-35"
            >
              <SplitSquareVertical className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setBroadcastEnabled(!broadcastEnabled)}
              title={t("terminal.broadcastTitle")}
              aria-label={t("terminal.broadcastTitle")}
              className={`rounded-full p-1.5 transition ${
                broadcastEnabled
                  ? "bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/40 dark:text-amber-300"
                  : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowVkbOverride(!showVirtualKeyboard)}
              title={t("terminal.toggleVkb")}
              aria-label={t("terminal.toggleVkb")}
              className={`rounded-full p-1.5 transition ${
                showVirtualKeyboard
                  ? "bg-brand-soft text-brand-text"
                  : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              <Keyboard className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pill Tab Bar & Controls */}
      <div className="liquid-glass flex h-11 shrink-0 items-center justify-between rounded-none border-x-0 border-t-0 px-2.5 shadow-none">
        <div
          ref={tabBarRef}
          onWheel={(e) => {
            const el = tabBarRef.current;
            if (!el || el.scrollWidth <= el.clientWidth) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              el.scrollLeft += e.deltaY;
            }
          }}
          className="no-scrollbar portus-momentum-x flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pr-0 md:pr-2"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            const isEditing = editingTabId === tab.id;
            const tabSessionId = findSessionIdForPane(
              tab.root,
              tab.focusedPaneId
            );
            const tabSession = tabSessionId ? sessions[tabSessionId] : null;
            const dotClass =
              tabSession?.status === "connected"
                ? "bg-emerald-500"
                : tabSession?.status === "connecting" ||
                    tabSession?.status === "reconnecting"
                  ? "bg-amber-400 animate-pulse"
                  : tabSession?.status === "error"
                    ? "bg-rose-500"
                    : "bg-ink-muted";
            return (
              <div
                key={tab.id}
                onClick={() => {
                  if (Date.now() < suppressTabClickUntilRef.current) return;
                  setActiveTab(tab.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingTabId(tab.id);
                  setInlineRenameValue(tab.title);
                }}
                onTouchStart={(e) => {
                  if (e.touches.length !== 1) return;
                  const target = e.target as HTMLElement | null;
                  if (target?.closest("button")) return;
                  const touch = e.touches[0];
                  tabLongPressOriginRef.current = {
                    x: touch.clientX,
                    y: touch.clientY,
                  };
                  if (tabLongPressTimerRef.current !== null) {
                    window.clearTimeout(tabLongPressTimerRef.current);
                  }
                  tabLongPressTimerRef.current = window.setTimeout(() => {
                    tabLongPressTimerRef.current = null;
                    tabLongPressOriginRef.current = null;
                    suppressTabClickUntilRef.current = Date.now() + 600;
                    setModalRenameValue(tab.title);
                    setRenameModalTab(tab);
                    try {
                      navigator.vibrate?.(12);
                    } catch {
                      // Ignore unsupported vibrate API
                    }
                  }, 450);
                }}
                onTouchMove={(e) => {
                  const origin = tabLongPressOriginRef.current;
                  if (!origin || e.touches.length !== 1) {
                    clearTabLongPress();
                    return;
                  }
                  const touch = e.touches[0];
                  if (
                    Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 8
                  ) {
                    clearTabLongPress();
                  }
                }}
                onTouchEnd={clearTabLongPress}
                onTouchCancel={clearTabLongPress}
                title={t("terminal.renameTabHint")}
                className={`group flex h-8 max-w-[190px] shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3 text-xs transition ${
                  active
                    ? "border-brand/40 bg-brand-soft text-brand-text shadow-sm"
                    : "border-transparent bg-surface-muted/70 text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                {isEditing ? (
                  <input
                    type="text"
                    autoFocus
                    value={inlineRenameValue}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setInlineRenameValue(e.target.value)}
                    onBlur={() => commitInlineRename(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitInlineRename(tab.id);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingTabId(null);
                      }
                    }}
                    className="w-24 rounded bg-surface px-1 py-0.5 text-xs font-semibold text-ink outline-none ring-1 ring-brand"
                  />
                ) : (
                  <span className="truncate font-semibold">{tab.title}</span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingClose({
                      kind: "tab",
                      tabId: tab.id,
                      title: tab.title,
                      paneCount: collectPaneIds(tab.root).length,
                    });
                  }}
                  className="ml-auto rounded-full p-0.5 text-ink-muted hover:bg-surface hover:text-ink"
                  title={t("terminal.closeTab")}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setSplitTarget(null);
              setHostPickerOpen(true);
            }}
            className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-xs font-medium text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
            title={t("terminal.newTabTitle")}
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("terminal.newTab")}</span>
          </button>
        </div>

        {/* Workspace Controls (desktop/tablet only; mobile uses top header pill) */}
        <div className="hidden shrink-0 items-center gap-1.5 md:flex">
          <div
            ref={fontControlsRef}
            className="flex shrink-0 items-center rounded-full border border-line bg-surface p-0.5 shadow-sm"
          >
            <button
              type="button"
              tabIndex={-1}
              data-font-action="dec"
              disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (Date.now() < suppressedFontClickUntilRef.current) return;
                setFontSize(fontSize - 1);
              }}
              title={t("terminal.decFont")}
              aria-label={t("terminal.decFontAria")}
              className="portus-vkb-key rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent"
            >
              A-
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-font-action="reset"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (Date.now() < suppressedFontClickUntilRef.current) return;
                setFontSize(DEFAULT_TERMINAL_FONT_SIZE);
              }}
              title={t("terminal.resetFont", {
                size: DEFAULT_TERMINAL_FONT_SIZE,
              })}
              aria-label={t("terminal.resetFontAria")}
              className="portus-vkb-key tabular-nums rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-muted transition hover:bg-surface-hover hover:text-ink"
            >
              {fontSize}px
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-font-action="inc"
              disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (Date.now() < suppressedFontClickUntilRef.current) return;
                setFontSize(fontSize + 1);
              }}
              title={t("terminal.incFont")}
              aria-label={t("terminal.incFontAria")}
              className="portus-vkb-key rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent"
            >
              A+
            </button>
          </div>

          {/* Cursor Style quick-cycle button (desktop/tablet) */}
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={cycleCursorStyle}
            title={`${t("settings.cursorStyle")}: ${cursorLabel}`}
            aria-label={`${t("settings.cursorStyle")}: ${cursorLabel}`}
            className="hidden h-7 min-w-[28px] items-center justify-center rounded-full border border-line bg-surface px-2 font-mono text-xs font-bold text-brand-text shadow-sm transition hover:bg-surface-hover sm:inline-flex"
          >
            {CURSOR_STYLE_GLYPH[cursorStyle]}
          </button>

          {activeTab && (
            <>
              <button
                type="button"
                onClick={() =>
                  handleOpenSplitPicker(
                    activeTab.id,
                    activeTab.focusedPaneId,
                    "horizontal"
                  )
                }
                title={t("terminal.splitRight")}
                className="hidden rounded-full p-1.5 text-ink-secondary hover:bg-surface-hover hover:text-ink sm:inline-flex"
              >
                <SplitSquareHorizontal className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  handleOpenSplitPicker(
                    activeTab.id,
                    activeTab.focusedPaneId,
                    "vertical"
                  )
                }
                title={t("terminal.splitDown")}
                className="hidden rounded-full p-1.5 text-ink-secondary hover:bg-surface-hover hover:text-ink sm:inline-flex"
              >
                <SplitSquareVertical className="h-4 w-4" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setBroadcastEnabled(!broadcastEnabled)}
            title={t("terminal.broadcastTitle")}
            className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
              broadcastEnabled
                ? "bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/40 dark:text-amber-300"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("terminal.broadcast")}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowVkbOverride(!showVirtualKeyboard)}
            title={t("terminal.toggleVkb")}
            className={`hidden rounded-full p-1.5 transition md:inline-flex ${
              showVirtualKeyboard
                ? "bg-brand-soft text-brand-text"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Keyboard className="h-4 w-4" />
          </button>
        </div>
      </div>

      <BroadcastBar />

      {/* Active Split-Pane Canvas */}
      <div className="relative min-h-0 flex-1 p-2">
        {tabs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-surface/60 p-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-soft text-brand-text">
              <TerminalSquare className="h-7 w-7" />
            </div>
            <h3 className="mt-4 text-base font-bold text-ink">
              {t("terminal.noActiveSessions")}
            </h3>
            <p className="mt-1 max-w-sm text-xs text-ink-secondary">
              {canUseLocalTerminal
                ? t("terminal.emptyDesktop")
                : t("terminal.emptyRemoteOnly")}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2.5">
              {canUseLocalTerminal && (
                <button
                  type="button"
                  onClick={() => void openLocalTerminal()}
                  className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  {t("nav.localTerminal")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setHostPickerOpen(true)}
                className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition ${
                  canUseLocalTerminal
                    ? "border border-line-strong bg-surface text-ink hover:bg-surface-hover"
                    : "bg-brand text-white shadow-sm hover:bg-brand-hover"
                }`}
              >
                <Server className="h-3.5 w-3.5" />
                {t("terminal.pickHost")}
              </button>
            </div>
          </div>
        ) : (
          tabs.map((tab) => (
            <div
              key={tab.id}
              className={`h-full w-full ${
                tab.id === activeTab?.id ? "block" : "hidden"
              }`}
            >
              <SplitPaneTree
                tabId={tab.id}
                node={tab.root}
                focusedPaneId={tab.focusedPaneId}
                stickyCtrl={stickyCtrl}
                stickyAlt={stickyAlt}
                onConsumeModifiers={() => {
                  setStickyCtrl(false);
                  setStickyAlt(false);
                }}
                onFocusPane={(paneId) => focusPane(tab.id, paneId)}
                onClosePane={(paneId) => {
                  const sid = findSessionIdForPane(tab.root, paneId);
                  const paneTitle =
                    (sid && sessions[sid]?.title) || tab.title;
                  setPendingClose({
                    kind: "pane",
                    tabId: tab.id,
                    paneId,
                    title: paneTitle,
                  });
                }}
                onUpdateRatio={(splitId, ratio) =>
                  updateSplitRatio(tab.id, splitId, ratio)
                }
              />
            </div>
          ))
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingClose)}
        title={
          pendingClose?.kind === "tab"
            ? t("terminal.closeTabConfirmTitle")
            : t("terminal.closePaneConfirmTitle")
        }
        message={
          pendingClose?.kind === "tab"
            ? t("terminal.closeTabConfirmMsg", {
                title: pendingClose.title,
                count: pendingClose.paneCount,
              })
            : pendingClose
              ? t("terminal.closePaneConfirmMsg", {
                  title: pendingClose.title,
                })
              : ""
        }
        confirmLabel={t("terminal.closeConfirmBtn")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={closingTarget}
        onConfirm={handleConfirmClose}
        onCancel={() => {
          if (!closingTarget) setPendingClose(null);
        }}
      />

      <VirtualKeyboardBar
        visible={showVirtualKeyboard && tabs.length > 0}
        keyboardOpen={keyboardOpen}
        activeSessionId={focusedSessionId}
        stickyCtrl={stickyCtrl}
        stickyAlt={stickyAlt}
        onToggleCtrl={() => setStickyCtrl((v) => !v)}
        onToggleAlt={() => setStickyAlt((v) => !v)}
        onConsumeModifiers={() => {
          setStickyCtrl(false);
          setStickyAlt(false);
        }}
        onRefocusTerminal={() => {
          window.dispatchEvent(
            new CustomEvent("portus:focus-terminal", {
              detail: { sessionId: focusedSessionId },
            })
          );
        }}
        onDismissKeyboard={() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }}
      />

      {/* Mobile Long-Press Tab Rename Modal */}
      {renameModalTab && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65"
          onClick={() => setRenameModalTab(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              renameTab(renameModalTab.id, modalRenameValue);
              setRenameModalTab(null);
            }}
            onClick={(e) => e.stopPropagation()}
            className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
          >
            <h3 className="text-sm font-semibold text-ink">
              {t("terminal.renameTabTitle")}
            </h3>
            <input
              type="text"
              autoFocus
              value={modalRenameValue}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setModalRenameValue(e.target.value)}
              placeholder={t("terminal.renameTabPlaceholder")}
              className="mt-3 w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-sm text-ink outline-none focus:border-brand"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameModalTab(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={!modalRenameValue.trim()}
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:opacity-50"
              >
                {t("common.save")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quick Host / Local Shell Picker Modal for New Tab or Split */}
      {hostPickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm dark:bg-black/70"
          onClick={() => {
            setHostPickerOpen(false);
            setSplitTarget(null);
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-surface shadow-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="text-sm font-bold text-ink">
                {splitTarget
                  ? t("terminal.splitPaneTitle", {
                      dir:
                        splitTarget.direction === "horizontal"
                          ? t("terminal.dirRight")
                          : t("terminal.dirBottom"),
                    })
                  : t("terminal.openSession")}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setHostPickerOpen(false);
                  setSplitTarget(null);
                }}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 space-y-2 overflow-y-auto p-3">
              {canUseLocalTerminal && (
                <button
                  type="button"
                  onClick={() => void handlePickLocal()}
                  className="flex w-full items-center gap-3 rounded-xl border border-brand/30 bg-brand-soft px-3.5 py-2.5 text-left transition hover:opacity-90"
                >
                  <Terminal className="h-4 w-4 text-brand-text" />
                  <div>
                    <div className="text-xs font-semibold text-brand-text">
                      {t("terminal.localPtyTitle")}
                    </div>
                    <div className="text-[11px] text-ink-secondary">
                      {t("terminal.localPtyDesc")}
                    </div>
                  </div>
                </button>
              )}

              {hosts.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => void handlePickHost(h.id)}
                  className="flex w-full items-center justify-between gap-2.5 rounded-xl border border-line bg-surface-muted/70 px-3.5 py-2.5 text-left transition hover:border-line-strong hover:bg-surface-hover"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <HostIconBadge
                      icon={h.icon}
                      seed={h.id || h.name}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-ink">
                        {h.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-ink-secondary">
                        {h.username}@{h.hostname}:{h.port}
                      </div>
                    </div>
                  </div>
                  <span className="ml-2 shrink-0 rounded-full bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-ink-secondary">
                    {h.protocol}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
