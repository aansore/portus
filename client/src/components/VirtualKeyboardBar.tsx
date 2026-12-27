import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { terminalWrite } from "../lib/tauri";
import {
  getArrowDirection,
  getVirtualKeyAriaLabel,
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

const PINNED_IME_KEYS = ["Esc", "Tab", "Ctrl", "Alt"] as const;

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

  const keysStripRef = useRef<HTMLDivElement>(null);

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
    };
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      clearHold(false);
      ctrl.dispose();
      touchCtrlRef.current = null;
    };
  }, [clearHold, sendVirtualKey, triggerKeyPress]);

  // Register non-passive touch listeners so mobile WebViews never blur the xterm textarea
  // or trigger long-press selection/IME dismissal while tapping or holding virtual keys.
  useEffect(() => {
    if (!visible) {
      clearHold(false);
      touchCtrlRef.current?.cancel();
      return;
    }
    const stripEl = keysStripRef.current;
    if (!stripEl) return;

    const handleTouchStart = (e: TouchEvent) => {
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
          break;
        }
      }
    };

    const handleTouchEndOrCancel = (e: TouchEvent) => {
      const ctrl = touchCtrlRef.current;
      if (!ctrl) return;
      const cancelled = e.type === "touchcancel";
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        ctrl.handleTouchEnd({
          identifier: touch.identifier,
          cancelled,
        });
      }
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
    };
  }, [visible, clearHold]);

  const keys = settings.virtualKeyboardKeys;
  const displayKeys = useMemo(() => {
    if (!keyboardOpen) return keys;
    const pinnedSet = new Set<string>(PINNED_IME_KEYS);
    return [...PINNED_IME_KEYS, ...keys.filter((k) => !pinnedSet.has(k))];
  }, [keyboardOpen, keys]);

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

  const togglePoolKey = async (keyLabel: string) => {
    const exists = keys.includes(keyLabel);
    const next = exists
      ? keys.filter((k) => k !== keyLabel)
      : [...keys, keyLabel];
    await saveSettings({ ...settings, virtualKeyboardKeys: next });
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
        className={`flex shrink-0 items-center gap-1.5 border-t border-line bg-surface/95 px-2.5 py-2 backdrop-blur-md ${
          keyboardOpen
            ? "shadow-[0_-6px_20px_rgba(15,23,42,0.16)] dark:shadow-[0_-6px_20px_rgba(0,0,0,0.5)]"
            : "pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        }`}
      >
        <div
          ref={keysStripRef}
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm dark:bg-black/70">
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-card">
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

            <div className="mt-4">
              <div className="mb-2 text-xs text-ink-secondary">
                {t("vkb.addKey")}:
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
