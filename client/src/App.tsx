import React, { useEffect } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Anchor,
  CheckCircle2,
  Info,
  X,
} from "lucide-react";
import { AdminUsersView } from "./components/AdminUsersView";
import { CommandPalette } from "./components/CommandPalette";
import { HostsView } from "./components/HostsView";
import { KeychainView } from "./components/KeychainView";
import { MobileHeader, MobileNav } from "./components/MobileNav";
import { PortForwardView } from "./components/PortForwardView";
import { SettingsView } from "./components/SettingsView";
import { SftpView } from "./components/SftpView";
import { Sidebar } from "./components/Sidebar";
import { SnippetsView } from "./components/SnippetsView";
import { TerminalWorkspace } from "./components/TerminalWorkspace";
import { UpdateModal } from "./components/UpdateModal";
import { VaultGate } from "./components/VaultGate";
import { useMobileKeyboard } from "./hooks/useMobileKeyboard";
import { useUpdater } from "./hooks/useUpdater";
import { usePortusStore } from "./store/usePortusStore";

export const App: React.FC = () => {
  const bootstrapped = usePortusStore((s) => s.bootstrapped);
  const vaultStatus = usePortusStore((s) => s.vaultStatus);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const activeSection = usePortusStore((s) => s.activeSection);
  const bootstrap = usePortusStore((s) => s.bootstrap);
  const toasts = usePortusStore((s) => s.toasts);
  const dismissToast = usePortusStore((s) => s.dismissToast);

  const updater = useUpdater();
  const {
    keyboardOpen,
    viewportHeight,
    viewportOffsetTop,
    nativeImeManaged,
  } = useMobileKeyboard();

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const hideMobileChromeForTerminalIme =
    keyboardOpen && activeSection === "terminal";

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

  return (
    <div
      style={rootViewportStyle}
      className="relative h-[100dvh] w-screen overflow-hidden bg-[#0b0e14] text-slate-100"
    >
      {!bootstrapped ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
            <Anchor className="h-6 w-6 animate-pulse" />
          </div>
          <span className="text-xs font-medium tracking-wide text-slate-400">
            Initializing Portus Workspace...
          </span>
        </div>
      ) : !vaultStatus.unlocked ? (
        <VaultGate />
      ) : (
        <div className="flex h-full w-full flex-col md:flex-row">
          <Sidebar />
          {!hideMobileChromeForTerminalIme && <MobileHeader />}

          <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            {activeSection === "hosts" && <HostsView />}
            <div
              className={`h-full w-full ${
                activeSection === "terminal" ? "block" : "hidden"
              }`}
            >
              <TerminalWorkspace keyboardOpen={keyboardOpen} />
            </div>
            <div
              className={`h-full w-full ${
                activeSection === "sftp" ? "block" : "hidden"
              }`}
            >
              <SftpView />
            </div>
            {activeSection === "keychain" && <KeychainView />}
            {activeSection === "tunnels" && <PortForwardView />}
            {activeSection === "snippets" && <SnippetsView />}
            {activeSection === "admin" && syncStatus.role === "admin" && (
              <AdminUsersView />
            )}
            {activeSection === "settings" && (
              <SettingsView updater={updater} />
            )}
          </main>

          {!keyboardOpen && <MobileNav />}
          <CommandPalette />
          <UpdateModal updater={updater} />
        </div>
      )}

      {/* Toast Notification Stack */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-16 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 md:bottom-4">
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
                ? "border-emerald-500/40 text-emerald-300"
                : toast.kind === "error"
                  ? "border-rose-500/40 text-rose-300"
                  : toast.kind === "warning"
                    ? "border-amber-500/40 text-amber-300"
                    : "border-sky-500/40 text-sky-300";

            return (
              <div
                key={toast.id}
                className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-[#111622]/95 p-3 shadow-2xl backdrop-blur ${tone}`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-slate-100">
                    {toast.title}
                  </div>
                  {toast.message && (
                    <div className="mt-0.5 break-words text-[11px] text-slate-400">
                      {toast.message}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="rounded p-0.5 text-slate-500 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default App;
