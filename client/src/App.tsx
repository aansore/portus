import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from "lucide-react";
import { AdminUsersView } from "./components/AdminUsersView";
import { BatchExecResultModal } from "./components/BatchExecResultModal";
import { CommandPalette } from "./components/CommandPalette";
import { DesktopTitleBar } from "./components/DesktopTitleBar";
import { HostsView } from "./components/HostsView";
import { KeychainView } from "./components/KeychainView";
import { MobileMoreView } from "./components/MobileMoreView";
import { MobileNav } from "./components/MobileNav";
import { PortForwardView } from "./components/PortForwardView";
import { PortusLogo } from "./components/PortusLogo";
import { SettingsView } from "./components/SettingsView";
import { SftpView } from "./components/SftpView";
import { Sidebar } from "./components/Sidebar";
import { SnippetsView } from "./components/SnippetsView";
import { TerminalWorkspace } from "./components/TerminalWorkspace";
import { UpdateModal } from "./components/UpdateModal";
import { VaultGate } from "./components/VaultGate";
import { useMobileKeyboard } from "./hooks/useMobileKeyboard";
import { useUpdater } from "./hooks/useUpdater";
import { useI18n } from "./i18n";
import {
  decideMobileBackAction,
  dismissTopBackOverlay,
  hasBackOverlays,
} from "./lib/mobileBackNav";
import {
  classifyLongPressTarget,
  shouldAllowContextMenu,
  shouldAllowSelection,
  shouldBlockMutation,
} from "./lib/mobileLongPress";
import {
  advanceNavTransition,
  createInitialNavTransition,
  type NavTransitionState,
} from "./lib/pageTransition";
import {
  isTauriRuntime,
  onAuthRevoked,
  vaultTouchActivity,
  vaultTryAutoUnlock,
} from "./lib/tauri";
import {
  applyUiThemeToDocument,
  getSystemPrefersDark,
  normalizeUiThemeMode,
  resolveUiTheme,
  syncAndroidSafeInsetsToDocument,
} from "./lib/theme";
import { SYNC_FAILURE_RETRY_COOLDOWN_MS } from "./lib/syncUi";
import { usePortusStore } from "./store/usePortusStore";

