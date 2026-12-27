import type { ActiveSection } from "../types/index.ts";

export const EXIT_DOUBLE_BACK_WINDOW_MS = 2000;

export const MORE_SUB_SECTIONS: ReadonlySet<ActiveSection> = new Set<ActiveSection>([
  "keychain",
  "tunnels",
  "settings",
  "admin",
]);

export type MobileBackOutcome =
  | { action: "dismiss_overlay" }
  | { action: "navigate"; section: ActiveSection; resetExitPrompt: true }
  | { action: "warn_exit"; lastBackAt: number }
  | { action: "exit" };

interface OverlayEntry {
  id: number;
  dismiss: () => void;
}

let nextOverlayId = 1;
const overlayStack: OverlayEntry[] = [];

export function pushBackOverlay(dismiss: () => void): number {
  const id = nextOverlayId++;
  overlayStack.push({ id, dismiss });
  return id;
}

export function popBackOverlay(id: number): void {
  const idx = overlayStack.findIndex((entry) => entry.id === id);
  if (idx !== -1) {
    overlayStack.splice(idx, 1);
  }
}

export function hasBackOverlays(): boolean {
  return overlayStack.length > 0;
}

export function dismissTopBackOverlay(): boolean {
  const top = overlayStack.pop();
  if (!top) return false;
  top.dismiss();
  return true;
}

export function clearBackOverlaysForTest(): void {
  overlayStack.length = 0;
}

export function decideMobileBackAction(params: {
  hasOverlay: boolean;
  unlocked: boolean;
  activeSection: ActiveSection;
  lastHostsBackAt: number;
  nowMs: number;
  exitWindowMs?: number;
}): MobileBackOutcome {
  const {
    hasOverlay,
    unlocked,
    activeSection,
    lastHostsBackAt,
    nowMs,
    exitWindowMs = EXIT_DOUBLE_BACK_WINDOW_MS,
  } = params;

  if (hasOverlay) {
    return { action: "dismiss_overlay" };
  }

  if (unlocked && MORE_SUB_SECTIONS.has(activeSection)) {
    return { action: "navigate", section: "more", resetExitPrompt: true };
  }

  if (unlocked && activeSection !== "hosts") {
    return { action: "navigate", section: "hosts", resetExitPrompt: true };
  }

  if (
    lastHostsBackAt > 0 &&
    nowMs - lastHostsBackAt <= exitWindowMs &&
    nowMs >= lastHostsBackAt
  ) {
    return { action: "exit" };
  }

  return { action: "warn_exit", lastBackAt: nowMs };
}
