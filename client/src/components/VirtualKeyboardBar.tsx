import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  GripVertical,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import {
  createMomentumScroller,
  type MomentumScroller,
  VelocityTracker,
} from "../lib/scrollInertia";
import { terminalWrite } from "../lib/tauri";
import {
  computeFlipDeltas,
  type DragSlotRect,
  getArrowDirection,
  getVirtualKeyAriaLabel,
  reorderVirtualKeys,
  resolveDragTargetIndex,
  VIRTUAL_KEY_SEQUENCES,
  VirtualKeyTouchController,
} from "../lib/virtualKeyTouch";
import { useI18n } from "../i18n";
import { usePortusStore } from "../store/usePortusStore";

interface VirtualKeyboardBarProps {
  visible: boolean;
  keyboardOpen?: boolean;
  activeSessionId: string | null;
  stickyCtrl: boolean;
  stickyAlt: boolean;
  onToggleCtrl: () => void;
  onToggleAlt: () => void;
  onConsumeModifiers: () => void;
  onRefocusTerminal?: () => void;
  onDismissKeyboard?: () => void;
}

const DEFAULT_VIRTUAL_KEYS = [
  "Esc",
  "Tab",
  "Ctrl",
  "Alt",
  "Up",
  "Down",
  "Left",
  "Right",
  "|",
  "/",
  "~",
  "-",
  "_",
  "Home",
  "End",
];

const NON_REPEATABLE_KEYS = new Set<string>([
  "Ctrl",
  "Alt",
  "^C",
  "^D",
  "^Z",
  "^L",
]);

const PRESET_POOL = [
  "Esc",
  "Tab",
  "Ctrl",
  "Alt",
  "Up",
  "Down",
  "Left",
  "Right",
  "|",
  "/",
  "~",
  "-",
  "_",
  "Home",
  "End",
  "PgUp",
  "PgDn",
  "^C",
  "^D",
  "^Z",
  "^L",
  ":",
  ";",
  "\\",
];

interface HoldRepeatState {
  label: string;
  startX: number;
  startY: number;
  didRepeat: boolean;
  delayTimer: number | null;
  intervalTimer: number | null;
}

interface ReorderDragState {
  pointerId: number;
  startX: number;
  startY: number;
  currentIndex: number;
  lastSwappedFromIndex: number | null;
  lastSwapTimeMs: number;
  active: boolean;
  longPressTimer: number | null;
}

function renderKeyContent(label: string): React.ReactNode {
  switch (getArrowDirection(label)) {
    case "up":
      return <ArrowUp className="h-3.5 w-3.5" />;
    case "down":
      return <ArrowDown className="h-3.5 w-3.5" />;
    case "left":
      return <ArrowLeft className="h-3.5 w-3.5" />;
    case "right":
      return <ArrowRight className="h-3.5 w-3.5" />;
    default:
      return label;
  }
}

