import React, { useEffect, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { useI18n } from "../i18n";
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import { PortusLogo } from "./PortusLogo";

export const DesktopTitleBar: React.FC = () => {
  const { t } = useI18n();
  const platform = usePortusStore((s) => s.platform);
  const [maximized, setMaximized] = useState(false);

  const active = isTauriRuntime() && Boolean(platform?.isDesktop);
  const isMac = platform?.os === "macos";

  useEffect(() => {
    if (!active || isMac) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        const isMax = await win.isMaximized();
        if (!disposed) setMaximized(isMax);
        const fn = await win.onResized(async () => {
          try {
            const next = await win.isMaximized();
            if (!disposed) setMaximized(next);
          } catch {
            // ignore transient window queries
          }
        });
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch {
        // ignore if window API is unavailable
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [active, isMac]);

  if (!active) return null;

  const runWindowAction = async (
    action: "minimize" | "toggleMaximize" | "close"
  ) => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      if (action === "minimize") {
        await win.minimize();
      } else if (action === "toggleMaximize") {
        await win.toggleMaximize();
      } else {
        await win.close();
      }
    } catch {
      // ignore window control failures
    }
  };

  if (isMac) {
    return (
      <div
        data-tauri-drag-region
        className="flex h-[30px] w-full shrink-0 select-none items-center border-b border-line/60 bg-surface/75 pl-[76px] pr-3 backdrop-blur-md"
      >
        <span
          data-tauri-drag-region
          className="text-[11px] font-semibold tracking-tight text-ink-secondary"
        >
          Portus
        </span>
      </div>
    );
  }

  return (
    <div
      data-tauri-drag-region
      onDoubleClick={() => void runWindowAction("toggleMaximize")}
      className="flex h-[34px] w-full shrink-0 select-none items-center justify-between border-b border-line bg-surface/90 pl-3 pr-0 backdrop-blur-md"
    >
      <div
        data-tauri-drag-region
        className="flex min-w-0 flex-1 items-center gap-2"
      >
        <PortusLogo className="pointer-events-none h-4 w-4 shrink-0" />
        <span
          data-tauri-drag-region
          className="truncate text-[11px] font-semibold tracking-tight text-ink-secondary"
        >
          Portus
        </span>
      </div>

      <div className="flex h-full shrink-0 items-stretch">
        <button
          type="button"
          onClick={() => void runWindowAction("minimize")}
          title={t("window.minimize")}
          aria-label={t("window.minimize")}
          className="flex w-11 items-center justify-center text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void runWindowAction("toggleMaximize")}
          title={maximized ? t("window.restore") : t("window.maximize")}
          aria-label={maximized ? t("window.restore") : t("window.maximize")}
          className="flex w-11 items-center justify-center text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
        >
          {maximized ? (
            <Copy className="h-3 w-3" />
          ) : (
            <Square className="h-3 w-3" />
          )}
        </button>
        <button
          type="button"
          onClick={() => void runWindowAction("close")}
          title={t("window.close")}
          aria-label={t("window.close")}
          className="flex w-11 items-center justify-center text-ink-secondary transition hover:bg-rose-500 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
