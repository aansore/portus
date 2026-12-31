import React, { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { LigaturesAddon } from "@xterm/addon-ligatures";
import "@xterm/xterm/css/xterm.css";
import {
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Code2,
  Copy,
  FolderSync,
  Search,
  TextSelect,
  X,
} from "lucide-react";
import { terminalResize, terminalWrite } from "../lib/tauri";
import { TerminalKeyRepeatController } from "../lib/keyRepeat";
import {
  shouldAutoFocusTerminalOnPaneFocus,
  shouldOpenMobileKeyboardOnTouchEnd,
} from "../lib/terminalInput";
import {
  createMomentumScroller,
  shouldApplyTerminalScrollInertia,
  VelocityTracker,
} from "../lib/scrollInertia";
import {
  extractWordBounds,
  flattenMultilinePaste,
  sanitizeTerminalPaste,
} from "../lib/terminalClipboard";
import {
  computeHandlePositions,
  detectDoubleTap,
  selectionRangeToXtermArgs,
  type HandleKind,
  type HandleScreenPosition,
  type SelectionRange,
  type TapRecord,
  updateSelectionHandle,
} from "../lib/terminalSelection";
import { terminalStreamHub } from "../lib/terminalStreamHub";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  usePortusStore,
} from "../store/usePortusStore";
import { normalizeCursorStyle } from "../lib/theme";
import { useI18n } from "../i18n";
import { getTerminalTheme } from "../themes/terminalThemes";
import {
  buildTerminalFontFamily,
  NERD_FONT_FAMILY,
} from "../themes/terminalFonts";
import { PaneSnippetModal } from "./PaneSnippetModal";

interface XtermPaneProps {
  tabId: string;
  paneId: string;
  sessionId: string;
  isFocused: boolean;
  stickyCtrl: boolean;
  stickyAlt: boolean;
  onConsumeModifiers: () => void;
  onFocus: () => void;
  onClose: () => void;
}

const NERD_FONT_PRELOAD_SAMPLE = "\ue712\uf113\uf07c\uf17c\uf303";

async function loadTerminalFonts(
  fontSize: number,
  resolvedFontFamily: string
): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  await Promise.allSettled([
    document.fonts.load(`${fontSize}px ${resolvedFontFamily}`, "M0O1lI"),
    document.fonts.load(`${fontSize}px ${NERD_FONT_FAMILY}`, NERD_FONT_PRELOAD_SAMPLE),
  ]);
}

function applyTerminalModifiers(
  data: string,
  ctrl: boolean,
  alt: boolean
): string {
  let out = data;
  if (ctrl && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) {
      out = String.fromCharCode(code - 64);
    } else if (data === " ") {
      out = "\x00";
    }
  }
  if (alt && out.length > 0 && !out.startsWith("\x1b")) {
    out = `\x1b${out}`;
  }
  return out;
}

function isMobileRuntime(): boolean {
  if (usePortusStore.getState().platform?.isMobile) return true;
  if (typeof window === "undefined") return false;
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 767px)").matches
  );
}

function lockMobileTextarea(term: Terminal | null): void {
  const ta = term?.textarea;
  if (!ta) return;
  ta.readOnly = true;
  ta.setAttribute("inputmode", "none");
}

function unlockAndFocusMobileTextarea(term: Terminal | null): void {
  if (!term) return;
  const ta = term.textarea;
  if (ta) {
    ta.readOnly = false;
    ta.setAttribute("inputmode", "text");
  }
  term.focus();
}