export const VirtualKeyboardBar: React.FC<VirtualKeyboardBarProps> = ({
  visible,
  keyboardOpen = false,
  activeSessionId,
  stickyCtrl,
  stickyAlt,
  onToggleCtrl,
  onToggleAlt,
  onConsumeModifiers,
  onRefocusTerminal,
  onDismissKeyboard,
}) => {
  const { t } = useI18n();
  const settings = usePortusStore((s) => s.settings);
  const saveSettings = usePortusStore((s) => s.saveSettings);

  const [editorOpen, setEditorOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const [draftKeys, setDraftKeys] = useState<string[] | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

  const keysStripRef = useRef<HTMLDivElement>(null);
  const orderContainerRef = useRef<HTMLDivElement>(null);
  const velocityTrackerRef = useRef(new VelocityTracker(100, 3.8));
  const momentumRef = useRef<MomentumScroller | null>(null);
  const pillRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const flipAnimationsRef = useRef<Map<string, Animation>>(new Map());

  const capturePillRects = useCallback(() => {
    const next = new Map<string, DOMRect>();
    for (const [k, el] of pillRefs.current.entries()) {
      if (el) {
        next.set(k, el.getBoundingClientRect());
      }
    }
    prevRectsRef.current = next;
  }, []);

  const draftKeysRef = useRef<string[] | null>(null);
  draftKeysRef.current = draftKeys;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const saveSettingsRef = useRef(saveSettings);
  saveSettingsRef.current = saveSettings;
  const reorderStateRef = useRef<ReorderDragState | null>(null);

  const latestRef = useRef({
    activeSessionId,
    keyboardOpen,
    stickyCtrl,
    stickyAlt,
    onToggleCtrl,
    onToggleAlt,
    onConsumeModifiers,
    onRefocusTerminal,
  });
  latestRef.current = {
    activeSessionId,
    keyboardOpen,
    stickyCtrl,
    stickyAlt,
    onToggleCtrl,
    onToggleAlt,
    onConsumeModifiers,
    onRefocusTerminal,
  };

  const holdRef = useRef<HoldRepeatState | null>(null);
  const suppressedClickRef = useRef<{ label: string; untilMs: number } | null>(
    null
  );
  const touchCtrlRef = useRef<VirtualKeyTouchController | null>(null);

  useEffect(() => {
    if (!editorOpen) return;
    const id = pushBackOverlay(() => setEditorOpen(false));
    return () => popBackOverlay(id);
  }, [editorOpen]);

  const maybeRefocusTerminal = useCallback((source: "touch" | "pointer") => {
    const ctx = latestRef.current;
    const activeEl =
      typeof document !== "undefined" ? document.activeElement : null;
    const terminalAlreadyFocused =
      activeEl instanceof HTMLTextAreaElement &&
      activeEl.classList.contains("xterm-helper-textarea");
    if (terminalAlreadyFocused) return;
    if (source === "touch" && !ctx.keyboardOpen) return;
    ctx.onRefocusTerminal?.();
  }, []);

  const sendVirtualKey = useCallback(
    (
      label: string,
      applyStickyModifiers: boolean,
      source: "touch" | "pointer"
    ) => {
      const ctx = latestRef.current;
      if (!ctx.activeSessionId) {
        maybeRefocusTerminal(source);
        return;
      }
      let seq = VIRTUAL_KEY_SEQUENCES[label] ?? label;
      if (applyStickyModifiers) {
        if (ctx.stickyCtrl && seq.length === 1) {
          const code = seq.toUpperCase().charCodeAt(0);
          if (code >= 64 && code <= 95) {
            seq = String.fromCharCode(code - 64);
          }
        }
        if (ctx.stickyAlt && !seq.startsWith("\x1b")) {
          seq = `\x1b${seq}`;
        }
        if (ctx.stickyCtrl || ctx.stickyAlt) {
          ctx.onConsumeModifiers();
        }
      }
      void terminalWrite(ctx.activeSessionId, seq);
      maybeRefocusTerminal(source);
    },
    [maybeRefocusTerminal]
  );

  const triggerKeyPress = useCallback(
    (label: string, source: "touch" | "pointer") => {
      const ctx = latestRef.current;
      if (label === "Ctrl") {
        ctx.onToggleCtrl();
        maybeRefocusTerminal(source);
        return;
      }
      if (label === "Alt") {
        ctx.onToggleAlt();
        maybeRefocusTerminal(source);
        return;
      }
      sendVirtualKey(label, true, source);
    },
    [maybeRefocusTerminal, sendVirtualKey]
  );

  const clearHold = useCallback((recordSuppressedIfRepeated: boolean) => {
    const hold = holdRef.current;
    if (!hold) return;
    if (hold.delayTimer !== null) {
      window.clearTimeout(hold.delayTimer);
    }
    if (hold.intervalTimer !== null) {
      window.clearInterval(hold.intervalTimer);
    }
    if (recordSuppressedIfRepeated && hold.didRepeat) {
      suppressedClickRef.current = {
        label: hold.label,
        untilMs: Date.now() + 350,
      };
    }
    holdRef.current = null;
    setPressedKey(null);
  }, []);

  useEffect(() => {
    const ctrl = new VirtualKeyTouchController({
      initialDelayMs: 380,
      repeatIntervalMs: 65,
      dragThresholdPx: 8,
      onSendKey: (label, applySticky) =>
        sendVirtualKey(label, applySticky, "touch"),
      onTapKey: (label) => triggerKeyPress(label, "touch"),
      onPressedChange: (label) => setPressedKey(label),
    });
    touchCtrlRef.current = ctrl;

    const onBlur = () => {
      clearHold(true);
      ctrl.cancel();
      momentumRef.current?.stop();
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      clearHold(false);
      ctrl.dispose();
      touchCtrlRef.current = null;
      momentumRef.current?.stop();
      momentumRef.current = null;
    };
  }, [clearHold, sendVirtualKey, triggerKeyPress]);

  // Register non-passive touch listeners so mobile WebViews never blur the xterm textarea
  // or trigger long-press selection/IME dismissal while tapping, holding, or flinging keys.
  useEffect(() => {
    if (!visible) {
      clearHold(false);
      touchCtrlRef.current?.cancel();
      momentumRef.current?.stop();
      return;
    }
    const stripEl = keysStripRef.current;
    if (!stripEl) return;

    const momentum = createMomentumScroller({
      getScroll: () => stripEl.scrollLeft,
      setScroll: (next) => {
        stripEl.scrollLeft = next;
      },
      getMaxScroll: () =>
        Math.max(0, stripEl.scrollWidth - stripEl.clientWidth),
      timeConstantMs: 240,
      minVelocity: 0.04,
    });
    momentumRef.current = momentum;
    const tracker = velocityTrackerRef.current;

    const handleTouchStart = (e: TouchEvent) => {
      momentum.stop();
      tracker.reset();

      const target = e.target as HTMLElement | null;
      const btn = target?.closest<HTMLElement>("[data-vkey]");
      if (!btn) return;
      const label = btn.getAttribute("data-vkey");
      if (!label) return;
      const touch = e.changedTouches[0];
      if (!touch) return;

      e.preventDefault();
      clearHold(false);
      suppressedClickRef.current = {
        label,
        untilMs: Date.now() + 600,
      };
      tracker.addSample(-touch.clientX, performance.now());
      touchCtrlRef.current?.handleTouchStart({
        identifier: touch.identifier,
        label,
        clientX: touch.clientX,
        clientY: touch.clientY,
        scrollLeft: stripEl.scrollLeft,
        repeatable:
          !NON_REPEATABLE_KEYS.has(label) &&
          Boolean(latestRef.current.activeSessionId),
      });
    };

    const handleTouchMove = (e: TouchEvent) => {
      const ctrl = touchCtrlRef.current;
      if (!ctrl) return;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        const res = ctrl.handleTouchMove({
          identifier: touch.identifier,
          clientX: touch.clientX,
          clientY: touch.clientY,
        });
        if (res) {
          e.preventDefault();
          stripEl.scrollLeft = res.scrollLeft;
          tracker.addSample(-touch.clientX, performance.now());
          break;
        }
      }
    };

    const handleTouchEndOrCancel = (e: TouchEvent) => {
      const ctrl = touchCtrlRef.current;
      if (!ctrl) return;
      const cancelled = e.type === "touchcancel";
      const wasDragging = !cancelled && ctrl.isDragging();
      let ended = false;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (
          ctrl.handleTouchEnd({
            identifier: touch.identifier,
            cancelled,
          })
        ) {
          ended = true;
        }
      }
      if (ended && wasDragging) {
        const vel = tracker.computeVelocity();
        if (Math.abs(vel) >= 0.08) {
          momentum.start(vel);
        }
      }
      tracker.reset();
    };

    stripEl.addEventListener("touchstart", handleTouchStart, { passive: false });
    stripEl.addEventListener("touchmove", handleTouchMove, { passive: false });
    stripEl.addEventListener("touchend", handleTouchEndOrCancel, {
      passive: true,
    });
    stripEl.addEventListener("touchcancel", handleTouchEndOrCancel, {
      passive: true,
    });

    return () => {
      stripEl.removeEventListener("touchstart", handleTouchStart);
      stripEl.removeEventListener("touchmove", handleTouchMove);
      stripEl.removeEventListener("touchend", handleTouchEndOrCancel);
      stripEl.removeEventListener("touchcancel", handleTouchEndOrCancel);
      touchCtrlRef.current?.cancel();
      momentum.stop();
      momentumRef.current = null;
    };
  }, [visible, clearHold]);

  // Window pointer listeners for long-press drag-to-reorder in the customize modal
  useEffect(() => {
    if (!editorOpen) {
      if (reorderStateRef.current?.longPressTimer !== null && reorderStateRef.current) {
        window.clearTimeout(reorderStateRef.current.longPressTimer);
      }
      reorderStateRef.current = null;
      setDraftKeys(null);
      setDraggingIndex(null);
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      const drag = reorderStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 10) {
          if (drag.longPressTimer !== null) {
            window.clearTimeout(drag.longPressTimer);
            drag.longPressTimer = null;
          }
          reorderStateRef.current = null;
        }
        return;
      }

      e.preventDefault();
      const container = orderContainerRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      const pointerX = e.clientX - containerRect.left;
      const pointerY = e.clientY - containerRect.top;

      const base = draftKeysRef.current ?? settingsRef.current.virtualKeyboardKeys;
      const slots: DragSlotRect[] = [];
      for (let i = 0; i < base.length; i++) {
        const el = pillRefs.current.get(base[i]);
        if (!el) continue;
        slots.push({
          index: i,
          left: el.offsetLeft,
          top: el.offsetTop,
          width: el.offsetWidth,
          height: el.offsetHeight,
        });
      }

      const nowMs = performance.now();
      const targetIdx = resolveDragTargetIndex({
        slots,
        pointerX,
        pointerY,
        currentIndex: drag.currentIndex,
        lastSwappedFromIndex: drag.lastSwappedFromIndex,
        lastSwapTimeMs: drag.lastSwapTimeMs,
        nowMs,
        reverseCooldownMs: 200,
      });
      if (targetIdx === null) return;

      const reordered = reorderVirtualKeys(base, drag.currentIndex, targetIdx);
      if (reordered !== base) {
        capturePillRects();
        drag.lastSwappedFromIndex = drag.currentIndex;
        drag.lastSwapTimeMs = nowMs;
        drag.currentIndex = targetIdx;
        draftKeysRef.current = reordered;
        setDraftKeys(reordered);
        setDraggingIndex(targetIdx);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (reorderStateRef.current?.active) {
        e.preventDefault();
      }
    };

    const finishDrag = (e: PointerEvent) => {
      const drag = reorderStateRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      if (drag.longPressTimer !== null) {
        window.clearTimeout(drag.longPressTimer);
        drag.longPressTimer = null;
      }
      const wasActive = drag.active;
      const finalKeys = draftKeysRef.current;
      reorderStateRef.current = null;
      setDraggingIndex(null);
      setDraftKeys(null);
      draftKeysRef.current = null;

      if (wasActive && finalKeys && finalKeys.length > 0) {
        void saveSettingsRef.current({
          ...settingsRef.current,
          virtualKeyboardKeys: finalKeys,
        });
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
    };
  }, [editorOpen, capturePillRects]);

  const keys = settings.virtualKeyboardKeys;
  // Strictly honor the user's customized key order whether or not the soft keyboard is open.
  const displayKeys = keys;
  const activeOrderedKeys = draftKeys ?? keys;

  // FLIP animation via WAAPI when active virtual keys are reordered, removed, or reset
  useLayoutEffect(() => {
    const prev = prevRectsRef.current;
    if (!editorOpen || prev.size === 0) return;

    // Cancel active FLIP animations BEFORE measuring resting layout rects.
    const animations = flipAnimationsRef.current;
    for (const anim of animations.values()) {
      anim.cancel();
    }
    animations.clear();

    const next = new Map<string, DOMRect>();
    for (const [k, el] of pillRefs.current.entries()) {
      if (el) {
        next.set(k, el.getBoundingClientRect());
      }
    }
    const deltas = computeFlipDeltas(prev, next);
    prevRectsRef.current = new Map();

    for (const [k, { dx, dy }] of deltas.entries()) {
      const el = pillRefs.current.get(k);
      if (!el || typeof el.animate !== "function") continue;
      const anim = el.animate(
        [
          { transform: `translate3d(${dx}px, ${dy}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        {
          duration: 200,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        }
      );
      animations.set(k, anim);
      const cleanup = () => {
        if (animations.get(k) === anim) {
          animations.delete(k);
        }
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }, [activeOrderedKeys, editorOpen]);

  useEffect(() => {
    const animations = flipAnimationsRef.current;
    return () => {
      for (const anim of animations.values()) {
        anim.cancel();
      }
      animations.clear();
    };
  }, []);

  if (!visible) return null;

  const handlePointerDownKey = (
    label: string,
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (e.pointerType === "touch") return;
    e.preventDefault();
    clearHold(false);
    suppressedClickRef.current = null;

    if (e.pointerType === "mouse" && e.button !== 0) return;
    setPressedKey(label);
    if (NON_REPEATABLE_KEYS.has(label) || !activeSessionId) return;

    const hold: HoldRepeatState = {
      label,
      startX: e.clientX,
      startY: e.clientY,
      didRepeat: false,
      delayTimer: null,
      intervalTimer: null,
    };
    holdRef.current = hold;

    hold.delayTimer = window.setTimeout(() => {
      hold.delayTimer = null;
      if (holdRef.current !== hold) return;
      hold.didRepeat = true;
      sendVirtualKey(label, true, "pointer");
      hold.intervalTimer = window.setInterval(() => {
        if (holdRef.current !== hold) return;
        sendVirtualKey(label, false, "pointer");
      }, 65);
    }, 380);
  };

  const handlePointerMoveKey = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "touch") return;
    const hold = holdRef.current;
    if (!hold) return;
    const dist = Math.hypot(e.clientX - hold.startX, e.clientY - hold.startY);
    if (dist > 10) {
      clearHold(true);
    }
  };

  const handleKeyClick = (label: string) => {
    const suppressed = suppressedClickRef.current;
    if (
      suppressed &&
      suppressed.label === label &&
      Date.now() <= suppressed.untilMs
    ) {
      suppressedClickRef.current = null;
      return;
    }
    suppressedClickRef.current = null;
    triggerKeyPress(label, "pointer");
  };

  const handleOrderPillPointerDown = (
    idx: number,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-vkb-remove]")) return;

    if (reorderStateRef.current?.longPressTimer != null) {
      window.clearTimeout(reorderStateRef.current.longPressTimer);
    }

    const drag: ReorderDragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      currentIndex: idx,
      lastSwappedFromIndex: null,
      lastSwapTimeMs: 0,
      active: false,
      longPressTimer: null,
    };
    reorderStateRef.current = drag;

    drag.longPressTimer = window.setTimeout(() => {
      drag.longPressTimer = null;
      if (reorderStateRef.current !== drag) return;
      drag.active = true;
      const snapshot = settingsRef.current.virtualKeyboardKeys.slice();
      draftKeysRef.current = snapshot;
      setDraftKeys(snapshot);
      setDraggingIndex(drag.currentIndex);
      try {
        navigator.vibrate?.(10);
      } catch {
        // Ignore unsupported vibrate API
      }
    }, 220);
  };

  const togglePoolKey = async (keyLabel: string) => {
    const exists = keys.includes(keyLabel);
    if (exists && keys.length <= 1) return;
    const next = exists
      ? keys.filter((k) => k !== keyLabel)
      : [...keys, keyLabel];
    await saveSettings({ ...settings, virtualKeyboardKeys: next });
  };

  const handleRemoveOrderedKey = async (keyLabel: string) => {
    if (keys.length <= 1) return;
    capturePillRects();
    await saveSettings({
      ...settings,
      virtualKeyboardKeys: keys.filter((k) => k !== keyLabel),
    });
  };

  const handleResetDefaults = async () => {
    capturePillRects();
    await saveSettings({
      ...settings,
      virtualKeyboardKeys: [...DEFAULT_VIRTUAL_KEYS],
    });
  };

  const handleAddCustomKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = customInput.trim();
    if (!val || keys.includes(val)) return;
    await saveSettings({
      ...settings,
      virtualKeyboardKeys: [...keys, val],
    });
    setCustomInput("");
  };

  return (
    <>
      <div
        className={`liquid-glass flex shrink-0 items-center gap-1.5 rounded-none border-x-0 border-b-0 px-2.5 py-2 shadow-none ${
          keyboardOpen
            ? "shadow-[0_-6px_20px_rgba(15,23,42,0.16)] dark:shadow-[0_-6px_20px_rgba(0,0,0,0.5)]"
            : "pb-[max(0.5rem,var(--portus-safe-bottom))]"
        }`}
      >
        <div
          ref={keysStripRef}
          className="no-scrollbar portus-momentum-x flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
        >
          {displayKeys.map((k) => {
            const isCtrlActive = k === "Ctrl" && stickyCtrl;
            const isAltActive = k === "Alt" && stickyAlt;
            const active = isCtrlActive || isAltActive;
            const pressed = pressedKey === k;
            const isPrimaryNav =
              k === "Esc" || k === "Tab" || k === "Ctrl" || k === "Alt";
            const ariaLabel = getVirtualKeyAriaLabel(k);
            return (
              <button
                key={k}
                type="button"
                tabIndex={-1}
                data-vkey={k}
                aria-label={ariaLabel}
                title={ariaLabel}
                onContextMenu={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => handlePointerDownKey(k, e)}
                onPointerMove={handlePointerMoveKey}
                onPointerUp={() => clearHold(true)}
                onPointerCancel={() => clearHold(true)}
                onPointerLeave={() => clearHold(true)}
                onClick={() => handleKeyClick(k)}
                className={`portus-vkb-key inline-flex h-[32px] min-w-[40px] shrink-0 items-center justify-center rounded-full border px-3 font-mono text-xs font-semibold transition ${
                  pressed ? "scale-95 border-brand bg-brand-soft" : ""
                } ${
                  active
                    ? "border-brand bg-brand text-white shadow-sm"
                    : isPrimaryNav
                      ? "border-line-strong bg-brand-soft text-brand-text hover:opacity-90"
                      : "border-line bg-surface-muted text-ink hover:bg-surface-hover"
                }`}
              >
                {renderKeyContent(k)}
              </button>
            );
          })}
        </div>

        <div className="ml-1 flex shrink-0 items-center gap-1">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setEditorOpen(true)}
            title={t("vkb.customize")}
            aria-label={t("vkb.customize")}
            className="shrink-0 rounded-full border border-line bg-surface-muted p-2 text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {keyboardOpen && onDismissKeyboard && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onDismissKeyboard}
              title={t("vkb.hideKeyboard")}
              aria-label={t("vkb.hideKeyboard")}
              className="shrink-0 rounded-full border border-line bg-surface-muted p-2 text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {editorOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65"
          onClick={() => setEditorOpen(false)}
        >
          <div
            className="liquid-glass-modal max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-3xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-sm font-semibold text-ink">
                {t("vkb.customize")}
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Active ordered keys (long-press drag to reorder) */}
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-secondary">
                  {t("vkb.activeOrderLabel")}
                </span>
                <button
                  type="button"
                  onClick={() => void handleResetDefaults()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface-muted px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{t("vkb.resetDefaults")}</span>
                </button>
              </div>
              <div
                ref={orderContainerRef}
                className={`relative flex flex-wrap gap-1.5 rounded-2xl border border-line bg-surface-muted/50 p-2.5 ${
                  draggingIndex !== null ? "touch-none select-none" : ""
                }`}
              >
                {activeOrderedKeys.map((k, idx) => {
                  const isDragged = draggingIndex === idx;
                  const ariaLabel = getVirtualKeyAriaLabel(k);
                  return (
                    <div
                      key={k}
                      ref={(node) => {
                        if (node) {
                          pillRefs.current.set(k, node);
                        } else {
                          pillRefs.current.delete(k);
                        }
                      }}
                      data-vkb-order-index={idx}
                      onContextMenu={(e) => e.preventDefault()}
                      onPointerDown={(e) => handleOrderPillPointerDown(idx, e)}
                      className={`relative touch-none select-none will-change-transform ${
                        isDragged ? "z-10" : ""
                      }`}
                    >
                      <div
                        aria-label={ariaLabel}
                        title={ariaLabel}
                        className={`portus-vkb-key inline-flex h-8 cursor-grab items-center gap-1 rounded-full border pl-2 pr-1 font-mono text-xs font-medium transition-[transform,box-shadow,background-color,border-color] duration-150 active:cursor-grabbing ${
                          isDragged
                            ? "scale-105 border-brand bg-brand text-white shadow-xl ring-2 ring-brand/50"
                            : "border-brand/45 bg-brand-soft text-brand-text"
                        }`}
                      >
                        <GripVertical
                          className={`h-3 w-3 shrink-0 ${
                            isDragged ? "text-white/80" : "text-brand-text/60"
                          }`}
                        />
                        <span className="inline-flex items-center">
                          {renderKeyContent(k)}
                        </span>
                        <button
                          type="button"
                          data-vkb-remove="1"
                          disabled={keys.length <= 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveOrderedKey(k);
                          }}
                          aria-label={t("vkb.removeKey", { key: k })}
                          title={t("vkb.removeKey", { key: k })}
                          className={`ml-0.5 rounded-full p-0.5 transition disabled:opacity-30 ${
                            isDragged
                              ? "hover:bg-white/20"
                              : "hover:bg-brand/15"
                          }`}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Available keys pool */}
            <div className="mt-4">
              <div className="mb-2 text-xs text-ink-secondary">
                {t("vkb.availableKeysLabel")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Array.from(new Set([...PRESET_POOL, ...keys])).map((k) => {
                  const enabled = keys.includes(k);
                  const ariaLabel = getVirtualKeyAriaLabel(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-label={ariaLabel}
                      title={ariaLabel}
                      onClick={() => void togglePoolKey(k)}
                      className={`inline-flex h-8 min-w-[38px] items-center justify-center rounded-full border px-2.5 font-mono text-xs font-medium transition ${
                        enabled
                          ? "border-brand bg-brand-soft text-brand-text"
                          : "border-line bg-surface-muted text-ink-secondary hover:bg-surface-hover"
                      }`}
                    >
                      {renderKeyContent(k)}
                    </button>
                  );
                })}
              </div>
            </div>

            <form
              onSubmit={handleAddCustomKey}
              className="mt-4 flex items-center gap-2"
            >
              <input
                type="text"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                placeholder={t("vkb.addKeyPlaceholder")}
                className="flex-1 rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink placeholder-ink-muted outline-none focus:border-brand"
              />
              <button
                type="submit"
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-brand-hover"
              >
                {t("common.create")}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
