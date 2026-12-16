export interface RepeatableKeyEventLike {
  type?: string;
  key: string;
  code: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface KeyRepeatTimerApi {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
  setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval: (id: ReturnType<typeof setInterval>) => void;
  now: () => number;
}

export interface KeyRepeatControllerOptions {
  isMac?: boolean;
  initialDelayMs?: number;
  repeatIntervalMs?: number;
  dataCorrelationWindowMs?: number;
  canContinue?: () => boolean;
  onRepeat: (payload: string) => void;
  timers?: Partial<KeyRepeatTimerApi>;
}

const REPEATABLE_NAMED_KEYS = new Set<string>([
  "Backspace",
  "Delete",
  "Enter",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

const DEFAULT_FALLBACK_SEQUENCES: Record<string, string> = {
  Backspace: "\x7f",
  Delete: "\x1b[3~",
  Enter: "\r",
  Tab: "\t",
  ArrowUp: "\x1b[A",
  ArrowDown: "\x1b[B",
  ArrowRight: "\x1b[C",
  ArrowLeft: "\x1b[D",
  PageUp: "\x1b[5~",
  PageDown: "\x1b[6~",
  Home: "\x1b[H",
  End: "\x1b[F",
};

interface ActiveHoldState {
  code: string;
  shiftKey: boolean;
  keyDownAt: number;
  fallbackPayload: string | null;
  emittedPayload: string | null;
  nativeRepeatSeen: boolean;
  delayTimer: ReturnType<typeof setTimeout> | null;
  intervalTimer: ReturnType<typeof setInterval> | null;
}

export function detectMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.platform || "";
  const ua = navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform) || /mac os x/i.test(ua);
}

export function isRepeatableKeyEvent(ev: RepeatableKeyEventLike): boolean {
  if (
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.key === "Process" ||
    ev.key === "Dead" ||
    ev.key === "Unidentified"
  ) {
    return false;
  }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) {
    return false;
  }
  if (ev.key.length === 1) {
    return true;
  }
  return REPEATABLE_NAMED_KEYS.has(ev.key);
}

/**
 * Provides cross-platform long-press key repeat in xterm.js when the host OS or
 * WebView suppresses native `keydown` repeat events (for example, macOS Cocoa
 * `ApplePressAndHoldEnabled` in desktop WKWebView or web browsers).
 *
 * When native `ev.repeat === true` arrives (Windows, Linux, or macOS with press-and-hold
 * disabled), the controller immediately yields to the native OS repeat stream to
 * guarantee zero duplicate characters.
 */
export class TerminalKeyRepeatController {
  private readonly initialDelayMs: number;
  private readonly repeatIntervalMs: number;
  private readonly dataCorrelationWindowMs: number;
  private readonly canContinue?: () => boolean;
  private readonly onRepeat: (payload: string) => void;
  private readonly timers: KeyRepeatTimerApi;

  private composing = false;
  private disposed = false;
  private activeHold: ActiveHoldState | null = null;

