import React, { useRef } from "react";
import type { SplitDirection, SplitPaneNode } from "../types";
import { XtermPane } from "./XtermPane";

interface SplitPaneTreeProps {
  tabId: string;
  node: SplitPaneNode;
  focusedPaneId: string;
  stickyCtrl: boolean;
  stickyAlt: boolean;
  onConsumeModifiers: () => void;
  onFocusPane: (paneId: string) => void;
  onSplitPane: (paneId: string, direction: SplitDirection) => void;
  onClosePane: (paneId: string) => void;
  onUpdateRatio: (splitId: string, ratio: number) => void;
}

export const SplitPaneTree: React.FC<SplitPaneTreeProps> = ({
  tabId,
  node,
  focusedPaneId,
  stickyCtrl,
  stickyAlt,
  onConsumeModifiers,
  onFocusPane,
  onSplitPane,
  onClosePane,
  onUpdateRatio,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  if (node.type === "leaf") {
    return (
      <XtermPane
        tabId={tabId}
        paneId={node.paneId}
        sessionId={node.sessionId}
        isFocused={focusedPaneId === node.paneId}
        stickyCtrl={stickyCtrl}
        stickyAlt={stickyAlt}
        onConsumeModifiers={onConsumeModifiers}
        onFocus={() => onFocusPane(node.paneId)}
        onSplitRight={() => onSplitPane(node.paneId, "horizontal")}
        onSplitDown={() => onSplitPane(node.paneId, "vertical")}
        onClose={() => onClosePane(node.paneId)}
      />
    );
  }

  const isHorizontal = node.direction === "horizontal";

  const handleStartDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;

    const onMove = (moveEvent: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const rawRatio = isHorizontal
        ? (moveEvent.clientX - rect.left) / Math.max(1, rect.width)
        : (moveEvent.clientY - rect.top) / Math.max(1, rect.height);
      onUpdateRatio(node.id, rawRatio);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={containerRef}
      className={`flex h-full w-full min-h-0 min-w-0 ${
        isHorizontal ? "flex-row" : "flex-col"
      }`}
    >
      <div
        className="min-h-0 min-w-0 overflow-hidden"
        style={{
          flexBasis: `${node.ratio * 100}%`,
          flexGrow: 0,
          flexShrink: 0,
        }}
      >
        <SplitPaneTree
          tabId={tabId}
          node={node.first}
          focusedPaneId={focusedPaneId}
          stickyCtrl={stickyCtrl}
          stickyAlt={stickyAlt}
          onConsumeModifiers={onConsumeModifiers}
          onFocusPane={onFocusPane}
          onSplitPane={onSplitPane}
          onClosePane={onClosePane}
          onUpdateRatio={onUpdateRatio}
        />
      </div>

      <div
        role="separator"
        aria-orientation={isHorizontal ? "vertical" : "horizontal"}
        onPointerDown={handleStartDrag}
        className={`group flex shrink-0 items-center justify-center bg-transparent transition hover:bg-sky-500/30 ${
          isHorizontal
            ? "w-1.5 cursor-col-resize px-0.5"
            : "h-1.5 cursor-row-resize py-0.5"
        }`}
      >
        <div
          className={`rounded-full bg-slate-700/70 group-hover:bg-sky-400 ${
            isHorizontal ? "h-8 w-0.5" : "h-0.5 w-8"
          }`}
        />
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <SplitPaneTree
          tabId={tabId}
          node={node.second}
          focusedPaneId={focusedPaneId}
          stickyCtrl={stickyCtrl}
          stickyAlt={stickyAlt}
          onConsumeModifiers={onConsumeModifiers}
          onFocusPane={onFocusPane}
          onSplitPane={onSplitPane}
          onClosePane={onClosePane}
          onUpdateRatio={onUpdateRatio}
        />
      </div>
    </div>
  );
};