export const XtermPane: React.FC<XtermPaneProps> = ({
  paneId,
  sessionId,
  isFocused,
  stickyCtrl,
  stickyAlt,
  onConsumeModifiers,
  onFocus,
  onClose,
}) => {
  const { t } = useI18n();
  const settings = usePortusStore((s) => s.settings);
  const setFontSize = usePortusStore((s) => s.setFontSize);
  const pushToast = usePortusStore((s) => s.pushToast);
  const openHostInSftp = usePortusStore((s) => s.openHostInSftp);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const session = usePortusStore((s) => s.sessions[sessionId]);

  const containerRef = useRef<HTMLDivElement>(null);
  const hostWrapperRef = useRef<HTMLDivElement>(null);
  const paneRootRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const fitRafRef = useRef<number | null>(null);
  const resizeSendTimerRef = useRef<number | null>(null);
  const needsRefitRef = useRef(false);
  const scheduleFitRef = useRef<(debounceResizeMs?: number) => void>(() => {});
  const handleSafePasteRef = useRef<(raw: string) => void>(() => {});

  const modifiersRef = useRef({ ctrl: stickyCtrl, alt: stickyAlt });
  modifiersRef.current = { ctrl: stickyCtrl, alt: stickyAlt };
  const consumeModifiersRef = useRef(onConsumeModifiers);
  consumeModifiersRef.current = onConsumeModifiers;

  const copyOnSelectRef = useRef(settings.copyOnSelect);
  copyOnSelectRef.current = settings.copyOnSelect;

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regexSearch, setRegexSearch] = useState(false);
  const [rendererKind, setRendererKind] = useState<"webgl" | "canvas">("webgl");
  const [hasSelection, setHasSelection] = useState(false);
  const [snippetModalOpen, setSnippetModalOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    cell: { col: number; bufferRow: number } | null;
  } | null>(null);
  const [multilinePaste, setMultilinePaste] = useState<{
    cleaned: string;
    lineCount: number;
    strippedTrailingNewlines: boolean;
  } | null>(null);
  const [manualPasteOpen, setManualPasteOpen] = useState(false);
  const [manualPasteText, setManualPasteText] = useState("");

  // Mobile selection handles state
  const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(
    null
  );
  const [showSelectionHandles, setShowSelectionHandles] = useState(false);
  const [handleCoords, setHandleCoords] = useState<{
    start: HandleScreenPosition;
    end: HandleScreenPosition;
  } | null>(null);

  const selectionRangeRef = useRef<SelectionRange | null>(null);
  selectionRangeRef.current = selectionRange;
  const showSelectionHandlesRef = useRef(false);
  showSelectionHandlesRef.current = showSelectionHandles;
  const activeHandleDragRef = useRef<{
    pointerId: number;
    handle: HandleKind;
  } | null>(null);
  const lastTapRef = useRef<TapRecord | null>(null);

  const fontSizeRef = useRef(settings.fontSize);
  fontSizeRef.current = settings.fontSize;
  const setFontSizeRef = useRef(setFontSize);
  setFontSizeRef.current = setFontSize;
  const pinchStartRef = useRef<{ dist: number; fontSize: number } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTimeMs: number;
    moved: boolean;
    triggered: boolean;
    wasPinching: boolean;
    wasScrolling: boolean;
    hadSelectionHandles: boolean;
    hadContextMenu: boolean;
    cell: { col: number; bufferRow: number } | null;
  } | null>(null);

  const themePreset = getTerminalTheme(settings.theme);

  const syncHandlePositions = useCallback((range: SelectionRange | null) => {
    const term = termRef.current;
    const hostEl = containerRef.current;
    const wrapperEl = hostWrapperRef.current;
    if (!term || !hostEl || !wrapperEl || !range) {
      setHandleCoords(null);
      return;
    }
    const screen = hostEl.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen) {
      setHandleCoords(null);
      return;
    }
    const screenRect = screen.getBoundingClientRect();
    const wrapperRect = wrapperEl.getBoundingClientRect();
    if (screenRect.width <= 0 || screenRect.height <= 0) {
      setHandleCoords(null);
      return;
    }
    const raw = computeHandlePositions(
      range,
      term.buffer.active.viewportY,
      term.cols,
      term.rows,
      screenRect.width,
      screenRect.height
    );
    const offsetX = screenRect.left - wrapperRect.left;
    const offsetY = screenRect.top - wrapperRect.top;
    setHandleCoords({
      start: {
        x: raw.start.x + offsetX,
        y: raw.start.y + offsetY,
        visible: raw.start.visible,
      },
      end: {
        x: raw.end.x + offsetX,
        y: raw.end.y + offsetY,
        visible: raw.end.visible,
      },
    });
  }, []);
  const syncHandlePositionsRef = useRef(syncHandlePositions);
  syncHandlePositionsRef.current = syncHandlePositions;

  const clearSelectionHandles = useCallback(() => {
    setShowSelectionHandles(false);
    setSelectionRange(null);
    setHandleCoords(null);
    selectionRangeRef.current = null;
    showSelectionHandlesRef.current = false;
  }, []);

  const applySelectionRange = useCallback(
    (range: SelectionRange, enableHandles: boolean) => {
      const term = termRef.current;
      if (!term) return;
      const args = selectionRangeToXtermArgs(range, term.cols);
      term.select(args.col, args.row, args.length);
      selectionRangeRef.current = range;
      setSelectionRange(range);
      if (enableHandles) {
        showSelectionHandlesRef.current = true;
        setShowSelectionHandles(true);
        syncHandlePositions(range);
      }
    },
    [syncHandlePositions]
  );

  // Initialize xterm instance once per pane/session
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const initialTheme = getTerminalTheme(
      usePortusStore.getState().settings.theme
    ).theme;
    const initialSettings = usePortusStore.getState().settings;

    const resolvedFontFamily = buildTerminalFontFamily(
      initialSettings.fontFamily
    );
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: normalizeCursorStyle(initialSettings.cursorStyle),
      allowProposedApi: true,
      customGlyphs: true,
      scrollback: initialSettings.scrollback,
      fontFamily: resolvedFontFamily,
      fontSize: initialSettings.fontSize,
      theme: initialTheme,
      convertEol: false,
      macOptionIsMeta: true,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const webLinksAddon = new WebLinksAddon();
    const unicodeGraphemesAddon = new UnicodeGraphemesAddon();

    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(webLinksAddon);
    term.loadAddon(unicodeGraphemesAddon);
    term.unicode.activeVersion = "15-graphemes";
    term.open(el);
    if (isMobileRuntime()) {
      lockMobileTextarea(term);
    }

    // Load LigaturesAddon before WebglAddon so fontFeatureSettings applies to the WebGL texture atlas
    try {
      const ligaturesAddon = new LigaturesAddon();
      term.loadAddon(ligaturesAddon);
    } catch {
      // Non-fatal: continue without ligatures if unsupported by runtime/WebView
    }

    const viewportEl = el.querySelector(".xterm-viewport") as HTMLElement | null;
    let hideScrollbarTimer: number | null = null;

    const bumpScrollbarVisible = () => {
      if (
        term.buffer.active.type !== "normal" ||
        !viewportEl ||
        viewportEl.scrollHeight <= viewportEl.clientHeight + 1
      ) {
        el.classList.remove("is-scrolling");
        return;
      }
      el.classList.add("is-scrolling");
      if (hideScrollbarTimer !== null) {
        window.clearTimeout(hideScrollbarTimer);
      }
      hideScrollbarTimer = window.setTimeout(() => {
        hideScrollbarTimer = null;
        el.classList.remove("is-scrolling");
      }, 900);
    };

    const verticalTracker = new VelocityTracker(100, 3.8);
    const verticalMomentum = createMomentumScroller({
      getScroll: () => viewportEl?.scrollTop ?? 0,
      setScroll: (next) => {
        if (!viewportEl || term.buffer.active.type !== "normal") return;
        viewportEl.scrollTop = next;
      },
      getMaxScroll: () =>
        viewportEl
          ? Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight)
          : 0,
      onFrame: () => {
        bumpScrollbarVisible();
        if (showSelectionHandlesRef.current && selectionRangeRef.current) {
          syncHandlePositionsRef.current(selectionRangeRef.current);
        }
      },
      timeConstantMs: 260,
      minVelocity: 0.04,
    });

    // Smooth discrete desktop mouse-wheel scrolling in normal buffer only
    let wheelTargetTop: number | null = null;
    let wheelRafId: number | null = null;
    const cancelWheelSmoothing = () => {
      if (wheelRafId !== null) {
        window.cancelAnimationFrame(wheelRafId);
        wheelRafId = null;
      }
      wheelTargetTop = null;
    };
    const stepWheelSmoothing = () => {
      wheelRafId = null;
      if (
        !viewportEl ||
        wheelTargetTop === null ||
        term.buffer.active.type !== "normal"
      ) {
        wheelTargetTop = null;
        return;
      }
      const diff = wheelTargetTop - viewportEl.scrollTop;
      if (Math.abs(diff) < 0.8) {
        viewportEl.scrollTop = wheelTargetTop;
        wheelTargetTop = null;
        bumpScrollbarVisible();
        return;
      }
      viewportEl.scrollTop += diff * 0.28;
      bumpScrollbarVisible();
      wheelRafId = window.requestAnimationFrame(stepWheelSmoothing);
    };

    const handleWheel = (e: WheelEvent) => {
      // Never intercept zoomed wheel or fullscreen alternate-buffer TUI apps (vim/htop/tmux/less)
      if (e.ctrlKey || e.metaKey || term.buffer.active.type !== "normal" || !viewportEl) {
        cancelWheelSmoothing();
        return;
      }
      bumpScrollbarVisible();
      const maxScroll = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
      if (maxScroll <= 0) return;

      const isLineMode = e.deltaMode === 1;
      const isDiscreteMouseNotch =
        isLineMode || (Math.abs(e.deltaY) >= 48 && Number.isInteger(e.deltaY));
      if (!isDiscreteMouseNotch) {
        // Trackpad high-res scroll passes straight through
        cancelWheelSmoothing();
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      verticalMomentum.stop();
      const deltaPx = isLineMode
        ? e.deltaY * Math.max(16, fontSizeRef.current * 1.35)
        : e.deltaY;
      const baseTop = wheelTargetTop ?? viewportEl.scrollTop;
      wheelTargetTop = Math.max(0, Math.min(maxScroll, baseTop + deltaPx));
      if (wheelRafId === null) {
        wheelRafId = window.requestAnimationFrame(stepWheelSmoothing);
      }
    };

    // Native touch vertical scroll + smooth inertia for normal buffer only (bypassed in TUI alternate buffer)
    let touchScrollState: {
      identifier: number;
      startX: number;
      startY: number;
      lastY: number;
      locked: boolean;
    } | null = null;

    const onNativeTouchStart = (e: TouchEvent) => {
      verticalMomentum.stop();
      cancelWheelSmoothing();
      verticalTracker.reset();
      if (e.touches.length !== 1) {
        touchScrollState = null;
        return;
      }
      const touch = e.touches[0];
      touchScrollState = {
        identifier: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        lastY: touch.clientY,
        locked: false,
      };
      verticalTracker.addSample(-touch.clientY, performance.now());
    };

    const onNativeTouchMove = (e: TouchEvent) => {
      if (!touchScrollState || !viewportEl || e.touches.length !== 1) return;
      const allowed = shouldApplyTerminalScrollInertia({
        isAlternateBuffer: term.buffer.active.type === "alternate",
        hasSelectionHandles: showSelectionHandlesRef.current,
        isPinching: Boolean(pinchStartRef.current),
        isLongPressActive: Boolean(activeHandleDragRef.current),
      });
      if (!allowed) {
        touchScrollState = null;
        return;
      }

      const touch = e.touches[0];
      if (touch.identifier !== touchScrollState.identifier) return;

      const totalDx = touch.clientX - touchScrollState.startX;
      const totalDy = touch.clientY - touchScrollState.startY;
      if (!touchScrollState.locked) {
        if (Math.abs(totalDy) > 8 && Math.abs(totalDy) >= Math.abs(totalDx)) {
          touchScrollState.locked = true;
          if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
          }
          if (longPressRef.current) {
            longPressRef.current.moved = true;
            longPressRef.current.wasScrolling = true;
          }
        } else {
          return;
        }
      }

      const maxScroll = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
      if (maxScroll <= 0) return;

      e.preventDefault();
      const stepDy = touch.clientY - touchScrollState.lastY;
      touchScrollState.lastY = touch.clientY;
      viewportEl.scrollTop = Math.max(
        0,
        Math.min(maxScroll, viewportEl.scrollTop - stepDy)
      );
      bumpScrollbarVisible();
      verticalTracker.addSample(-touch.clientY, performance.now());
    };

    const onNativeTouchEnd = (e: TouchEvent) => {
      const state = touchScrollState;
      touchScrollState = null;
      if (!state || !state.locked || e.type === "touchcancel") {
        verticalTracker.reset();
        return;
      }
      if (term.buffer.active.type !== "normal") {
        verticalTracker.reset();
        return;
      }
      const vel = verticalTracker.computeVelocity();
      verticalTracker.reset();
      if (Math.abs(vel) >= 0.06) {
        verticalMomentum.start(vel);
      }
    };

    viewportEl?.addEventListener("scroll", bumpScrollbarVisible, { passive: true });
    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("touchstart", onNativeTouchStart, { passive: true });
    el.addEventListener("touchmove", onNativeTouchMove, { passive: false });
    el.addEventListener("touchend", onNativeTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onNativeTouchEnd, { passive: true });

    const scrollDisp = term.onScroll(() => {
      bumpScrollbarVisible();
      if (showSelectionHandlesRef.current && selectionRangeRef.current) {
        syncHandlePositionsRef.current(selectionRangeRef.current);
      }
    });

    const keyRepeat = new TerminalKeyRepeatController({
      canContinue: () =>
        typeof document === "undefined" ||
        (!document.hidden &&
          (!term.textarea || document.activeElement === term.textarea)),
      onRepeat: (payload) => {
        void terminalWrite(sessionId, payload);
      },
    });

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl.dispose();
        webglRef.current = null;
        setRendererKind("canvas");
      });
      term.loadAddon(webgl);
      webglRef.current = webgl;
      setRendererKind("webgl");
    } catch {
      setRendererKind("canvas");
    }

    termRef.current = term;
    fitRef.current = fitAddon;
    searchRef.current = searchAddon;

    const flushResize = () => {
      resizeSendTimerRef.current = null;
      if (term.cols <= 0 || term.rows <= 0) return;
      const last = lastSentSizeRef.current;
      if (last && last.cols === term.cols && last.rows === term.rows) return;
      lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
      void terminalResize(sessionId, term.cols, term.rows);
    };

    const scheduleFit = (debounceResizeMs = 0) => {
      if (el.clientWidth === 0 || el.clientHeight === 0) {
        needsRefitRef.current = true;
        return;
      }
      if (fitRafRef.current !== null) {
        window.cancelAnimationFrame(fitRafRef.current);
      }
      fitRafRef.current = window.requestAnimationFrame(() => {
        fitRafRef.current = null;
        if (el.clientWidth === 0 || el.clientHeight === 0) {
          needsRefitRef.current = true;
          return;
        }
        needsRefitRef.current = false;
        try {
          fitAddon.fit();
        } catch {
          return;
        }
        if (showSelectionHandlesRef.current && selectionRangeRef.current) {
          syncHandlePositionsRef.current(selectionRangeRef.current);
        }
        if (debounceResizeMs > 0) {
          if (resizeSendTimerRef.current !== null) {
            window.clearTimeout(resizeSendTimerRef.current);
          }
          resizeSendTimerRef.current = window.setTimeout(
            flushResize,
            debounceResizeMs
          );
        } else {
          if (resizeSendTimerRef.current !== null) {
            window.clearTimeout(resizeSendTimerRef.current);
            resizeSendTimerRef.current = null;
          }
          flushResize();
        }
      });
    };
    scheduleFitRef.current = scheduleFit;

    scheduleFit(0);
    void loadTerminalFonts(initialSettings.fontSize, resolvedFontFamily).then(
      () => {
        if (termRef.current !== term) return;
        term.clearTextureAtlas();
        scheduleFit(0);
      }
    );

    const dataDisp = term.onData((raw) => {
      const { ctrl, alt } = modifiersRef.current;
      const payload =
        ctrl || alt ? applyTerminalModifiers(raw, ctrl, alt) : raw;
      if (ctrl || alt) {
        keyRepeat.cancel();
        consumeModifiersRef.current();
      } else {
        keyRepeat.noteTerminalData(raw);
      }
      void terminalWrite(sessionId, payload);
    });

    const selDisp = term.onSelectionChange(() => {
      const text = term.getSelection();
      setHasSelection(Boolean(text));
      if (!copyOnSelectRef.current) return;
      if (text) {
        navigator.clipboard?.writeText(text).catch(() => {});
      }
    });

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === "keydown" && (ev.metaKey || ev.ctrlKey)) {
        const lower = ev.key.toLowerCase();
        if (lower === "f") {
          ev.preventDefault();
          keyRepeat.cancel();
          setSearchOpen(true);
          return false;
        }
        if (ev.shiftKey && lower === "c") {
          keyRepeat.cancel();
          const text = term.getSelection();
          if (text) {
            navigator.clipboard?.writeText(text).catch(() => {});
          }
          return false;
        }
        if (ev.shiftKey && lower === "v") {
          ev.preventDefault();
          keyRepeat.cancel();
          if (navigator.clipboard?.readText) {
            navigator.clipboard
              .readText()
              .then((text) => handleSafePasteRef.current(text))
              .catch(() => {
                setManualPasteText("");
                setManualPasteOpen(true);
              });
          } else {
            setManualPasteText("");
            setManualPasteOpen(true);
          }
          return false;
        }
        if (!ev.altKey && (ev.key === "=" || ev.key === "+")) {
          ev.preventDefault();
          keyRepeat.cancel();
          setFontSizeRef.current(fontSizeRef.current + 1);
          return false;
        }
        if (!ev.altKey && (ev.key === "-" || ev.key === "_")) {
          ev.preventDefault();
          keyRepeat.cancel();
          setFontSizeRef.current(fontSizeRef.current - 1);
          return false;
        }
        if (!ev.altKey && ev.key === "0") {
          ev.preventDefault();
          keyRepeat.cancel();
          setFontSizeRef.current(DEFAULT_TERMINAL_FONT_SIZE);
          return false;
        }
      }
      return true;
    });

    const helperTextarea = term.textarea ?? null;
    const handleTextareaKeyDown = (ev: KeyboardEvent) => {
      keyRepeat.handleKeyDown(ev);
    };
    const handleTextareaPaste = (ev: ClipboardEvent) => {
      const pasted = ev.clipboardData?.getData("text");
      if (typeof pasted !== "string") return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      keyRepeat.cancel();
      handleSafePasteRef.current(pasted);
    };
    const handleCompositionStart = () => {
      keyRepeat.handleCompositionStart();
    };
    const handleCompositionEnd = () => {
      keyRepeat.handleCompositionEnd();
    };
    const handleTextareaBlur = () => {
      keyRepeat.cancel();
      if (isMobileRuntime()) {
        lockMobileTextarea(term);
      }
    };
    const handleWindowKeyUp = (ev: KeyboardEvent) => {
      keyRepeat.handleKeyUp(ev);
    };
    const handleWindowBlur = () => {
      keyRepeat.cancel();
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        keyRepeat.cancel();
      }
    };

    if (helperTextarea) {
      helperTextarea.addEventListener("keydown", handleTextareaKeyDown, true);
      helperTextarea.addEventListener("paste", handleTextareaPaste, true);
      helperTextarea.addEventListener("compositionstart", handleCompositionStart);
      helperTextarea.addEventListener("compositionend", handleCompositionEnd);
      helperTextarea.addEventListener("blur", handleTextareaBlur);
    }
    window.addEventListener("keyup", handleWindowKeyUp, true);
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const unsubscribeStream = terminalStreamHub.subscribe(
      sessionId,
      (bytes) => {
        term.write(bytes);
      },
      true
    );

    const resizeObserver = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        scheduleFit(0);
      }
    });
    resizeObserver.observe(el);

    let settleTimer: number | undefined;
    const handleViewportChange = () => {
      scheduleFit(0);
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        term.scrollToBottom();
      }
      if (settleTimer !== undefined) {
        window.clearTimeout(settleTimer);
      }
      settleTimer = window.setTimeout(() => {
        scheduleFit(0);
        if (el.clientWidth > 0 && el.clientHeight > 0) {
          term.scrollToBottom();
        }
      }, 120);
    };

    const handleFocusTerminal = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sessionId?: string }>).detail;
      if (!detail?.sessionId || detail.sessionId === sessionId) {
        if (term.textarea && document.activeElement === term.textarea) {
          return;
        }
        if (isMobileRuntime()) {
          unlockAndFocusMobileTextarea(term);
        } else {
          term.focus();
        }
      }
    };

    window.addEventListener("portus:viewport-change", handleViewportChange);
    window.addEventListener("portus:focus-terminal", handleFocusTerminal);

    return () => {
      verticalMomentum.stop();
      cancelWheelSmoothing();
      if (hideScrollbarTimer !== null) {
        window.clearTimeout(hideScrollbarTimer);
        hideScrollbarTimer = null;
      }
      el.classList.remove("is-scrolling");
      viewportEl?.removeEventListener("scroll", bumpScrollbarVisible);
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("touchstart", onNativeTouchStart);
      el.removeEventListener("touchmove", onNativeTouchMove);
      el.removeEventListener("touchend", onNativeTouchEnd);
      el.removeEventListener("touchcancel", onNativeTouchEnd);
      scrollDisp.dispose();
      if (fitRafRef.current !== null) {
        window.cancelAnimationFrame(fitRafRef.current);
        fitRafRef.current = null;
      }
      if (resizeSendTimerRef.current !== null) {
        window.clearTimeout(resizeSendTimerRef.current);
        resizeSendTimerRef.current = null;
      }
      if (settleTimer !== undefined) {
        window.clearTimeout(settleTimer);
      }
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (helperTextarea) {
        helperTextarea.removeEventListener("keydown", handleTextareaKeyDown, true);
        helperTextarea.removeEventListener("paste", handleTextareaPaste, true);
        helperTextarea.removeEventListener(
          "compositionstart",
          handleCompositionStart
        );
        helperTextarea.removeEventListener("compositionend", handleCompositionEnd);
        helperTextarea.removeEventListener("blur", handleTextareaBlur);
      }
      window.removeEventListener("keyup", handleWindowKeyUp, true);
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("portus:viewport-change", handleViewportChange);
      window.removeEventListener("portus:focus-terminal", handleFocusTerminal);
      keyRepeat.dispose();
      resizeObserver.disconnect();
      unsubscribeStream();
      dataDisp.dispose();
      selDisp.dispose();
      webglRef.current?.dispose();
      webglRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      lastSentSizeRef.current = null;
      scheduleFitRef.current = () => {};
    };
  }, [sessionId, paneId]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = getTerminalTheme(settings.theme).theme;
  }, [settings.theme]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.scrollback = settings.scrollback;
  }, [settings.scrollback]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const style = normalizeCursorStyle(settings.cursorStyle);
    if (term.options.cursorStyle !== style) {
      term.options.cursorStyle = style;
    }
  }, [settings.cursorStyle]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (term.options.fontSize !== settings.fontSize) {
      term.options.fontSize = settings.fontSize;
    }
    scheduleFitRef.current(80);
  }, [settings.fontSize, sessionId]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const resolvedFontFamily = buildTerminalFontFamily(settings.fontFamily);
    if (term.options.fontFamily === resolvedFontFamily) return;
    let active = true;
    term.options.fontFamily = resolvedFontFamily;
    scheduleFitRef.current(80);
    void loadTerminalFonts(fontSizeRef.current, resolvedFontFamily).then(() => {
      if (!active || termRef.current !== term) return;
      term.clearTextureAtlas();
      scheduleFitRef.current(80);
    });
    return () => {
      active = false;
    };
  }, [settings.fontFamily, sessionId]);

  useEffect(() => {
    if (isFocused) {
      const term = termRef.current;
      if (
        term &&
        shouldAutoFocusTerminalOnPaneFocus(isMobileRuntime()) &&
        (!term.textarea || document.activeElement !== term.textarea)
      ) {
        term.focus();
      }
      if (needsRefitRef.current) {
        scheduleFitRef.current(0);
      }
    }
  }, [isFocused]);

  const writePastedText = (text: string, strippedTrailing: boolean) => {
    const term = termRef.current;
    if (!text) return;
    if (term) {
      term.paste(text);
      if (
        !isMobileRuntime() ||
        (term.textarea && document.activeElement === term.textarea)
      ) {
        term.focus();
      }
    } else {
      void terminalWrite(sessionId, text);
    }
    if (strippedTrailing) {
      pushToast({
        kind: "info",
        title: t("terminal.pasteTrailingStripped"),
      });
    }
  };

  const handleSafePasteText = (raw: string) => {
    if (!raw) return;
    const sanitized = sanitizeTerminalPaste(raw);
    if (!sanitized.text) {
      if (sanitized.strippedTrailingNewlines) {
        pushToast({
          kind: "info",
          title: t("terminal.pasteTrailingStripped"),
        });
      }
      return;
    }
    if (sanitized.hasInternalNewlines) {
      setMultilinePaste({
        cleaned: sanitized.text,
        lineCount: sanitized.lineCount,
        strippedTrailingNewlines: sanitized.strippedTrailingNewlines,
      });
      return;
    }
    writePastedText(sanitized.text, sanitized.strippedTrailingNewlines);
  };
  handleSafePasteRef.current = handleSafePasteText;

  const handleCopySelection = () => {
    const text = termRef.current?.getSelection() ?? "";
    if (!text) return;
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        pushToast({ kind: "success", title: t("terminal.copiedToast") });
      })
      .catch(() => {});
  };

  const handleRequestPaste = () => {
    if (navigator.clipboard?.readText) {
      navigator.clipboard
        .readText()
        .then((text) => handleSafePasteText(text))
        .catch(() => {
          pushToast({ kind: "warning", title: t("terminal.clipboardDenied") });
          setManualPasteText("");
          setManualPasteOpen(true);
        });
    } else {
      setManualPasteText("");
      setManualPasteOpen(true);
    }
  };

  const pointToTermCell = (clientX: number, clientY: number) => {
    const term = termRef.current;
    const el = containerRef.current;
    if (!term || !el) return null;
    const screen = el.querySelector(".xterm-screen") as HTMLElement | null;
    const rect = (screen ?? el).getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || term.cols <= 0 || term.rows <= 0) {
      return null;
    }
    const relX = Math.max(0, Math.min(rect.width - 1, clientX - rect.left));
    const relY = Math.max(0, Math.min(rect.height - 1, clientY - rect.top));
    const col = Math.max(
      0,
      Math.min(term.cols - 1, Math.floor((relX / rect.width) * term.cols))
    );
    const viewRow = Math.max(
      0,
      Math.min(term.rows - 1, Math.floor((relY / rect.height) * term.rows))
    );
    const bufferRow = term.buffer.active.viewportY + viewRow;
    return { col, bufferRow };
  };

  const selectWordAtCell = (
    cell: { col: number; bufferRow: number },
    enableHandles: boolean
  ) => {
    const term = termRef.current;
    if (!term) return;
    const line = term.buffer.active.getLine(cell.bufferRow);
    const lineText = line ? line.translateToString(true) : "";
    const bounds = extractWordBounds(lineText, cell.col);
    const range: SelectionRange = bounds
      ? {
          start: { col: bounds.start, row: cell.bufferRow },
          end: {
            col: Math.min(term.cols - 1, bounds.start + bounds.length - 1),
            row: cell.bufferRow,
          },
        }
      : {
          start: { col: cell.col, row: cell.bufferRow },
          end: { col: cell.col, row: cell.bufferRow },
        };
    applySelectionRange(range, enableHandles);
  };

  const openMenuAt = (
    clientX: number,
    clientY: number,
    cell: { col: number; bufferRow: number } | null
  ) => {
    const root = paneRootRef.current;
    if (!root) {
      setContextMenu({ x: 16, y: 40, cell });
      return;
    }
    const rect = root.getBoundingClientRect();
    const menuW = 176;
    const menuH = 236;
    const x = Math.max(8, Math.min(rect.width - menuW - 8, clientX - rect.left));
    const y = Math.max(36, Math.min(rect.height - menuH - 8, clientY - rect.top));
    setContextMenu({ x, y, cell });
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    const term = termRef.current;
    if (e.touches.length === 2) {
      clearLongPressTimer();
      if (longPressRef.current) {
        longPressRef.current.wasPinching = true;
      }
      longPressRef.current = null;
      if (isMobileRuntime()) {
        lockMobileTextarea(term);
      }
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = {
        dist: Math.hypot(dx, dy),
        fontSize: fontSizeRef.current,
      };
      return;
    }

    if (e.touches.length === 1) {
      const hadContextMenu = Boolean(contextMenu);
      const hadSelectionHandles = showSelectionHandlesRef.current;
      if (
        isMobileRuntime() &&
        term &&
        (!term.textarea || document.activeElement !== term.textarea)
      ) {
        lockMobileTextarea(term);
      }
      setContextMenu(null);
      const touch = e.touches[0];
      const cell = pointToTermCell(touch.clientX, touch.clientY);
      longPressRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        startTimeMs: Date.now(),
        moved: false,
        triggered: false,
        wasPinching: false,
        wasScrolling: false,
        hadSelectionHandles,
        hadContextMenu,
        cell,
      };
      clearLongPressTimer();
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const lp = longPressRef.current;
        if (!lp || lp.moved) return;
        lp.triggered = true;
        if (isMobileRuntime()) {
          lockMobileTextarea(termRef.current);
          termRef.current?.textarea?.blur();
        }
        try {
          navigator.vibrate?.(12);
        } catch {
          // Ignore unsupported vibrate API
        }
        openMenuAt(lp.lastX, lp.lastY, lp.cell);
      }, 450);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartRef.current) {
      clearLongPressTimer();
      longPressRef.current = null;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const scale = dist / Math.max(1, pinchStartRef.current.dist);
      const nextSize = Math.min(
        MAX_TERMINAL_FONT_SIZE,
        Math.max(
          MIN_TERMINAL_FONT_SIZE,
          Math.round(pinchStartRef.current.fontSize * scale)
        )
      );
      if (nextSize !== fontSizeRef.current) {
        setFontSize(nextSize);
      }
      return;
    }

    const lp = longPressRef.current;
    if (e.touches.length === 1 && lp) {
      const touch = e.touches[0];
      lp.lastX = touch.clientX;
      lp.lastY = touch.clientY;
      if (
        !lp.moved &&
        Math.hypot(touch.clientX - lp.startX, touch.clientY - lp.startY) > 10
      ) {
        lp.moved = true;
        clearLongPressTimer();
      }
    }
  };

  const handleTouchEnd = () => {
    const wasPinchingNow = Boolean(pinchStartRef.current);
    pinchStartRef.current = null;
    clearLongPressTimer();
    const lp = longPressRef.current;
    longPressRef.current = null;
    if (!lp) return;

    const now = Date.now();
    const durationMs = now - lp.startTimeMs;
    const isDoubleTap =
      !lp.moved &&
      !lp.triggered &&
      !lp.wasScrolling &&
      !wasPinchingNow &&
      !lp.wasPinching &&
      detectDoubleTap(lastTapRef.current, now, lp.lastX, lp.lastY);

    if (isDoubleTap) {
      lastTapRef.current = null;
      if (isMobileRuntime()) {
        lockMobileTextarea(termRef.current);
        termRef.current?.textarea?.blur();
      }
      const cell = lp.cell ?? pointToTermCell(lp.lastX, lp.lastY);
      if (cell) {
        selectWordAtCell(cell, true);
        try {
          navigator.vibrate?.(10);
        } catch {
          // Ignore unsupported vibrate API
        }
      }
      return;
    }

    if (lp.moved || lp.triggered || lp.wasScrolling || lp.wasPinching || wasPinchingNow) {
      return;
    }

    lastTapRef.current = {
      timeMs: now,
      clientX: lp.lastX,
      clientY: lp.lastY,
    };

    if (lp.hadSelectionHandles || showSelectionHandlesRef.current) {
      termRef.current?.clearSelection();
      clearSelectionHandles();
      return;
    }

    if (
      isMobileRuntime() &&
      shouldOpenMobileKeyboardOnTouchEnd({
        moved: lp.moved,
        longPressTriggered: lp.triggered,
        durationMs,
        wasPinching: lp.wasPinching || wasPinchingNow,
        wasScrolling: lp.wasScrolling,
        hadSelectionHandles: lp.hadSelectionHandles,
        hadContextMenu: lp.hadContextMenu,
        isDoubleTap: false,
      })
    ) {
      unlockAndFocusMobileTextarea(termRef.current);
    }
  };

  const handleTerminalContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cell = pointToTermCell(e.clientX, e.clientY);
    openMenuAt(e.clientX, e.clientY, cell);
  };

  const handleSelectionHandlePointerDown = (
    handle: HandleKind,
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    activeHandleDragRef.current = { pointerId: e.pointerId, handle };
  };

  const handleSelectionHandlePointerMove = (
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    const drag = activeHandleDragRef.current;
    const range = selectionRangeRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !range) return;
    e.preventDefault();
    e.stopPropagation();
    // Slight upward offset keeps the selected character visible above the finger
    const cell = pointToTermCell(e.clientX, e.clientY - 18);
    if (!cell) return;
    const updated = updateSelectionHandle(range, drag.handle, {
      col: cell.col,
      row: cell.bufferRow,
    });
    drag.handle = updated.activeHandle;
    applySelectionRange(updated.range, true);
  };

  const handleSelectionHandlePointerUp = (
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (activeHandleDragRef.current?.pointerId === e.pointerId) {
      activeHandleDragRef.current = null;
    }
    e.stopPropagation();
  };

  const runSearch = (direction: "next" | "prev") => {
    const addon = searchRef.current;
    if (!addon || !searchQuery) return;
    const opts = { caseSensitive, regex: regexSearch };
    if (direction === "next") {
      addon.findNext(searchQuery, opts);
    } else {
      addon.findPrevious(searchQuery, opts);
    }
  };

  const statusColor =
    session?.status === "connected"
      ? "bg-emerald-500"
      : session?.status === "reconnecting" || session?.status === "connecting"
        ? "bg-amber-400 animate-pulse"
        : session?.status === "error"
          ? "bg-rose-500"
          : "bg-slate-400";

  const isLightCanvas = !themePreset.isDark;

  return (
    <div
      ref={paneRootRef}
      onMouseDown={() => {
        onFocus();
        if (contextMenu) setContextMenu(null);
      }}
      onTouchStart={onFocus}
      className={`relative flex h-full w-full flex-col overflow-hidden rounded-2xl border transition ${
        isFocused
          ? "border-brand/70 shadow-[0_0_0_1px_rgba(37,99,235,0.22)]"
          : "border-line"
      }`}
      style={{ backgroundColor: themePreset.uiBg }}
    >
      {/* Pane Mini Toolbar */}
      <div
        className={`flex h-8 shrink-0 items-center justify-between border-b px-3 text-[11px] ${
          isLightCanvas
            ? "border-slate-200/90 bg-white/80 text-slate-700"
            : "border-white/10 bg-black/25 text-slate-200"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusColor}`} />
          <span className="truncate font-semibold">
            {session?.title || "Terminal"}
          </span>
          <span
            className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
              isLightCanvas
                ? "bg-slate-200/80 text-slate-600"
                : "bg-white/10 text-slate-300"
            }`}
          >
            {session?.protocol ?? "ssh"}
          </span>
          {session?.moshPort && (
            <span className="hidden font-mono text-[10px] text-amber-500 sm:inline">
              UDP:{session.moshPort}
            </span>
          )}
          <span
            className={`hidden font-mono text-[9px] uppercase sm:inline ${
              isLightCanvas ? "text-slate-400" : "text-slate-500"
            }`}
          >
            {rendererKind}
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            disabled={!hasSelection}
            onClick={(e) => {
              e.stopPropagation();
              handleCopySelection();
            }}
            title={t("terminal.copySelection")}
            aria-label={t("terminal.copySelection")}
            className={`rounded-md p-1 transition disabled:opacity-35 ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleRequestPaste();
            }}
            title={t("terminal.paste")}
            aria-label={t("terminal.paste")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSnippetModalOpen(true);
            }}
            title={t("terminal.runSnippet")}
            aria-label={t("terminal.runSnippet")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (session?.hostId) {
                openHostInSftp(session.hostId);
              } else {
                setActiveSection("sftp");
              }
            }}
            title={t("terminal.openSftp")}
            aria-label={t("terminal.openSftp")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <FolderSync className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSearchOpen((v) => !v);
            }}
            title={t("terminal.searchPlaceholder")}
            aria-label={t("terminal.searchPlaceholder")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <Search className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title={t("terminal.closePane")}
            aria-label={t("terminal.closePane")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-rose-500/15 hover:text-rose-600"
                : "text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
            }`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Search Overlay */}
      {searchOpen && (
        <div className="absolute right-3 top-10 z-20 flex items-center gap-1.5 rounded-xl border border-line bg-surface/95 px-2.5 py-1.5 shadow-card backdrop-blur-md">
          <Search
            className="h-3.5 w-3.5 shrink-0 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value) {
                searchRef.current?.findNext(e.target.value, {
                  caseSensitive,
                  regex: regexSearch,
                });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                runSearch(e.shiftKey ? "prev" : "next");
              } else if (e.key === "Escape") {
                setSearchOpen(false);
                if (!isMobileRuntime()) {
                  termRef.current?.focus();
                }
              }
            }}
            placeholder={t("terminal.searchPlaceholder")}
            className="w-36 bg-transparent text-xs text-ink placeholder-ink-muted outline-none sm:w-44"
          />
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
              caseSensitive
                ? "bg-brand-soft text-brand-text"
                : "text-ink-muted hover:bg-surface-hover"
            }`}
            title={t("terminal.caseSensitive")}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setRegexSearch((v) => !v)}
            className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
              regexSearch
                ? "bg-brand-soft text-brand-text"
                : "text-ink-muted hover:bg-surface-hover"
            }`}
            title={t("terminal.regex")}
          >
            .*
          </button>
          <button
            type="button"
            onClick={() => runSearch("prev")}
            className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
            title={t("terminal.prevMatch")}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => runSearch("next")}
            className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
            title={t("terminal.nextMatch")}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              if (!isMobileRuntime()) {
                termRef.current?.focus();
              }
            }}
            className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Terminal Floating Context Menu */}
      {contextMenu && (
        <div
          className="liquid-glass-pill absolute z-30 w-44 overflow-hidden rounded-2xl p-1 text-xs"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const term = termRef.current;
              const targetCell =
                contextMenu.cell ??
                (term
                  ? {
                      col: term.buffer.active.cursorX,
                      bufferRow:
                        term.buffer.active.cursorY + term.buffer.active.viewportY,
                    }
                  : null);
              setContextMenu(null);
              if (targetCell) {
                selectWordAtCell(targetCell, true);
              }
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-ink transition hover:bg-surface-hover"
          >
            <TextSelect className="h-3.5 w-3.5 text-brand-text" />
            <span>{t("terminal.select")}</span>
          </button>
          <button
            type="button"
            disabled={!hasSelection}
            onClick={() => {
              handleCopySelection();
              setContextMenu(null);
              clearSelectionHandles();
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-ink transition hover:bg-surface-hover disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5 text-ink-muted" />
            <span>{t("terminal.copySelection")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleRequestPaste();
            }}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left font-medium text-ink transition hover:bg-surface-hover"
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-ink-muted" />
            <span>{t("terminal.paste")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const term = termRef.current;
              if (term) {
                const row =
                  contextMenu.cell?.bufferRow ??
                  term.buffer.active.cursorY + term.buffer.active.viewportY;
                applySelectionRange(
                  {
                    start: { col: 0, row },
                    end: { col: Math.max(0, term.cols - 1), row },
                  },
                  true
                );
              }
              setContextMenu(null);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left font-medium text-ink transition hover:bg-surface-hover"
          >
            {t("terminal.selectLine")}
          </button>
          <button
            type="button"
            onClick={() => {
              termRef.current?.selectAll();
              clearSelectionHandles();
              setContextMenu(null);
            }}
            className="flex w-full items-center rounded-xl px-3 py-2 text-left font-medium text-ink transition hover:bg-surface-hover"
          >
            {t("terminal.selectAll")}
          </button>
          {hasSelection && (
            <button
              type="button"
              onClick={() => {
                termRef.current?.clearSelection();
                clearSelectionHandles();
                setContextMenu(null);
              }}
              className="flex w-full items-center rounded-xl px-3 py-2 text-left font-medium text-ink-secondary transition hover:bg-surface-hover"
            >
              {t("terminal.clearSelection")}
            </button>
          )}
        </div>
      )}

      {/* Multi-line Paste Safety Prompt */}
      {multilinePaste && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="liquid-glass-modal w-full max-w-md rounded-3xl p-4">
            <h3 className="text-sm font-bold text-ink">
              {t("terminal.pasteMultilineTitle", {
                count: multilinePaste.lineCount,
              })}
            </h3>
            <p className="mt-1 text-xs text-ink-secondary">
              {t("terminal.pasteMultilineDesc")}
            </p>
            <pre className="portus-selectable mt-3 max-h-36 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-[11px] text-ink">
              {multilinePaste.cleaned}
            </pre>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setMultilinePaste(null)}
                className="rounded-full border border-line bg-surface-muted px-3.5 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const text = multilinePaste.cleaned;
                  const stripped = multilinePaste.strippedTrailingNewlines;
                  setMultilinePaste(null);
                  writePastedText(text, stripped);
                }}
                className="rounded-full border border-amber-500/40 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300"
              >
                {t("terminal.pasteKeepMultiline")}
              </button>
              <button
                type="button"
                onClick={() => {
                  const flat = flattenMultilinePaste(multilinePaste.cleaned);
                  const stripped = multilinePaste.strippedTrailingNewlines;
                  setMultilinePaste(null);
                  writePastedText(flat, stripped);
                }}
                className="rounded-full bg-brand px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                {t("terminal.pasteSingleLine")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Paste Fallback Dialog */}
      {manualPasteOpen && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="liquid-glass-modal w-full max-w-md rounded-3xl p-4">
            <h3 className="text-sm font-bold text-ink">
              {t("terminal.pasteManualTitle")}
            </h3>
            <textarea
              autoFocus
              rows={4}
              value={manualPasteText}
              onChange={(e) => setManualPasteText(e.target.value)}
              placeholder={t("terminal.pasteManualPlaceholder")}
              className="mt-3 w-full rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-xs text-ink outline-none focus:border-brand"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setManualPasteOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-3.5 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                disabled={!manualPasteText}
                onClick={() => {
                  const raw = manualPasteText;
                  setManualPasteOpen(false);
                  setManualPasteText("");
                  handleSafePasteText(raw);
                }}
                className="rounded-full bg-brand px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {t("terminal.pasteManualAction")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Terminal Canvas Host + Selection Handle Overlay */}
      <div ref={hostWrapperRef} className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          onContextMenu={handleTerminalContextMenu}
          className="portus-xterm-host h-full w-full overflow-hidden"
        />

        {/* Floating Selection Action Bar */}
        {showSelectionHandles && hasSelection && (
          <div
            className="liquid-glass-pill absolute left-1/2 top-2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full px-2 py-1 text-xs"
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                handleCopySelection();
                clearSelectionHandles();
              }}
              className="inline-flex items-center gap-1 rounded-full bg-brand px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-brand-hover"
            >
              <Copy className="h-3 w-3" />
              <span>{t("terminal.copySelection")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                termRef.current?.selectAll();
                clearSelectionHandles();
              }}
              className="rounded-full px-2.5 py-1 text-[11px] font-medium text-ink transition hover:bg-surface-hover"
            >
              {t("terminal.selectAll")}
            </button>
            <button
              type="button"
              onClick={() => {
                termRef.current?.clearSelection();
                clearSelectionHandles();
              }}
              className="rounded-full p-1 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
              aria-label={t("terminal.clearSelection")}
              title={t("terminal.clearSelection")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Draggable Selection Start & End Handles */}
        {showSelectionHandles && handleCoords && (
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            {handleCoords.start.visible && (
              <div
                data-selection-handle="start"
                onPointerDown={(e) => handleSelectionHandlePointerDown("start", e)}
                onPointerMove={handleSelectionHandlePointerMove}
                onPointerUp={handleSelectionHandlePointerUp}
                onPointerCancel={handleSelectionHandlePointerUp}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
                style={{
                  left: `${handleCoords.start.x}px`,
                  top: `${handleCoords.start.y}px`,
                }}
                className="portus-selection-handle pointer-events-auto absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1 cursor-grab items-start justify-center active:cursor-grabbing"
              >
                <span className="h-4 w-4 rounded-full rounded-tr-sm border-2 border-white bg-brand shadow-md" />
              </div>
            )}
            {handleCoords.end.visible && (
              <div
                data-selection-handle="end"
                onPointerDown={(e) => handleSelectionHandlePointerDown("end", e)}
                onPointerMove={handleSelectionHandlePointerMove}
                onPointerUp={handleSelectionHandlePointerUp}
                onPointerCancel={handleSelectionHandlePointerUp}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
                style={{
                  left: `${handleCoords.end.x}px`,
                  top: `${handleCoords.end.y}px`,
                }}
                className="portus-selection-handle pointer-events-auto absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1 cursor-grab items-start justify-center active:cursor-grabbing"
              >
                <span className="h-4 w-4 rounded-full rounded-tl-sm border-2 border-white bg-brand shadow-md" />
              </div>
            )}
          </div>
        )}
      </div>

      {/* In-Pane Snippet Picker & Runner */}
      <PaneSnippetModal
        open={snippetModalOpen}
        sessionId={sessionId}
        paneTitle={session?.title || "Terminal"}
        onClose={() => setSnippetModalOpen(false)}
        onExecuted={() => {
          if (!isMobileRuntime()) {
            termRef.current?.focus();
          }
        }}
      />
    </div>
  );
};