  constructor(options: KeyRepeatControllerOptions) {
    const isMac = options.isMac ?? detectMacPlatform();
    this.initialDelayMs = options.initialDelayMs ?? (isMac ? 420 : 580);
    this.repeatIntervalMs = options.repeatIntervalMs ?? 38;
    this.dataCorrelationWindowMs = options.dataCorrelationWindowMs ?? 80;
    this.canContinue = options.canContinue;
    this.onRepeat = options.onRepeat;
    this.timers = {
      setTimeout: options.timers?.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms)),
      clearTimeout: options.timers?.clearTimeout ?? ((id) => globalThis.clearTimeout(id)),
      setInterval: options.timers?.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms)),
      clearInterval: options.timers?.clearInterval ?? ((id) => globalThis.clearInterval(id)),
      now: options.timers?.now ?? (() => Date.now()),
    };
  }

  handleKeyDown(ev: RepeatableKeyEventLike): void {
    if (this.disposed) return;

    if (
      this.composing ||
      ev.isComposing ||
      ev.keyCode === 229 ||
      ev.key === "Process"
    ) {
      this.cancel();
      return;
    }

    if (ev.repeat) {
      if (this.activeHold && this.activeHold.code === ev.code) {
        this.clearHoldTimers(this.activeHold);
        this.activeHold.nativeRepeatSeen = true;
      } else {
        this.cancel();
      }
      return;
    }

    if (!isRepeatableKeyEvent(ev)) {
      // Shift/CapsLock adjustments shouldn't kill an unrelated hold, but any other
      // non-repeatable key (Ctrl shortcuts, Escape, etc.) should cancel immediately.
      if (ev.key !== "Shift" && ev.key !== "CapsLock") {
        this.cancel();
      }
      return;
    }

    this.cancel();

    const fallbackPayload =
      ev.key.length === 1
        ? ev.key
        : (DEFAULT_FALLBACK_SEQUENCES[ev.key] ?? null);

    const hold: ActiveHoldState = {
      code: ev.code,
      shiftKey: Boolean(ev.shiftKey),
      keyDownAt: this.timers.now(),
      fallbackPayload,
      emittedPayload: null,
      nativeRepeatSeen: false,
      delayTimer: null,
      intervalTimer: null,
    };
    this.activeHold = hold;

    hold.delayTimer = this.timers.setTimeout(() => {
      hold.delayTimer = null;
      if (!this.canEmitForHold(hold)) {
        if (this.activeHold === hold) {
          this.cancel();
        }
        return;
      }

      const emitTick = () => {
        if (!this.canEmitForHold(hold)) {
          if (this.activeHold === hold) {
            this.cancel();
          }
          return;
        }
        const payload = hold.emittedPayload ?? hold.fallbackPayload;
        if (!payload) {
          this.cancel();
          return;
        }
        this.onRepeat(payload);
      };

      emitTick();
      if (this.activeHold === hold && !hold.nativeRepeatSeen) {
        hold.intervalTimer = this.timers.setInterval(
          emitTick,
          this.repeatIntervalMs
        );
      }
    }, this.initialDelayMs);
  }

  noteTerminalData(raw: string): void {
    const hold = this.activeHold;
    if (!hold || hold.emittedPayload !== null || this.composing || this.disposed) {
      return;
    }
    if (!raw || raw.length > 8) {
      return;
    }
    if (this.timers.now() - hold.keyDownAt <= this.dataCorrelationWindowMs) {
      hold.emittedPayload = raw;
    }
  }

  handleKeyUp(ev: Pick<RepeatableKeyEventLike, "key" | "code">): void {
    const hold = this.activeHold;
    if (!hold) return;

    if (
      hold.code === ev.code ||
      (hold.shiftKey &&
        (ev.key === "Shift" ||
          ev.code === "ShiftLeft" ||
          ev.code === "ShiftRight"))
    ) {
      this.cancel();
    }
  }

  handleCompositionStart(): void {
    this.composing = true;
    this.cancel();
  }

  handleCompositionEnd(): void {
    this.composing = false;
  }

  cancel(): void {
    if (!this.activeHold) return;
    this.clearHoldTimers(this.activeHold);
    this.activeHold = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private canEmitForHold(hold: ActiveHoldState): boolean {
    if (
      this.disposed ||
      this.composing ||
      this.activeHold !== hold ||
      hold.nativeRepeatSeen
    ) {
      return false;
    }
    if (this.canContinue && !this.canContinue()) {
      return false;
    }
    return true;
  }

  private clearHoldTimers(hold: ActiveHoldState): void {
    if (hold.delayTimer !== null) {
      this.timers.clearTimeout(hold.delayTimer);
      hold.delayTimer = null;
    }
    if (hold.intervalTimer !== null) {
      this.timers.clearInterval(hold.intervalTimer);
      hold.intervalTimer = null;
    }
  }
}
