import React, { useMemo, useState } from "react";
import { ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { terminalWrite } from "../lib/tauri";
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

const SPECIAL_KEY_SEQUENCES: Record<string, string> = {
  Esc: "\x1b",
  Tab: "\t",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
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
  const settings = usePortusStore((s) => s.settings);
  const saveSettings = usePortusStore((s) => s.saveSettings);

  const [editorOpen, setEditorOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");

  const keys = settings.virtualKeyboardKeys;
  const displayKeys = useMemo(() => {
    if (!keyboardOpen) return keys;
    const pinnedSet = new Set<string>(PINNED_IME_KEYS);
    return [...PINNED_IME_KEYS, ...keys.filter((k) => !pinnedSet.has(k))];
  }, [keyboardOpen, keys]);

  if (!visible) return null;

  const handleKeyPress = async (label: string) => {
    if (label === "Ctrl") {
      onToggleCtrl();
      onRefocusTerminal?.();
      return;
    }
    if (label === "Alt") {
      onToggleAlt();
      onRefocusTerminal?.();
      return;
    }
    if (!activeSessionId) {
      onRefocusTerminal?.();
      return;
    }

    let seq = SPECIAL_KEY_SEQUENCES[label] ?? label;
    if (stickyCtrl && seq.length === 1) {
      const code = seq.toUpperCase().charCodeAt(0);
      if (code >= 64 && code <= 95) {
        seq = String.fromCharCode(code - 64);
      }
    }
    if (stickyAlt && !seq.startsWith("\x1b")) {
      seq = `\x1b${seq}`;
    }
    if (stickyCtrl || stickyAlt) {
      onConsumeModifiers();
    }
    await terminalWrite(activeSessionId, seq);
    onRefocusTerminal?.();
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
        className={`flex shrink-0 items-center gap-1 overflow-x-auto border-t border-slate-700/90 bg-[#0e131d] px-2 py-1.5 ${
          keyboardOpen ? "shadow-[0_-4px_16px_rgba(0,0,0,0.45)]" : "pb-safe"
        }`}
      >
        {displayKeys.map((k) => {
          const isCtrlActive = k === "Ctrl" && stickyCtrl;
          const isAltActive = k === "Alt" && stickyAlt;
          const active = isCtrlActive || isAltActive;
          const isPrimaryNav =
            k === "Esc" || k === "Tab" || k === "Ctrl" || k === "Alt";
          return (
            <button
              key={k}
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.pointerType !== "touch") e.preventDefault();
              }}
              onClick={() => void handleKeyPress(k)}
              className={`min-w-[40px] shrink-0 rounded-md border px-2.5 py-1.5 font-mono text-xs font-medium transition active:scale-95 ${
                active
                  ? "border-sky-400 bg-sky-500/30 text-sky-100"
                  : isPrimaryNav
                    ? "border-slate-600/90 bg-[#1a2235] text-sky-200 hover:bg-[#222c44]"
                    : "border-slate-700/80 bg-[#161c2c] text-slate-200 hover:bg-[#1e263b]"
              }`}
            >
              {k}
            </button>
          );
        })}

        <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setEditorOpen(true)}
            title="Customize Virtual Keyboard Keys"
            className="shrink-0 rounded-md border border-slate-700/80 bg-[#111622] p-1.5 text-slate-400 hover:text-slate-200"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {keyboardOpen && onDismissKeyboard && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onDismissKeyboard}
              title="Hide Keyboard"
              aria-label="Hide Keyboard"
              className="shrink-0 rounded-md border border-slate-700/80 bg-[#111622] p-1.5 text-slate-300 hover:text-white"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#111622] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Customize Virtual Keyboard Bar
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4">
              <div className="mb-2 text-xs text-slate-400">
                Tap keys to toggle visibility in the floating bar:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Array.from(new Set([...PRESET_POOL, ...keys])).map((k) => {
                  const enabled = keys.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => void togglePoolKey(k)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs transition ${
                        enabled
                          ? "border-sky-500/50 bg-sky-500/20 text-sky-200"
                          : "border-slate-800 bg-[#0b0e14] text-slate-400"
                      }`}
                    >
                      {k}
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
                placeholder="Add custom key/char (e.g. $ or &)"
                className="flex-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                type="submit"
                className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
              >
                Add
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
