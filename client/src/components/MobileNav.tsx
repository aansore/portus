import React from "react";
import {
  Code2,
  FolderSync,
  MoreHorizontal,
  Server,
  TerminalSquare,
} from "lucide-react";
import { useI18n } from "../i18n";
import { usePortusStore } from "../store/usePortusStore";
import type { ActiveSection } from "../types";

const MORE_SECTIONS = new Set<ActiveSection>([
  "more",
  "keychain",
  "tunnels",
  "admin",
  "settings",
]);

export const MobileNav: React.FC = () => {
  const { t } = useI18n();
  const activeSection = usePortusStore((s) => s.activeSection);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const tabs = usePortusStore((s) => s.tabs);

  const items: Array<{
    id: ActiveSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    isActive: boolean;
  }> = [
    {
      id: "hosts",
      label: t("nav.hosts"),
      icon: Server,
      isActive: activeSection === "hosts",
    },
    {
      id: "terminal",
      label: t("nav.terminal"),
      icon: TerminalSquare,
      isActive: activeSection === "terminal",
    },
    {
      id: "sftp",
      label: t("nav.sftp"),
      icon: FolderSync,
      isActive: activeSection === "sftp",
    },
    {
      id: "snippets",
      label: t("nav.snippets"),
      icon: Code2,
      isActive: activeSection === "snippets",
    },
    {
      id: "more",
      label: t("nav.more"),
      icon: MoreHorizontal,
      isActive: MORE_SECTIONS.has(activeSection),
    },
  ];

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
      <nav
        aria-label={t("nav.workspaceTools")}
        className="pointer-events-auto flex w-full max-w-md items-center justify-around rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-1.5 shadow-[var(--shadow-floating)] backdrop-blur-xl"
      >
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-full py-1.5 text-[10px] font-semibold transition ${
                item.isActive
                  ? "bg-brand-soft text-brand-text"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              <div className="relative">
                <Icon className="h-[18px] w-[18px]" />
                {item.id === "terminal" && tabs.length > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold leading-none text-white shadow-sm">
                    {tabs.length > 99 ? "99+" : tabs.length}
                  </span>
                )}
              </div>
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
