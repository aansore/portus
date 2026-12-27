import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import {
  ChevronDown,
  ChevronUp,
  Search,
  SplitSquareHorizontal,
  SplitSquareVertical,
  X,
} from "lucide-react";
import { terminalResize, terminalWrite } from "../lib/tauri";
import { TerminalKeyRepeatController } from "../lib/keyRepeat";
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
  const session = usePortusStore((s) => s.sessions[sessionId]);

  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const fitRafRef = useRef<number | null>(null);
  const resizeSendTimerRef = useRef<number | null>(null);
  const needsRefitRef = useRef(false);
  const scheduleFitRef = useRef<(debounceResizeMs?: number) => void>(() => {});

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

  const fontSizeRef = useRef(settings.fontSize);
  fontSizeRef.current = settings.fontSize;
  const setFontSizeRef = useRef(setFontSize);
  setFontSizeRef.current = setFontSize;
  const pinchStartRef = useRef<{ dist: number; fontSize: number } | null>(null);

  const themePreset = getTerminalTheme(settings.theme);

  // Initialize xterm instance once per pane/session
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const initialTheme = getTerminalTheme(
      usePortusStore.getState().settings.theme
    ).theme;
    const initialSettings = usePortusStore.getState().settings;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: normalizeCursorStyle(initialSettings.cursorStyle),
      allowProposedApi: true,
      scrollback: initialSettings.scrollback,
      fontFamily: initialSettings.fontFamily,
      fontSize: initialSettings.fontSize,
      theme: initialTheme,
      convertEol: false,
      macOptionIsMeta: true,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const webLinksAddon = new WebLinksAddon();

    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(webLinksAddon);
    term.open(el);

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
    if (typeof document !== "undefined" && "fonts" in document) {
      document.fonts
        .load(`${initialSettings.fontSize}px ${initialSettings.fontFamily}`)
        .then(() => {
          if (termRef.current !== term) return;
          term.clearTextureAtlas();
          scheduleFit(0);
        })
        .catch(() => {});
    }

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
      if (!copyOnSelectRef.current) return;
      const text = term.getSelection();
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
      if (helperTextarea) {
        helperTextarea.removeEventListener("keydown", handleTextareaKeyDown, true);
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
    if (term.options.fontFamily === settings.fontFamily) return;
    let active = true;
    term.options.fontFamily = settings.fontFamily;
    scheduleFitRef.current(80);
    if (typeof document !== "undefined" && "fonts" in document) {
      document.fonts
        .load(`${fontSizeRef.current}px ${settings.fontFamily}`)
        .then(() => {
          if (!active || termRef.current !== term) return;
          term.clearTextureAtlas();
          scheduleFitRef.current(80);
        })
        .catch(() => {});
    }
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

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = {
        dist: Math.hypot(dx, dy),
        fontSize: fontSizeRef.current,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartRef.current) {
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
    }
  };

  const handleTouchEnd = () => {
    pinchStartRef.current = null;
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
      onMouseDown={onFocus}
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

      {/* Terminal Canvas Host */}
      <div
        ref={containerRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="portus-xterm-host min-h-0 flex-1 overflow-hidden"
      />
    </div>
  );
};
