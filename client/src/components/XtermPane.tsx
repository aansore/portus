import React, { useEffect, useRef, useState } from "react";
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
  Copy,
  Search,
  SplitSquareHorizontal,
  SplitSquareVertical,
  X,
} from "lucide-react";
import { terminalResize, terminalWrite } from "../lib/tauri";
import { TerminalKeyRepeatController } from "../lib/keyRepeat";
import {
  extractWordBounds,
  flattenMultilinePaste,
  sanitizeTerminalPaste,
} from "../lib/terminalClipboard";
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

interface XtermPaneProps {
  tabId: string;
  paneId: string;
  sessionId: string;
  isFocused: boolean;
  stickyCtrl: boolean;
  stickyAlt: boolean;
  onConsumeModifiers: () => void;
  onFocus: () => void;
  onSplitRight: () => void;
  onSplitDown: () => void;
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

export const XtermPane: React.FC<XtermPaneProps> = ({
  paneId,
  sessionId,
  isFocused,
  stickyCtrl,
  stickyAlt,
  onConsumeModifiers,
  onFocus,
  onSplitRight,
  onSplitDown,
  onClose,
}) => {
  const { t } = useI18n();
  const settings = usePortusStore((s) => s.settings);
  const setFontSize = usePortusStore((s) => s.setFontSize);
  const pushToast = usePortusStore((s) => s.pushToast);
  const session = usePortusStore((s) => s.sessions[sessionId]);

  const containerRef = useRef<HTMLDivElement>(null);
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
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [multilinePaste, setMultilinePaste] = useState<{
    cleaned: string;
    lineCount: number;
    strippedTrailingNewlines: boolean;
  } | null>(null);
  const [manualPasteOpen, setManualPasteOpen] = useState(false);
  const [manualPasteText, setManualPasteText] = useState("");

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
    active: boolean;
    anchorCol: number;
    anchorRow: number;
  } | null>(null);

  const themePreset = getTerminalTheme(settings.theme);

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

    // Load LigaturesAddon before WebglAddon so fontFeatureSettings applies to the WebGL texture atlas
    try {
      const ligaturesAddon = new LigaturesAddon();
      term.loadAddon(ligaturesAddon);
    } catch {
      // Non-fatal: continue without ligatures if unsupported by runtime/WebView
    }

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
          // ignore layout fit race during unmount
          return;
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
        term.focus();
      }
    };

    window.addEventListener("portus:viewport-change", handleViewportChange);
    window.addEventListener("portus:focus-terminal", handleFocusTerminal);

    return () => {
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

  // Split reactive option updates so font-size tweaks never rebuild texture atlas or reload fonts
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
      if (term && (!term.textarea || document.activeElement !== term.textarea)) {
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
      term.focus();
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

  const openMenuAt = (clientX: number, clientY: number) => {
    const root = paneRootRef.current;
    if (!root) {
      setContextMenu({ x: 16, y: 40 });
      return;
    }
    const rect = root.getBoundingClientRect();
    const menuW = 168;
    const menuH = 196;
    const x = Math.max(8, Math.min(rect.width - menuW - 8, clientX - rect.left));
    const y = Math.max(36, Math.min(rect.height - menuH - 8, clientY - rect.top));
    setContextMenu({ x, y });
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const selectRangeFromAnchor = (
    anchorCol: number,
    anchorRow: number,
    curCol: number,
    curRow: number
  ) => {
    const term = termRef.current;
    if (!term) return;
    let sRow = anchorRow;
    let sCol = anchorCol;
    let eRow = curRow;
    let eCol = curCol;
    if (eRow < sRow || (eRow === sRow && eCol < sCol)) {
      [sRow, eRow] = [eRow, sRow];
      [sCol, eCol] = [eCol, sCol];
    }
    const length = Math.max(1, (eRow - sRow) * term.cols + (eCol - sCol) + 1);
    term.select(sCol, sRow, length);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      clearLongPressTimer();
      longPressRef.current = null;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = {
        dist: Math.hypot(dx, dy),
        fontSize: fontSizeRef.current,
      };
      return;
    }

    if (e.touches.length === 1) {
      setContextMenu(null);
      const touch = e.touches[0];
      const cell = pointToTermCell(touch.clientX, touch.clientY);
      if (!cell) return;
      longPressRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        active: false,
        anchorCol: cell.col,
        anchorRow: cell.bufferRow,
      };
      clearLongPressTimer();
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const lp = longPressRef.current;
        const term = termRef.current;
        if (!lp || !term) return;
        lp.active = true;
        const line = term.buffer.active.getLine(lp.anchorRow);
        const lineText = line ? line.translateToString(true) : "";
        const bounds = extractWordBounds(lineText, lp.anchorCol);
        if (bounds) {
          lp.anchorCol = bounds.start;
          term.select(bounds.start, lp.anchorRow, bounds.length);
        } else {
          term.selectLines(lp.anchorRow, lp.anchorRow);
        }
        try {
          navigator.vibrate?.(12);
        } catch {
          // Ignore unsupported vibrate API
        }
      }, 480);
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
      if (!lp.active) {
        if (
          Math.hypot(touch.clientX - lp.startX, touch.clientY - lp.startY) > 10
        ) {
          clearLongPressTimer();
          longPressRef.current = null;
        }
      } else {
        const cell = pointToTermCell(touch.clientX, touch.clientY);
        if (cell) {
          selectRangeFromAnchor(
            lp.anchorCol,
            lp.anchorRow,
            cell.col,
            cell.bufferRow
          );
        }
      }
    }
  };

  const handleTouchEnd = () => {
    pinchStartRef.current = null;
    clearLongPressTimer();
    const lp = longPressRef.current;
    longPressRef.current = null;
    if (lp?.active) {
      openMenuAt(lp.lastX, lp.lastY);
    }
  };

  const handleTerminalContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenuAt(e.clientX, e.clientY);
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
              setSearchOpen((v) => !v);
            }}
            title={t("terminal.searchPlaceholder")}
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
              onSplitRight();
            }}
            title={t("terminal.splitRight")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <SplitSquareHorizontal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSplitDown();
            }}
            title={t("terminal.splitDown")}
            className={`rounded-md p-1 transition ${
              isLightCanvas
                ? "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
                : "text-slate-400 hover:bg-white/10 hover:text-slate-100"
            }`}
          >
            <SplitSquareVertical className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title={t("terminal.closePane")}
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
                termRef.current?.focus();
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
              termRef.current?.focus();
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
            disabled={!hasSelection}
            onClick={() => {
              handleCopySelection();
              setContextMenu(null);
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
                const row = term.buffer.active.cursorY + term.buffer.active.viewportY;
                term.selectLines(row, row);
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

      {/* Terminal Canvas Host */}
      <div
        ref={containerRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onContextMenu={handleTerminalContextMenu}
        className="portus-xterm-host min-h-0 flex-1 overflow-hidden"
      />
    </div>
  );
};
