import React, { useEffect, useMemo, useRef, useState } from "react";
import {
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
import { isTauriRuntime } from "../lib/tauri";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  usePortusStore,
} from "../store/usePortusStore";
import type { SplitDirection, SplitPaneNode } from "../types";
import { BroadcastBar } from "./BroadcastBar";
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
  const platform = usePortusStore((s) => s.platform);
  const fontSize = usePortusStore((s) => s.settings.fontSize);
  const setFontSize = usePortusStore((s) => s.setFontSize);
  const broadcastEnabled = usePortusStore((s) => s.broadcastEnabled);
  const setBroadcastEnabled = usePortusStore((s) => s.setBroadcastEnabled);
  const setActiveTab = usePortusStore((s) => s.setActiveTab);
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
  const fontControlsRef = useRef<HTMLDivElement>(null);
  const suppressedFontClickUntilRef = useRef(0);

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
  const showVirtualKeyboard =
    (keyboardOpen && Boolean(isMobileViewport)) ||
    (showVkbOverride ?? Boolean(isMobileViewport));

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId]
  );

  const focusedSessionId = useMemo(() => {
    if (!activeTab) return null;
    return findSessionIdForPane(activeTab.root, activeTab.focusedPaneId);
  }, [activeTab]);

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

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0b0e14]">
      {/* Tab Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#0e131d] px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-2">
          {tabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`group flex h-8 max-w-[190px] shrink-0 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-xs transition ${
                  active
                    ? "border-slate-700 bg-[#161c2c] text-slate-100"
                    : "border-transparent text-slate-400 hover:bg-[#141b29] hover:text-slate-200"
                }`}
              >
                <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                <span className="truncate font-medium">{tab.title}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeTab(tab.id);
                  }}
                  className="ml-auto rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200"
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
            className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-slate-400 transition hover:bg-[#161c2c] hover:text-slate-100"
            title={t("terminal.newTabTitle")}
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("terminal.newTab")}</span>
          </button>
        </div>

        {/* Workspace Controls */}
        <div className="flex shrink-0 items-center gap-1">
          <div
            ref={fontControlsRef}
            className="flex shrink-0 items-center rounded-md border border-slate-800 bg-[#111622] p-0.5"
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
              className="portus-vkb-key rounded px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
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
              className="portus-vkb-key tabular-nums rounded px-1.5 py-0.5 font-mono text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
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
              className="portus-vkb-key rounded px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
            >
              A+
            </button>
          </div>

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
                className="hidden rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 sm:inline-flex"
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
                className="hidden rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 sm:inline-flex"
              >
                <SplitSquareVertical className="h-4 w-4" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setBroadcastEnabled(!broadcastEnabled)}
            title={t("terminal.broadcastTitle")}
            className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
              broadcastEnabled
                ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("terminal.broadcast")}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowVkbOverride(!showVirtualKeyboard)}
            title={t("terminal.toggleVkb")}
            className={`rounded-md p-1.5 transition ${
              showVirtualKeyboard
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            <Keyboard className="h-4 w-4" />
          </button>
        </div>
      </div>

      <BroadcastBar />

      {/* Active Split-Pane Canvas */}
      <div className="relative min-h-0 flex-1 p-1.5">
        {tabs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#111622]/40 p-6 text-center">
            <TerminalSquare className="h-10 w-10 text-slate-600" />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">
              {t("terminal.noActiveSessions")}
            </h3>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              {canUseLocalTerminal
                ? t("terminal.emptyDesktop")
                : t("terminal.emptyRemoteOnly")}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2.5">
              {canUseLocalTerminal && (
                <button
                  type="button"
                  onClick={() => void openLocalTerminal()}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  {t("nav.localTerminal")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setHostPickerOpen(true)}
                className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                  canUseLocalTerminal
                    ? "border border-slate-700 bg-[#161c2c] font-medium text-slate-200 hover:bg-[#1d2538]"
                    : "bg-sky-600 text-white hover:bg-sky-500"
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
                onSplitPane={(paneId, dir) =>
                  handleOpenSplitPicker(tab.id, paneId, dir)
                }
                onClosePane={(paneId) => void closePane(tab.id, paneId)}
                onUpdateRatio={(splitId, ratio) =>
                  updateSplitRatio(tab.id, splitId, ratio)
                }
              />
            </div>
          ))
        )}
      </div>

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

      {/* Quick Host / Local Shell Picker Modal for New Tab or Split */}
      {hostPickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => {
            setHostPickerOpen(false);
            setSplitTarget(null);
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-xl border border-slate-700/70 bg-[#111622] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <h3 className="text-sm font-semibold text-slate-100">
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
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 space-y-1.5 overflow-y-auto p-3">
              {canUseLocalTerminal && (
                <button
                  type="button"
                  onClick={() => void handlePickLocal()}
                  className="flex w-full items-center gap-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2.5 text-left transition hover:bg-sky-500/20"
                >
                  <Terminal className="h-4 w-4 text-sky-400" />
                  <div>
                    <div className="text-xs font-semibold text-sky-200">
                      {t("terminal.localPtyTitle")}
                    </div>
                    <div className="text-[11px] text-sky-300/70">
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
                  className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2.5 text-left transition hover:border-slate-700 hover:bg-[#161c2c]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-slate-100">
                      {h.name}
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-400">
                      {h.username}@{h.hostname}:{h.port}
                    </div>
                  </div>
                  <span className="ml-2 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-300">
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
