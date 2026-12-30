import type {
  SplitDirection,
  SplitPaneNode,
  TerminalSessionMeta,
  TerminalTab,
} from "../types";

export function collectSessionIds(node: SplitPaneNode): string[] {
  if (node.type === "leaf") return [node.sessionId];
  return [
    ...collectSessionIds(node.first),
    ...collectSessionIds(node.second),
  ];
}

export function collectPaneIds(node: SplitPaneNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return [...collectPaneIds(node.first), ...collectPaneIds(node.second)];
}

export function findPaneIdBySessionId(
  node: SplitPaneNode,
  sessionId: string
): string | null {
  if (node.type === "leaf") {
    return node.sessionId === sessionId ? node.paneId : null;
  }
  return (
    findPaneIdBySessionId(node.first, sessionId) ??
    findPaneIdBySessionId(node.second, sessionId)
  );
}

export function splitLeafInTree(
  node: SplitPaneNode,
  targetPaneId: string,
  direction: SplitDirection,
  splitId: string,
  newPaneId: string,
  newSessionId: string
): SplitPaneNode {
  if (node.type === "leaf") {
    if (node.paneId !== targetPaneId) return node;
    return {
      type: "split",
      id: splitId,
      direction,
      ratio: 0.5,
      first: node,
      second: {
        type: "leaf",
        paneId: newPaneId,
        sessionId: newSessionId,
      },
    };
  }
  return {
    ...node,
    first: splitLeafInTree(
      node.first,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newSessionId
    ),
    second: splitLeafInTree(
      node.second,
      targetPaneId,
      direction,
      splitId,
      newPaneId,
      newSessionId
    ),
  };
}

export function updateRatioInTree(
  node: SplitPaneNode,
  splitId: string,
  ratio: number
): SplitPaneNode {
  if (node.type === "leaf") return node;
  const clamped = Math.min(0.85, Math.max(0.15, ratio));
  if (node.id === splitId) {
    return { ...node, ratio: clamped };
  }
  return {
    ...node,
    first: updateRatioInTree(node.first, splitId, clamped),
    second: updateRatioInTree(node.second, splitId, clamped),
  };
}

export function removePaneFromTree(
  node: SplitPaneNode,
  targetPaneId: string
): { node: SplitPaneNode | null; removedSessionId?: string } {
  if (node.type === "leaf") {
    if (node.paneId === targetPaneId) {
      return { node: null, removedSessionId: node.sessionId };
    }
    return { node };
  }
  const leftRes = removePaneFromTree(node.first, targetPaneId);
  if (leftRes.removedSessionId) {
    return {
      node: leftRes.node ? { ...node, first: leftRes.node } : node.second,
      removedSessionId: leftRes.removedSessionId,
    };
  }
  const rightRes = removePaneFromTree(node.second, targetPaneId);
  if (rightRes.removedSessionId) {
    return {
      node: rightRes.node ? { ...node, second: rightRes.node } : node.first,
      removedSessionId: rightRes.removedSessionId,
    };
  }
  return { node };
}

export interface WorkspaceRemovalResult {
  changed: boolean;
  tabs: TerminalTab[];
  activeTabId: string | null;
  sessions: Record<string, TerminalSessionMeta>;
  broadcastSessionIds: string[];
}

export function removeSessionFromWorkspaceState(
  tabs: TerminalTab[],
  activeTabId: string | null,
  sessions: Record<string, TerminalSessionMeta>,
  broadcastSessionIds: string[],
  sessionId: string
): WorkspaceRemovalResult {
  const hasSessionRecord = Object.prototype.hasOwnProperty.call(
    sessions,
    sessionId
  );
  const inBroadcast = broadcastSessionIds.includes(sessionId);

  let tabsChanged = false;
  let nextTabs = tabs;
  let nextActiveTabId = activeTabId;

  const updatedTabs: TerminalTab[] = [];
  for (const tab of tabs) {
    const paneId = findPaneIdBySessionId(tab.root, sessionId);
    if (!paneId) {
      updatedTabs.push(tab);
      continue;
    }
    tabsChanged = true;
    const { node: nextRoot } = removePaneFromTree(tab.root, paneId);
    if (!nextRoot) {
      continue;
    }
    const remainingPaneIds = collectPaneIds(nextRoot);
    const nextFocused = remainingPaneIds.includes(tab.focusedPaneId)
      ? tab.focusedPaneId
      : remainingPaneIds[0];
    updatedTabs.push({
      ...tab,
      root: nextRoot,
      focusedPaneId: nextFocused,
    });
  }

  if (tabsChanged) {
    nextTabs = updatedTabs;
    if (
      nextActiveTabId &&
      !nextTabs.some((t) => t.id === nextActiveTabId)
    ) {
      nextActiveTabId = nextTabs[nextTabs.length - 1]?.id ?? null;
    }
  }

  if (!tabsChanged && !hasSessionRecord && !inBroadcast) {
    return {
      changed: false,
      tabs,
      activeTabId,
      sessions,
      broadcastSessionIds,
    };
  }

  const nextSessions = hasSessionRecord ? { ...sessions } : sessions;
  if (hasSessionRecord) {
    delete nextSessions[sessionId];
  }
  const nextBroadcastIds = inBroadcast
    ? broadcastSessionIds.filter((id) => id !== sessionId)
    : broadcastSessionIds;

  return {
    changed: true,
    tabs: nextTabs,
    activeTabId: nextActiveTabId,
    sessions: nextSessions,
    broadcastSessionIds: nextBroadcastIds,
  };
}

export function renameTabInList(
  tabs: TerminalTab[],
  tabId: string,
  rawTitle: string
): TerminalTab[] {
  const trimmed = rawTitle.trim();
  if (!trimmed) return tabs;
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId || tab.title === trimmed) return tab;
    changed = true;
    return { ...tab, title: trimmed };
  });
  return changed ? next : tabs;
}