export const App: React.FC = () => {
  const { t } = useI18n();
  const bootstrapped = usePortusStore((s) => s.bootstrapped);
  const platform = usePortusStore((s) => s.platform);
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const isSyncLoggedIn = usePortusStore((s) => s.syncStatus.loggedIn);
  const isAdmin = usePortusStore((s) => s.syncStatus.role === "admin");
  const activeSection = usePortusStore((s) => s.activeSection);
  const mobileSettingsFocus = usePortusStore((s) => s.mobileSettingsFocus);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const uiTheme = usePortusStore((s) => s.settings.uiTheme);
  const bootstrap = usePortusStore((s) => s.bootstrap);
  const toasts = usePortusStore((s) => s.toasts);
  const dismissToast = usePortusStore((s) => s.dismissToast);
  const lastActivityRef = useRef<number>(Date.now());
  const lastPersistedActivityRef = useRef<number>(0);
  const lastHostsBackAtRef = useRef<number>(0);

  const [navTransition, setNavTransition] = useState<NavTransitionState>(() =>
    createInitialNavTransition(activeSection, mobileSettingsFocus)
  );
  const nextNavTransition = advanceNavTransition(
    navTransition,
    activeSection,
    mobileSettingsFocus
  );
  if (nextNavTransition !== navTransition) {
    setNavTransition(nextNavTransition);
  }
  const transitionClass = nextNavTransition.className;

  const updater = useUpdater();
  const {
    keyboardOpen,
    viewportHeight,
    viewportOffsetTop,
    nativeImeManaged,
  } = useMobileKeyboard();

  useEffect(() => {
    syncAndroidSafeInsetsToDocument();
  }, []);

  useEffect(() => {
    if (activeSection === "terminal") {
      const rafId = window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event("portus:viewport-change"));
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [activeSection]);

  useEffect(() => {
    const isMobileRuntime = () => {
      const plat = usePortusStore.getState().platform;
      if (plat?.isMobile) return true;
      return (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 767px)").matches
      );
    };
    const onContextMenu = (e: MouseEvent) => {
      if (!isMobileRuntime()) return;
      const kind = classifyLongPressTarget(e.target);
      if (shouldAllowContextMenu(kind)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onSelectStart = (e: Event) => {
      if (!isMobileRuntime()) return;
      const kind = classifyLongPressTarget(e.target);
      if (shouldAllowSelection(kind)) return;
      e.preventDefault();
    };
    const onDragStart = (e: DragEvent) => {
      if (!isMobileRuntime()) return;
      const kind = classifyLongPressTarget(e.target);
      if (shouldAllowSelection(kind)) return;
      e.preventDefault();
    };
    const onGuardMutation = (e: Event) => {
      const kind = classifyLongPressTarget(e.target);
      if (shouldBlockMutation(kind)) {
        e.preventDefault();
      }
    };
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("selectstart", onSelectStart, true);
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("beforeinput", onGuardMutation, true);
    window.addEventListener("cut", onGuardMutation, true);
    window.addEventListener("paste", onGuardMutation, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("selectstart", onSelectStart, true);
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("beforeinput", onGuardMutation, true);
      window.removeEventListener("cut", onGuardMutation, true);
      window.removeEventListener("paste", onGuardMutation, true);
    };
  }, []);

  useEffect(() => {
    const handleBack = (): "handled" | "exit" => {
      const state = usePortusStore.getState();
      const outcome = decideMobileBackAction({
        hasOverlay: hasBackOverlays(),
        unlocked: state.vaultStatus.unlocked,
        activeSection: state.activeSection,
        lastHostsBackAt: lastHostsBackAtRef.current,
        nowMs: Date.now(),
      });
      if (outcome.action === "dismiss_overlay") {
        dismissTopBackOverlay();
        return "handled";
      }
      if (outcome.action === "navigate") {
        lastHostsBackAtRef.current = 0;
        state.setActiveSection(outcome.section);
        return "handled";
      }
      if (outcome.action === "warn_exit") {
        lastHostsBackAtRef.current = outcome.lastBackAt;
        state.pushToast({
          kind: "info",
          title: t("nav.pressBackAgainToExit"),
        });
        return "handled";
      }
      if (outcome.action === "exit") {
        lastHostsBackAtRef.current = 0;
        if (
          state.vaultStatus.unlocked &&
          state.vaultStatus.lockTimeoutMinutes === 0
        ) {
          void state.lockVault();
        }
        return "exit";
      }
      return "exit";
    };

    const win = window as unknown as {
      __PORTUS_HANDLE_BACK__?: () => "handled" | "exit";
    };
    win.__PORTUS_HANDLE_BACK__ = handleBack;

    // For mobile Web / PWA browsers where native OnBackPressedCallback is absent.
    const isMobileWeb =
      !isTauriRuntime() &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 767px)").matches;
    if (isMobileWeb && !window.history.state?.portusGuard) {
      try {
        window.history.pushState({ portusGuard: true }, "");
      } catch {
        // Ignore restricted history APIs
      }
    }
    const onPopState = () => {
      if (!isMobileWeb) return;
      const result = handleBack();
      if (result === "handled") {
        try {
          window.history.pushState({ portusGuard: true }, "");
        } catch {
          // Ignore
        }
      }
    };
    window.addEventListener("popstate", onPopState);

    return () => {
      window.removeEventListener("popstate", onPopState);
      if (win.__PORTUS_HANDLE_BACK__ === handleBack) {
        delete win.__PORTUS_HANDLE_BACK__;
      }
    };
  }, [t]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    const mode = normalizeUiThemeMode(uiTheme);
    const syncDocumentTheme = () => {
      applyUiThemeToDocument(resolveUiTheme(mode, getSystemPrefersDark()));
    };
    syncDocumentTheme();
    if (
      mode !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => syncDocumentTheme();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, [uiTheme]);

  useEffect(() => {
    if (activeSection !== "more") return;
    const checkViewport = () => {
      if (window.innerWidth >= 768) {
        setActiveSection("settings");
      }
    };
    checkViewport();
    window.addEventListener("resize", checkViewport);
    return () => window.removeEventListener("resize", checkViewport);
  }, [activeSection, setActiveSection]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onAuthRevoked((ev) => {
      if (active) {
        void usePortusStore.getState().handleAuthRevoked(ev.reason);
      }
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!vaultStatus.unlocked) return;

    lastActivityRef.current = Date.now();
    lastPersistedActivityRef.current = Date.now();

    const recordActivity = () => {
      const now = Date.now();
      lastActivityRef.current = now;
      if (now - lastPersistedActivityRef.current >= 15_000) {
        lastPersistedActivityRef.current = now;
        void vaultTouchActivity().catch(() => {});
      }
    };

    const events: (keyof WindowEventMap)[] = [
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
    ];
    events.forEach((evt) =>
      window.addEventListener(evt, recordActivity, { passive: true })
    );

    const timer = window.setInterval(() => {
      if (vaultStatus.sessionExpiresAt) {
        const expMs = Date.parse(vaultStatus.sessionExpiresAt);
        if (Number.isFinite(expMs) && Date.now() >= expMs) {
          void vaultTryAutoUnlock()
            .then(() => usePortusStore.getState().refreshVaultStatus())
            .catch(() => {});
          return;
        }
      }
      const timeoutMins = vaultStatus.lockTimeoutMinutes;
      if (typeof timeoutMins === "number" && timeoutMins > 0) {
        if (Date.now() - lastActivityRef.current >= timeoutMins * 60_000) {
          const store = usePortusStore.getState();
          store.pushToast({
            kind: "info",
            title: t("common.sessionLockedIdle"),
          });
          void store.lockVault();
        }
      }
    }, 10_000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, recordActivity));
      window.clearInterval(timer);
    };
  }, [
    vaultStatus.unlocked,
    vaultStatus.lockTimeoutMinutes,
    vaultStatus.sessionExpiresAt,
    t,
  ]);

  useEffect(() => {
    const syncConfigured = usePortusStore.getState().syncStatus.configured;
    if (!vaultStatus.unlocked || (!isSyncLoggedIn && !syncConfigured)) return;

    let lastTriggerMs = 0;
    const triggerCatchUp = (minGapMs = 3_000) => {
      const { syncStatus } = usePortusStore.getState();
      const effectiveGap =
        syncStatus.offline || Boolean(syncStatus.lastError)
          ? Math.max(minGapMs, SYNC_FAILURE_RETRY_COOLDOWN_MS)
          : minGapMs;
      const now = Date.now();
      if (now - lastTriggerMs < effectiveGap) return;
      lastTriggerMs = now;
      void usePortusStore.getState().backgroundSync();
    };

    const onFocus = () => triggerCatchUp(3_000);
    const onOnline = () => triggerCatchUp(1_000);
    const onOffline = () => {
      usePortusStore.getState().markNetworkOffline();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerCatchUp(3_000);
      }
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);

    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const wsOk = usePortusStore.getState().syncStatus.wsConnected;
      triggerCatchUp(wsOk ? 60_000 : SYNC_FAILURE_RETRY_COOLDOWN_MS);
    }, SYNC_FAILURE_RETRY_COOLDOWN_MS);

    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.clearInterval(timer);
    };
  }, [vaultStatus.unlocked, isSyncLoggedIn]);

  const rootViewportStyle: React.CSSProperties | undefined =
    !nativeImeManaged && viewportHeight !== null
      ? {
          position: "fixed",
          top: `${viewportOffsetTop}px`,
          left: 0,
          right: 0,
          height: `${viewportHeight}px`,
        }
      : undefined;

  const isFramelessDesktop =
    isTauriRuntime() && Boolean(platform?.isDesktop) && platform?.os !== "macos";

  return (
    <div
      style={rootViewportStyle}
      className={`portus-canvas relative flex h-[100dvh] w-screen flex-col overflow-hidden text-ink transition-colors duration-150 ${
        isFramelessDesktop ? "ring-1 ring-inset ring-line" : ""
      }`}
    >
      <DesktopTitleBar />
      <div className="relative min-h-0 flex-1 overflow-hidden">
      {!bootstrapped ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3">
          <PortusLogo className="h-12 w-12 animate-pulse" />
          <span className="text-xs font-medium tracking-wide text-ink-muted">
            {t("common.initializing")}
          </span>
        </div>
      ) : !vaultStatus.unlocked ? (
        <div className="portus-page-fade h-full w-full">
          <VaultGate />
        </div>
      ) : (
        <div className="flex h-full w-full flex-col md:flex-row">
          <Sidebar />

          <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {activeSection === "hosts" && (
              <div key="hosts" className={`h-full w-full ${transitionClass}`}>
                <HostsView />
              </div>
            )}
            <div
              className={`h-full w-full ${
                activeSection === "terminal"
                  ? `block ${transitionClass}`
                  : "hidden"
              }`}
            >
              <TerminalWorkspace keyboardOpen={keyboardOpen} />
            </div>
            <div
              className={`h-full w-full ${
                activeSection === "sftp" ? `block ${transitionClass}` : "hidden"
              }`}
            >
              <SftpView />
            </div>
            {activeSection === "keychain" && (
              <div key="keychain" className={`h-full w-full ${transitionClass}`}>
                <KeychainView />
              </div>
            )}
            {activeSection === "tunnels" && (
              <div key="tunnels" className={`h-full w-full ${transitionClass}`}>
                <PortForwardView />
              </div>
            )}
            {activeSection === "snippets" && (
              <div key="snippets" className={`h-full w-full ${transitionClass}`}>
                <SnippetsView />
              </div>
            )}
            {activeSection === "admin" && isAdmin && (
              <div key="admin" className={`h-full w-full ${transitionClass}`}>
                <AdminUsersView />
              </div>
            )}
            {activeSection === "more" && (
              <div key="more" className={`h-full w-full ${transitionClass}`}>
                <MobileMoreView />
              </div>
            )}
            {activeSection === "settings" && (
              <div
                key={`settings-${mobileSettingsFocus}`}
                className={`h-full w-full ${transitionClass}`}
              >
                <SettingsView updater={updater} />
              </div>
            )}
          </main>

          {!keyboardOpen && <MobileNav />}
          <CommandPalette />
          <BatchExecResultModal />
          <UpdateModal updater={updater} />
        </div>
      )}

      {/* Toast Notification Stack */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-[calc(5.75rem+var(--portus-safe-bottom))] right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 md:bottom-4">
          {toasts.map((toast) => {
            const Icon =
              toast.kind === "success"
                ? CheckCircle2
                : toast.kind === "error"
                  ? AlertCircle
                  : toast.kind === "warning"
                    ? AlertTriangle
                    : Info;
            const tone =
              toast.kind === "success"
                ? "border-emerald-500/35 text-emerald-600 dark:text-emerald-300"
                : toast.kind === "error"
                  ? "border-rose-500/35 text-rose-600 dark:text-rose-300"
                  : toast.kind === "warning"
                    ? "border-amber-500/35 text-amber-600 dark:text-amber-300"
                    : "border-sky-500/35 text-sky-600 dark:text-sky-300";

            return (
              <div
                key={toast.id}
                className={`liquid-glass-pill pointer-events-auto flex items-start gap-2.5 rounded-2xl p-3 ${tone}`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-ink">
                    {toast.title}
                  </div>
                  {toast.message && (
                    <div className="mt-0.5 break-words text-[11px] text-ink-secondary">
                      {toast.message}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="rounded-md p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
};

export default App;
