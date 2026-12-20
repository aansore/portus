import { useCallback, useEffect, useRef, useState } from "react";
import { tStore } from "../i18n/core";
import {
  appPlatformInfo,
  appRelaunch,
  isTauriRuntime,
  onUpdaterProgress,
  updaterCheck,
  updaterDownloadAndInstall,
} from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { UpdateInfo, UpdaterProgressEvent } from "../types";

export interface UpdaterController {
  checking: boolean;
  installing: boolean;
  updateInfo: UpdateInfo | null;
  progress: UpdaterProgressEvent | null;
  modalOpen: boolean;
  error: string | null;
  statusMessage: string | null;
  setModalOpen: (open: boolean) => void;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  restartNow: () => Promise<void>;
}

export function useUpdater(): UpdaterController {
  const autoCheckUpdates = usePortusStore(
    (s) => s.settings.autoCheckUpdates
  );
  const customUpdaterUrl = usePortusStore(
    (s) => s.settings.customUpdaterUrl
  );
  const unlocked = usePortusStore((s) => s.vaultStatus.unlocked);
  const settingsLoaded = usePortusStore((s) => s.settingsLoaded);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<UpdaterProgressEvent | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const didStartupCheck = useRef(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    onUpdaterProgress((evt) => {
      setProgress(evt);
      if (evt.status === "error") {
        setInstalling(false);
        setError(evt.error || tStore("updater.downloadFailedMsg"));
      } else if (evt.status === "ready") {
        setInstalling(false);
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      unlisten?.();
    };
  }, []);

  const checkForUpdates = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent ?? false;
      setChecking(true);
      setError(null);
      if (!silent) {
        setStatusMessage(null);
      }
      try {
        const info = await appPlatformInfo();
        if (info.isMobile || !info.isDesktop) {
          setUpdateInfo({
            supported: false,
            available: false,
            currentVersion: info.appVersion,
          });
          if (!silent) {
            setStatusMessage(tStore("updater.disabledMobile"));
          }
          return;
        }

        const serverUrl = customUpdaterUrl.trim() || null;
        const result = await updaterCheck(serverUrl);
        setUpdateInfo(result);

        if (!result.supported) {
          if (!silent) {
            setStatusMessage(
              isTauriRuntime()
                ? tStore("updater.notEnabledBuild")
                : tStore("updater.desktopOnly")
            );
          }
          return;
        }

        if (result.available) {
          setModalOpen(true);
          setStatusMessage(
            tStore("updater.updateAvailableMsg", {
              version: result.version ?? "new",
            })
          );
        } else if (!silent) {
          const msg = tStore("updater.upToDateMsg", {
            version: result.currentVersion ?? info.appVersion,
          });
          setStatusMessage(msg);
          pushToast({
            kind: "info",
            title: tStore("updater.noUpdatesTitle"),
            message: msg,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!silent) {
          setError(msg);
          pushToast({
            kind: "error",
            title: tStore("updater.checkFailedTitle"),
            message: msg,
          });
        }
      } finally {
        setChecking(false);
      }
    },
    [customUpdaterUrl, pushToast]
  );

  useEffect(() => {
    if (!unlocked) {
      didStartupCheck.current = false;
      return;
    }
    if (!settingsLoaded || didStartupCheck.current || !autoCheckUpdates) return;
    didStartupCheck.current = true;

    let cancelled = false;
    appPlatformInfo()
      .then((info) => {
        if (cancelled) return;
        if (info.isDesktop && !info.isMobile && isTauriRuntime()) {
          void checkForUpdates({ silent: true });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [unlocked, settingsLoaded, autoCheckUpdates, checkForUpdates]);

  const downloadAndInstall = useCallback(async () => {
    setInstalling(true);
    setError(null);
    setProgress({
      downloaded: 0,
      total: null,
      status: "downloading",
      error: null,
    });
    try {
      const serverUrl = customUpdaterUrl.trim() || null;
      await updaterDownloadAndInstall(serverUrl);
      setProgress((prev) => ({
        downloaded: prev?.downloaded ?? 0,
        total: prev?.total ?? null,
        status: "ready",
        error: null,
      }));
      setInstalling(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setInstalling(false);
      setProgress({
        downloaded: 0,
        total: null,
        status: "error",
        error: msg,
      });
    }
  }, [customUpdaterUrl]);

  const restartNow = useCallback(async () => {
    try {
      await appRelaunch();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      pushToast({
        kind: "error",
        title: tStore("updater.relaunchFailed"),
        message: msg,
      });
    }
  }, [pushToast]);

  return {
    checking,
    installing,
    updateInfo,
    progress,
    modalOpen,
    error,
    statusMessage,
    setModalOpen,
    checkForUpdates,
    downloadAndInstall,
    restartNow,
  };
}
