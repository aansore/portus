import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { useI18n } from "../i18n";
import {
  filterHostIconPresets,
  getHostIconPreset,
  HOST_ICON_CATEGORIES,
  type HostIconCategory,
  type HostIconId,
} from "../lib/hostIcons";
import { HostIconBadge } from "./HostIconBadge";

interface HostIconSelectProps {
  value: HostIconId;
  onChange: (id: HostIconId) => void;
  seed?: string;
  isNewHost?: boolean;
}

export const HostIconSelect: React.FC<HostIconSelectProps> = ({
  value,
  onChange,
  seed = "host",
  isNewHost = false,
}) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedPreset = getHostIconPreset(value);
  const selectedLabel =
    value === "default" ? t("hostModal.iconDefault") : selectedPreset.label;

  const groupedPresets = useMemo(() => {
    const filtered = filterHostIconPresets(query);
    return HOST_ICON_CATEGORIES.map((category) => ({
      category,
      items: filtered.filter((p) => p.category === category),
    })).filter((g) => g.items.length > 0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 10);
    const onPointerDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const categoryLabel = (category: HostIconCategory) => {
    switch (category) {
      case "system":
        return t("hostModal.iconCatSystem");
      case "linux":
        return t("hostModal.iconCatLinux");
      case "infra":
      default:
        return t("hostModal.iconCatInfra");
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) setQuery("");
        }}
        className="flex w-full items-center justify-between gap-2.5 rounded-2xl border border-line bg-surface-muted px-3 py-2 text-left transition hover:border-line-strong focus:border-brand focus:outline-none"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <HostIconBadge icon={value} seed={seed} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-semibold text-ink">
                {selectedLabel}
              </span>
              <span className="shrink-0 rounded-md bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                {value}
              </span>
            </div>
            {isNewHost && value === "default" && (
              <div className="truncate text-[10px] text-ink-muted">
                {t("hostModal.iconDefaultHint")}
              </div>
            )}
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-ink-muted transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className="liquid-glass-modal absolute left-0 right-0 z-40 mt-2 overflow-hidden rounded-2xl border border-line shadow-floating"
        >
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Search
              className="h-3.5 w-3.5 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("hostModal.iconSearchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder-ink-muted outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("hosts.clearFilter")}
                className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto p-1.5">
            {groupedPresets.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-ink-muted">
                {t("hostModal.iconNoMatch")}
              </div>
            ) : (
              groupedPresets.map((group) => (
                <div key={group.category} className="mb-1.5 last:mb-0">
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                    {categoryLabel(group.category)}
                  </div>
                  {group.items.map((preset) => {
                    const selected = value === preset.id;
                    const label =
                      preset.id === "default"
                        ? t("hostModal.iconDefault")
                        : preset.label;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onChange(preset.id);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition ${
                          selected
                            ? "bg-brand-soft text-brand-text"
                            : "text-ink hover:bg-surface-hover"
                        }`}
                      >
                        <HostIconBadge
                          icon={preset.id}
                          seed={seed}
                          size="xs"
                        />
                        <span className="min-w-0 flex-1 truncate text-xs font-medium">
                          {label}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-ink-muted">
                          {preset.id}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-brand-text" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
