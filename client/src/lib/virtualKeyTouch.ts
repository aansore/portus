export type ArrowDirection = "up" | "down" | "left" | "right";

export const VIRTUAL_KEY_SEQUENCES: Record<string, string> = {
  Esc: "\x1b",
  Tab: "\t",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  "↑": "\x1b[A",
  "↓": "\x1b[B",
  "→": "\x1b[C",
  "←": "\x1b[D",
  Home: "\x1b[H",
  End: "\x1b[F",
  PgUp: "\x1b[5~",
  PgDn: "\x1b[6~",
  Enter: "\r",
  "^C": "\x03",
  "^D": "\x04",
  "^Z": "\x1a",
  "^L": "\x0c",
};

const ARROW_KEY_MAP = new Map<string, { direction: ArrowDirection; ariaLabel: string }>([
  ["Up", { direction: "up", ariaLabel: "Up Arrow" }],
  ["↑", { direction: "up", ariaLabel: "Up Arrow" }],
  ["Down", { direction: "down", ariaLabel: "Down Arrow" }],
  ["↓", { direction: "down", ariaLabel: "Down Arrow" }],
  ["Left", { direction: "left", ariaLabel: "Left Arrow" }],
  ["←", { direction: "left", ariaLabel: "Left Arrow" }],
  ["Right", { direction: "right", ariaLabel: "Right Arrow" }],
  ["→", { direction: "right", ariaLabel: "Right Arrow" }],
]);

export function getArrowDirection(label: string): ArrowDirection | null {
  return ARROW_KEY_MAP.get(label)?.direction ?? null;
}

export function getVirtualKeyAriaLabel(label: string): string {
  return ARROW_KEY_MAP.get(label)?.ariaLabel ?? label;
}

export interface TimerLike {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

const DEFAULT_TIMERS: TimerLike = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (handle) =>
    globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface VirtualKeyTouchControllerOptions {
  initialDelayMs?: number;
  repeatIntervalMs?: number;
  dragThresholdPx?: number;
  timers?: TimerLike;
  onSendKey: (label: string, applyStickyModifiers: boolean) => void;
  onTapKey: (label: string) => void;
  onPressedChange?: (label: string | null) => void;
}

interface ActiveTouchState {
  identifier: number;
  label: string;
  startX: number;
  startY: number;
  startScrollLeft: number;
  isDragging: boolean;
  didRepeat: boolean;
  delayTimer: unknown | null;
  intervalTimer: unknown | null;
}

export class VirtualKeyTouchController {
  private readonly initialDelayMs: number;
  private readonly repeatIntervalMs: number;
  private readonly dragThresholdPx: number;
  private readonly timers: TimerLike;
  private readonly onSendKey: (label: string, applyStickyModifiers: boolean) => void;
  private readonly onTapKey: (label: string) => void;
  private readonly onPressedChange?: (label: string | null) => void;
  private active: ActiveTouchState | null = null;

  constructor(options: VirtualKeyTouchControllerOptions) {
    this.initialDelayMs = options.initialDelayMs ?? 380;
    this.repeatIntervalMs = options.repeatIntervalMs ?? 65;
    this.dragThresholdPx = options.dragThresholdPx ?? 8;
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.onSendKey = options.onSendKey;
    this.onTapKey = options.onTapKey;
    this.onPressedChange = options.onPressedChange;
  }

  private clearTimers(state: ActiveTouchState): void {
    if (state.delayTimer !== null) {
      this.timers.clearTimeout(state.delayTimer);
      state.delayTimer = null;
    }
    if (state.intervalTimer !== null) {
      this.timers.clearInterval(state.intervalTimer);
      state.intervalTimer = null;
    }
  }

  handleTouchStart(params: {
    identifier: number;
    label: string;
    clientX: number;
    clientY: number;
    scrollLeft: number;
    repeatable: boolean;
  }): void {
    this.cancel();

    const state: ActiveTouchState = {
      identifier: params.identifier,
      label: params.label,
      startX: params.clientX,
      startY: params.clientY,
      startScrollLeft: params.scrollLeft,
      isDragging: false,
      didRepeat: false,
      delayTimer: null,
      intervalTimer: null,
    };
    this.active = state;
    this.onPressedChange?.(params.label);

    if (params.repeatable) {
      state.delayTimer = this.timers.setTimeout(() => {
        state.delayTimer = null;
        if (this.active !== state || state.isDragging) return;
        state.didRepeat = true;
        this.onSendKey(state.label, true);
        state.intervalTimer = this.timers.setInterval(() => {
          if (this.active !== state || state.isDragging) return;
          this.onSendKey(state.label, false);
        }, this.repeatIntervalMs);
      }, this.initialDelayMs);
    }
  }

