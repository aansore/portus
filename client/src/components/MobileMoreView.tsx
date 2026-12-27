import React from "react";
import {
  ChevronRight,
  Cloud,
  CloudOff,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Network,
  Palette,
  RefreshCw,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import { useI18n } from "../i18n";
import { usePortusStore } from "../store/usePortusStore";
import type { UiThemeMode } from "../types";
import { PortusLogo } from "./PortusLogo";

export const MobileMoreView: React.FC = () => {
  const { lang, t } = useI18n();
  const setLanguage = usePortusStore((s) => s.setLanguage);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const keys = usePortusStore((s) => s.keys);
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const uiTheme = usePortusStore((s) => s.settings.uiTheme);
  const setUiTheme = usePortusStore((s) => s.setUiTheme);
  const triggerSyncNow = usePortusStore((s) => s.triggerSyncNow);
  const lockVault = usePortusStore((s) => s.lockVault);
  const platform = usePortusStore((s) => s.platform);

  const activeTunnels = tunnels.filter((tun) => tunnelStats[tun.id]?.active).length;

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
    <div className="pt-safe flex h-full w-full flex-col overflow-y-auto bg-canvas px-4 pb-28">
      {/* Header */}
      <div className="pb-4 pt-3">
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
          <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
            <button
              type="button"
              onClick={() => setActiveSection("keychain")}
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
              onClick={() => setActiveSection("tunnels")}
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
                {activeTunnels > 0 ? `${activeTunnels}/${tunnels.length}` : tunnels.length}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" />
            </button>

            {syncStatus.role === "admin" && (
              <>
                <div className="mx-4 border-t border-line" />
                <button
                  type="button"
                  onClick={() => setActiveSection("admin")}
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

        {/* Sync & Appearance */}
        <section>
          <h2 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {t("more.syncAppearance")}
          </h2>
          <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
            <button
              type="button"
              onClick={() => setActiveSection("settings")}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-text">
                <Settings className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {t("more.appearanceSync")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {t("more.appearanceSyncDesc")}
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
                          ? "bg-surface text-brand-text shadow-sm"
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
                          ? "bg-surface text-brand-text shadow-sm"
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
          <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
            <button
              type="button"
              onClick={() => {
                if (syncStatus.loggedIn) {
                  void triggerSyncNow();
                } else {
                  setActiveSection("settings");
                }
              }}
              disabled={syncStatus.syncing}
              className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition hover:bg-surface-hover active:bg-surface-hover disabled:opacity-60"
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  syncStatus.loggedIn
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-surface-muted text-ink-muted"
                }`}
              >
                {syncStatus.syncing ? (
                  <RefreshCw className="h-[18px] w-[18px] animate-spin" />
                ) : syncStatus.loggedIn ? (
                  <Cloud className="h-[18px] w-[18px]" />
                ) : (
                  <CloudOff className="h-[18px] w-[18px]" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-ink">
                  {syncStatus.loggedIn ? t("more.syncNow") : t("nav.localOnly")}
                </span>
                <span className="block text-xs text-ink-muted">
                  {syncStatus.syncing
                    ? t("nav.syncing")
                    : syncStatus.loggedIn
                      ? syncStatus.email || t("nav.e2eeSynced")
                      : t("nav.configureSyncTooltip")}
                </span>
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

            <div className="mx-4 border-t border-line" />

            <div className="flex items-center gap-3 px-4 py-3.5">
              <PortusLogo className="h-9 w-9 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-bold text-ink">Portus</div>
                <div className="font-mono text-xs text-ink-muted">
                  v{platform?.appVersion ?? "0.2.7"}
                </div>
              </div>
              <span className="rounded-full bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-ink-secondary">
                {syncStatus.loggedIn ? t("nav.e2eeSynced") : t("nav.localOnly")}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
