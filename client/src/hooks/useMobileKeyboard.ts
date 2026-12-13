import { useEffect, useState } from "react";

export interface MobileKeyboardState {
  keyboardOpen: boolean;
  keyboardHeight: number;
  viewportHeight: number | null;
  viewportOffsetTop: number;
  nativeImeManaged: boolean;
}

declare global {
  interface Window {
    __PORTUS_IME_MANAGED__?: boolean;
  }
}

export function useMobileKeyboard(): MobileKeyboardState {
  const [state, setState] = useState<MobileKeyboardState>(() => ({
    keyboardOpen: false,
    keyboardHeight: 0,
    viewportHeight: null,
    viewportOffsetTop: 0,
    nativeImeManaged:
      typeof window !== "undefined" && Boolean(window.__PORTUS_IME_MANAGED__),
  }));

  useEffect(() => {
    if (typeof window === "undefined") return;

    let baselineHeight = Math.max(
      window.innerHeight,
      window.visualViewport?.height ?? window.innerHeight
    );

    const notifyViewportChange = () => {
      window.dispatchEvent(new Event("portus:viewport-change"));
    };

    const handleNativeIme = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ visible?: boolean; height?: number }>
      ).detail;
      const visible = Boolean(detail?.visible);
      const height = Math.max(0, Math.round(detail?.height ?? 0));
      window.__PORTUS_IME_MANAGED__ = true;
      setState({
        keyboardOpen: visible,
        keyboardHeight: height,
        viewportHeight: null,
        viewportOffsetTop: 0,
        nativeImeManaged: true,
      });
      requestAnimationFrame(notifyViewportChange);
    };

    const handleVisualViewport = () => {
      if (window.__PORTUS_IME_MANAGED__) {
        requestAnimationFrame(notifyViewportChange);
        return;
      }
      const vv = window.visualViewport;
      if (!vv) return;

      // Track baseline height when keyboard is closed (handles screen rotation)
      if (vv.height > baselineHeight || Math.abs(window.innerHeight - vv.height) < 40) {
        baselineHeight = Math.max(window.innerHeight, vv.height);
      }

      const kbHeight = Math.max(
        0,
        Math.round(baselineHeight - vv.height - vv.offsetTop)
      );
      const isOpen = kbHeight > 100;

      setState((prev) => {
        const nextHeight = isOpen ? Math.round(vv.height) : null;
        const nextOffsetTop = isOpen ? Math.round(vv.offsetTop) : 0;
        if (
          prev.keyboardOpen === isOpen &&
          prev.keyboardHeight === kbHeight &&
          prev.viewportHeight === nextHeight &&
          prev.viewportOffsetTop === nextOffsetTop &&
          !prev.nativeImeManaged
        ) {
          return prev;
        }
        return {
          keyboardOpen: isOpen,
          keyboardHeight: isOpen ? kbHeight : 0,
          viewportHeight: nextHeight,
          viewportOffsetTop: nextOffsetTop,
          nativeImeManaged: false,
        };
      });
      requestAnimationFrame(notifyViewportChange);
    };

    window.addEventListener("portus:ime", handleNativeIme);
    window.visualViewport?.addEventListener("resize", handleVisualViewport);
    window.visualViewport?.addEventListener("scroll", handleVisualViewport);
    window.addEventListener("resize", handleVisualViewport);

    return () => {
      window.removeEventListener("portus:ime", handleNativeIme);
      window.visualViewport?.removeEventListener("resize", handleVisualViewport);
      window.visualViewport?.removeEventListener("scroll", handleVisualViewport);
      window.removeEventListener("resize", handleVisualViewport);
    };
  }, []);

  return state;
}
