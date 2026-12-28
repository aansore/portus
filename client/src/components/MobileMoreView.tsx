import React, { useLayoutEffect, useRef } from "react";
import {
  ChevronRight,
  Clock,
  Cloud,
  CloudOff,
  FileJson,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Network,
  Palette,
  RefreshCw,
  ShieldCheck,
  Sun,
  TerminalSquare,
  Users,
} from "lucide-react";
import { useI18n } from "../i18n";
import { getSyncButtonClasses, getSyncButtonState } from "../lib/syncUi";
import { usePortusStore } from "../store/usePortusStore";
import type { UiThemeMode } from "../types";
import { PortusLogo } from "./PortusLogo";

export const MobileMoreView: React.FC = () => {
  const { lang, t } = useI18n();
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const openMobileSettings = usePortusStore((s) => s.openMobileSettings);
  const keys = usePortusStore((s) => s.keys);
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const uiTheme = usePortusStore((s) => s.settings.uiTheme);
  const setUiTheme = usePortusStore((s) => s.setUiTheme);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const lockVault = usePortusStore((s) => s.lockVault);
  const platform = usePortusStore((s) => s.platform);

  const scrollRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef(false);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const saved = usePortusStore.getState().mobileMoreScrollTop;
    if (!el || saved <= 0) {
      restoredRef.current = true;
      return;
    }
    el.scrollTop = saved;
    const rafId = window.requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = saved;
      }
      restoredRef.current = true;
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!restoredRef.current) return;
    usePortusStore.getState().setMobileMoreScrollTop(e.currentTarget.scrollTop);
  };

  const navigateSub = (action: () => void) => {
    const top = scrollRef.current?.scrollTop ?? 0;
    usePortusStore.getState().setMobileMoreScrollTop(top);
    action();
  };

  const activeTunnels = tunnels.filter(
    (tun) => tunnelStats[tun.id]?.active
  ).length;

  const themeOptions: Array<{
    id: UiThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "system", label: t("theme.system"), icon: Monitor },
    { id: "light", label: t("theme.light"), icon: Sun },
    { id: "dark", label: t("theme.dark"), icon: Moon },
  ];

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="mobile-top-safe mobile-bottom-safe h-full w-full overflow-y-auto px-4"
    >
      {/* Header */}
      <div className="pb-4 pt-1">
        <h1 className="text-[28px] font-bold tracking-tight text-ink">
          {t("nav.more")}
        </h1>
      </div>

      <div className="mx-auto w-full max-w-xl space-y-6">
        {/* Keys & Security */}
        <section>
          <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {t("more.keysSecurity")}
          </h2>
          <div className="liquid-glass-card overflow-hidden rounded-3xl">
            <button
              type="button"
              onClick={() => navigateSub(() => setActiveSection("keychain"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <KeyRound className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.sshKeychain")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.sshKeychainDesc")}
                </span>
              </span>
              <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium tabular-nums text-ink-secondary">
                {keys.length}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            <button
              type="button"
              onClick={() => navigateSub(() => setActiveSection("tunnels"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Network className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.portForwarding")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.portForwardingDesc")}
                </span>
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
                  activeTunnels > 0
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-surface-muted text-ink-secondary"
                }`}
              >
                {activeTunnels > 0
                  ? `${activeTunnels}/${tunnels.length}`
                  : tunnels.length}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            <button
              type="button"
              onClick={() => navigateSub(() => openMobileSettings("password"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                <ShieldCheck className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("settings.changePwTitle")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.changePasswordDesc")}
                </span>
              </span>
              {syncStatus.mustChangePassword && (
                <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                  {t("more.actionRequired")}
                </span>
              )}
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            {syncStatus.role === "admin" && (
              <>
                <div className="mx-4 border-t border-line" />
                <button
                  type="button"
                  onClick={() => navigateSub(() => setActiveSection("admin"))}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400">
                    <Users className="h-[18px] w-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-ink">
                      {t("more.userManagement")}
                    </span>
                    <span className="block text-xs text-ink-muted">
                      {t("more.userManagementDesc")}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
                </button>
              </>
            )}
          </div>
        </section>

        {/* Appearance (device-local personalization) */}
        <section>
          <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {t("more.appearance")}
          </h2>
          <div className="liquid-glass-card overflow-hidden rounded-3xl">
            <button
              type="button"
              onClick={() => navigateSub(() => openMobileSettings("terminal"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                <TerminalSquare className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.terminalAppearance")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.terminalAppearanceDesc")}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            {/* Inline Theme 3-way switch */}
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="flex items-center gap-2.5 text-sm font-medium text-ink">
                <Palette className="h-4 w-4 text-ink-muted" />
                {t("theme.label")}
              </span>
              <div className="flex rounded-full bg-surface-muted p-0.5">
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = (uiTheme ?? "system") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void setUiTheme(opt.id)}
                      className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        active
                          ? "bg-surface-solid text-brand-text shadow-sm"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      <Icon className="h-3 w-3" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mx-4 border-t border-line" />

            {/* Inline Language toggle */}
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="flex items-center gap-2.5 text-sm font-medium text-ink">
                <Globe className="h-4 w-4 text-ink-muted" />
                {t("settings.languageLabel")}
              </span>
              <div className="flex rounded-full bg-surface-muted p-0.5">
                {(["en", "zh"] as const).map((code) => {
                  const active = lang === code;
                  return (
                    <button
                      key={code}
                      type="button"
                      onClick={() => void setLanguage(code)}
                      className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                        active
                          ? "bg-surface-solid text-brand-text shadow-sm"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      {code === "en" ? "EN" : "中文"}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* Session & About */}
        <section>
          <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {t("more.sessionAbout")}
          </h2>
          <div className="liquid-glass-card overflow-hidden rounded-3xl">
            <button
              type="button"
              onClick={() => navigateSub(() => openMobileSettings("session"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
                <Clock className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("settings.sessionTitle")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.sessionAutoLockDesc")}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            {(() => {
              const syncBtnState = getSyncButtonState(syncStatus);
              const isOffline = Boolean(
                syncStatus.offline || syncStatus.offlineReason === "auth_failed"
              );
              const pendingChanges = syncStatus.pendingChanges ?? 0;
              const reasonText =
                syncStatus.offlineReason === "timeout"
                  ? t("offline.reasonTimeout")
                  : syncStatus.offlineReason === "auth_failed"
                    ? t("offline.reasonAuthFailed")
                    : syncStatus.offlineReason === "network_offline"
                      ? t("offline.reasonNetworkOffline")
                      : syncStatus.offlineReason === "unreachable"
                        ? t("offline.reasonUnreachable")
                        : null;
              const lastSyncText = syncStatus.lastSyncedAt
                ? t("offline.lastSynced", {
                    time: new Date(syncStatus.lastSyncedAt).toLocaleString(),
                  })
                : t("offline.neverSynced");
              const errorText = syncStatus.lastError?.trim() || reasonText;
              const canRetry = Boolean(
                syncStatus.loggedIn || syncStatus.configured
              );

              return (
                <div
                  data-testid="more-e2ee-sync-row"
                  className="flex w-full items-start gap-3 px-4 py-3.5"
                >
                  <button
                    type="button"
                    onClick={() => navigateSub(() => openMobileSettings("sync"))}
                    className="flex min-w-0 flex-1 items-start gap-3 text-left transition hover:opacity-85"
                  >
                    <span
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        isOffline
                          ? "bg-amber-400/25 text-amber-700 dark:text-amber-300"
                          : syncStatus.loggedIn
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "bg-surface-muted text-ink-muted"
                      }`}
                    >
                      {isOffline || !syncStatus.loggedIn ? (
                        <CloudOff className="h-[18px] w-[18px]" />
                      ) : (
                        <Cloud className="h-[18px] w-[18px]" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[15px] font-semibold text-ink">
                          {t("more.e2eeSync")}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            isOffline
                              ? "bg-amber-400/25 text-amber-900 dark:text-amber-200"
                              : syncStatus.syncing
                                ? "bg-amber-400/25 text-amber-900 dark:text-amber-200"
                                : syncStatus.loggedIn
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-surface-muted text-ink-muted"
                          }`}
                        >
                          {syncStatus.syncing
                            ? t("nav.syncing")
                            : isOffline
                              ? t("offline.badge")
                              : syncStatus.loggedIn
                                ? t("nav.e2eeSynced")
                                : t("nav.localOnly")}
                        </span>
                        {pendingChanges > 0 && (
                          <span className="rounded-full bg-amber-400/25 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-amber-900 dark:text-amber-200">
                            {t("offline.pendingChanges", {
                              count: pendingChanges,
                            })}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-ink-muted">
                        {canRetry
                          ? `${syncStatus.email ? `${syncStatus.email} · ` : ""}${lastSyncText}`
                          : t("more.e2eeSyncDesc")}
                      </span>
                      {(isOffline || syncStatus.lastError) && errorText && (
                        <span className="block break-words text-[11px] leading-snug text-amber-800 dark:text-amber-200">
                          {errorText}
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="mt-0.5 flex shrink-0 items-center gap-1">
                    {canRetry && (
                      <button
                        type="button"
                        disabled={syncStatus.syncing}
                        onClick={() => void triggerSyncNow()}
                        title={
                          isOffline ? t("offline.retrySyncBtn") : t("more.syncNow")
                        }
                        aria-label={
                          isOffline ? t("offline.retrySyncBtn") : t("more.syncNow")
                        }
                        className={`flex h-8 w-8 items-center justify-center rounded-full transition ${getSyncButtonClasses(
                          syncBtnState,
                          "icon"
                        )}`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${
                            syncStatus.syncing ? "animate-spin" : ""
                          }`}
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigateSub(() => openMobileSettings("sync"))}
                      aria-label={t("more.e2eeSync")}
                      className="shrink-0 p-1 text-ink-muted hover:text-ink"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })()}

            <div className="mx-4 border-t border-line" />

            <button
              type="button"
              onClick={() => navigateSub(() => openMobileSettings("data"))}
              data-testid="more-data-portability-row"
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 text-teal-600 dark:text-teal-300">
                <FileJson className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.dataPortability")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.dataPortabilityDesc")}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            <button
              type="button"
              onClick={() => navigateSub(() => openMobileSettings("about"))}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <PortusLogo className="h-9 w-9 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.updatesAbout")}
                </span>
                <span className="block font-mono text-xs text-ink-muted">
                  Portus v{platform?.appVersion ?? "0.3.5"}
                </span>
              </span>
              <span className="rounded-full bg-surface-muted px-2.5 py-0.5 text-[11px] font-semibold text-ink-secondary">
                {syncStatus.loggedIn ? t("nav.e2eeSynced") : t("nav.localOnly")}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            <div className="mx-4 border-t border-line" />

            <button
              type="button"
              onClick={() => void lockVault()}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-rose-500/10 active:bg-rose-500/10"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                <Lock className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-rose-600 dark:text-rose-400">
                  {t("nav.lockVault")}
                </span>
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
};