  handleTouchMove(params: {
    identifier: number;
    clientX: number;
    clientY: number;
  }): { scrollLeft: number } | null {
    const state = this.active;
    if (!state || state.identifier !== params.identifier) return null;

    const dx = params.clientX - state.startX;
    const dy = params.clientY - state.startY;
    if (!state.isDragging && Math.hypot(dx, dy) > this.dragThresholdPx) {
      state.isDragging = true;
      this.clearTimers(state);
      this.onPressedChange?.(null);
    }
    if (state.isDragging) {
      return { scrollLeft: Math.max(0, state.startScrollLeft - dx) };
    }
    return null;
  }

  handleTouchEnd(params: { identifier: number; cancelled?: boolean }): boolean {
    const state = this.active;
    if (!state || state.identifier !== params.identifier) return false;

    this.clearTimers(state);
    this.active = null;
    this.onPressedChange?.(null);

    if (!params.cancelled && !state.isDragging && !state.didRepeat) {
      this.onTapKey(state.label);
    }
    return true;
  }

  isDragging(): boolean {
    return Boolean(this.active?.isDragging);
  }

  cancel(): void {
    const state = this.active;
    if (!state) return;
    this.clearTimers(state);
    this.active = null;
    this.onPressedChange?.(null);
  }

  dispose(): void {
    this.cancel();
  }
}

export function reorderVirtualKeys(
  keys: string[],
  fromIndex: number,
  toIndex: number
): string[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= keys.length ||
    toIndex >= keys.length ||
    fromIndex === toIndex
  ) {
    return keys;
  }
  const next = keys.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export interface RectLike {
  left: number;
  top: number;
}

export function computeFlipDeltas(
  prev: ReadonlyMap<string, RectLike>,
  next: ReadonlyMap<string, RectLike>
): Map<string, { dx: number; dy: number }> {
  const deltas = new Map<string, { dx: number; dy: number }>();
  for (const [key, nextRect] of next.entries()) {
    const prevRect = prev.get(key);
    if (!prevRect) continue;
    const dx = prevRect.left - nextRect.left;
    const dy = prevRect.top - nextRect.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      deltas.set(key, { dx, dy });
    }
  }
  return deltas;
}

export interface DragSlotRect {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ResolveDragTargetParams {
  slots: DragSlotRect[];
  pointerX: number;
  pointerY: number;
  currentIndex: number;
  lastSwappedFromIndex: number | null;
  lastSwapTimeMs: number;
  nowMs: number;
  reverseCooldownMs?: number;
}

export function resolveDragTargetIndex(
  params: ResolveDragTargetParams
): number | null {
  const {
    slots,
    pointerX,
    pointerY,
    currentIndex,
    lastSwappedFromIndex,
    lastSwapTimeMs,
    nowMs,
    reverseCooldownMs = 200,
  } = params;

  const currentSlot = slots.find((s) => s.index === currentIndex);
  if (!currentSlot) return null;

  const tol = 3;
  const hit = slots.find(
    (s) =>
      pointerX >= s.left - tol &&
      pointerX <= s.left + s.width + tol &&
      pointerY >= s.top - tol &&
      pointerY <= s.top + s.height + tol
  );

  if (!hit || hit.index === currentIndex) return null;

  if (
    lastSwappedFromIndex !== null &&
    hit.index === lastSwappedFromIndex &&
    nowMs - lastSwapTimeMs < reverseCooldownMs
  ) {
    return null;
  }

  const sameRow =
    Math.abs(hit.top - currentSlot.top) <
    Math.min(hit.height, currentSlot.height) * 0.5;

  if (sameRow) {
    const centerX = hit.left + hit.width * 0.5;
    if (hit.index > currentIndex) {
      if (pointerX < centerX) return null;
    } else if (pointerX > centerX) {
      return null;
    }
  } else if (hit.top > currentSlot.top) {
    if (pointerY < hit.top + hit.height * 0.25) return null;
  } else if (pointerY > hit.top + hit.height * 0.75) {
    return null;
  }

  return hit.index;
}

