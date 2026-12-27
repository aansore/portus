import React from "react";
import { Cloud, Database, Router, Server } from "lucide-react";
import {
  getHostIconPreset,
  normalizeHostIcon,
  type HostIconId,
} from "../lib/hostIcons";

const FALLBACK_PALETTE = [
  "bg-blue-500/12 text-blue-600 dark:bg-blue-500/20 dark:text-blue-300",
  "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300",
  "bg-amber-500/12 text-amber-600 dark:bg-amber-500/20 dark:text-amber-300",
  "bg-violet-500/12 text-violet-600 dark:bg-violet-500/20 dark:text-violet-300",
  "bg-rose-500/12 text-rose-600 dark:bg-rose-500/20 dark:text-rose-300",
  "bg-cyan-500/12 text-cyan-600 dark:bg-cyan-500/20 dark:text-cyan-300",
];

function getFallbackTone(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i++) {
    sum = (sum * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_PALETTE[sum % FALLBACK_PALETTE.length];
}

const SIZE_MAP = {
  xs: { box: "h-6 w-6 rounded-lg", glyph: "h-3.5 w-3.5" },
  sm: { box: "h-8 w-8 rounded-xl", glyph: "h-4 w-4" },
  md: { box: "h-10 w-10 rounded-xl", glyph: "h-5 w-5" },
  lg: { box: "h-12 w-12 rounded-2xl", glyph: "h-6 w-6" },
} as const;

function renderGlyph(id: HostIconId, glyphClass: string): React.ReactNode {
  switch (id) {
    case "ubuntu":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <circle cx="12" cy="12" r="6.5" strokeDasharray="8.5 5" strokeLinecap="round" />
          <circle cx="12" cy="3.6" r="1.9" fill="currentColor" stroke="none" />
          <circle cx="4.7" cy="16.2" r="1.9" fill="currentColor" stroke="none" />
          <circle cx="19.3" cy="16.2" r="1.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "debian":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
          <path d="M12.5 20.2c-4.7 0-8.2-3.5-8.2-8.2 0-4.9 3.7-8.4 8.3-8.4 4.1 0 7.1 2.8 7.1 6.7 0 3.3-2.4 5.7-5.5 5.7-2.6 0-4.5-1.8-4.5-4.1 0-1.9 1.4-3.3 3.1-3.3 1.4 0 2.4 1 2.4 2.2 0 1-.8 1.7-1.7 1.7" />
        </svg>
      );
    case "archlinux":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="currentColor" aria-hidden="true">
          <path d="M12 2.5C10.9 5.3 9.7 7.4 8.6 9.3c.9.9 2 1.8 3.6 2.7-1.7-.7-3-1.4-4.2-2.2C6.4 12.6 4.7 15.8 2.8 20.9c2.7-1.6 5.2-2.7 7.4-3.1-.1-.6-.2-1.2-.2-1.8 0-1.9.9-3.3 2-3.3s2 1.4 2 3.3c0 .6-.1 1.2-.2 1.8 2.2.4 4.7 1.5 7.4 3.1-.5-1.4-1.1-2.7-1.6-3.9-.8-.6-1.7-1.2-3.1-1.8 1.1.3 1.9.6 2.6 1-3.2-6.6-5.2-10-7.1-13.7z" />
        </svg>
      );
    case "raspberrypi":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 7.5C9.5 4.2 6.8 3.7 5.8 5.2c-.8 1.2.4 3.2 3.4 3.4" />
          <path d="M12 7.5c2.5-3.3 5.2-3.8 6.2-2.3.8 1.2-.4 3.2-3.4 3.4" />
          <circle cx="9.6" cy="12" r="2.2" />
          <circle cx="14.4" cy="12" r="2.2" />
          <circle cx="7.9" cy="15.2" r="2.1" />
          <circle cx="12" cy="15.5" r="2.2" />
          <circle cx="16.1" cy="15.2" r="2.1" />
          <circle cx="10" cy="18.6" r="1.9" />
          <circle cx="14" cy="18.6" r="1.9" />
        </svg>
      );
    case "centos":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="1.2" />
          <rect x="6" y="6" width="12" height="12" rx="1.2" transform="rotate(45 12 12)" />
          <path d="M12 6v12M6 12h12" />
        </svg>
      );
    case "fedora":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
          <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5v2.5A6 6 0 0 1 14.5 20.5H8a4.5 4.5 0 1 1 0-9h8.5" />
          <path d="M12 15.5V9.2a2.7 2.7 0 0 1 5.4 0" />
        </svg>
      );
    case "alpine":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <polygon points="12,3 20.5,7.8 20.5,16.2 12,21 3.5,16.2 3.5,7.8" />
          <polyline points="6.5,15.5 10.6,9.5 13.8,14 15.6,11.6 18,15.5" />
        </svg>
      );
    case "kali":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 6.5c4.5 1 8.5 2.6 11.5 6.2 1.3 1.5 2.3 3.4 3.5 5.3" />
          <path d="M8.5 5.5c4 1 7.2 3.2 9 7.2" />
          <path d="M15.8 7.5l2.7-1.6M13.5 14.5l-5.8 3.2c1.8-2.6 3.5-4.3 5.8-5.7" />
        </svg>
      );
    case "linux":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9.2 7.5a2.8 2.8 0 0 1 5.6 0c0 2.5 2.7 4.7 2.7 8 0 2.7-2 4.3-5.5 4.3s-5.5-1.6-5.5-4.3c0-3.3 2.7-5.5 2.7-8z" />
          <circle cx="10.8" cy="7.4" r="0.6" fill="currentColor" stroke="none" />
          <circle cx="13.2" cy="7.4" r="0.6" fill="currentColor" stroke="none" />
          <path d="M10.2 9.4l1.8 1.2 1.8-1.2" />
          <path d="M7.8 19.6l2-.6M16.2 19.6l-2-.6" />
        </svg>
      );
    case "macos":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="currentColor" aria-hidden="true">
          <path d="M15.6 3.2c.1 1.4-.5 2.7-1.4 3.6-.9.9-2.2 1.6-3.5 1.5-.1-1.3.5-2.7 1.4-3.6.9-.9 2.3-1.5 3.5-1.5zM18.9 17c-.5 1.2-.8 1.7-1.5 2.8-1 1.5-2.4 3.4-4.1 3.4-1.5 0-1.9-1-4-1-2 0-2.5 1-4 1-1.7 0-3-1.7-4-3.2C.4 16.4-.2 12 1.4 9.5 2.5 7.8 4.4 6.8 6.2 6.8c1.7 0 2.8 1 4.2 1 1.4 0 2.2-1 4.2-1 1.6 0 3.3.9 4.4 2.4-3.9 2.1-3.3 7.6-.1 7.8z" transform="scale(0.84) translate(2.2, 0.2)" />
        </svg>
      );
    case "windows":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="currentColor" aria-hidden="true">
          <rect x="3.5" y="3.5" width="7.8" height="7.8" rx="1" />
          <rect x="12.7" y="3.5" width="7.8" height="7.8" rx="1" />
          <rect x="3.5" y="12.7" width="7.8" height="7.8" rx="1" />
          <rect x="12.7" y="12.7" width="7.8" height="7.8" rx="1" />
        </svg>
      );
    case "freebsd":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12.8" r="6.8" />
          <path d="M7.2 7.8L4.2 4.2l4.4 1.8" />
          <path d="M16.8 7.8l3-3.6-4.4 1.8" />
        </svg>
      );
    case "docker":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
          <rect x="6" y="10" width="3" height="2.6" />
          <rect x="9.5" y="10" width="3" height="2.6" />
          <rect x="13" y="10" width="3" height="2.6" />
          <rect x="9.5" y="6.8" width="3" height="2.6" />
          <path d="M3.2 13.5h15.2c1.1 0 1.8-.4 2.4-1.2.4 2.7-1 6.7-5.8 6.7H8.8c-4 0-5.8-2.3-5.6-5.5z" />
        </svg>
      );
    case "kubernetes":
      return (
        <svg viewBox="0 0 24 24" className={glyphClass} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polygon points="12,2.8 19.2,6.3 21,14 16,20.2 8,20.2 3,14 4.8,6.3" />
          <circle cx="12" cy="12" r="2.2" />
          <path d="M12 9.8V5.6M13.9 10.9l3.3-2M13.9 13.1l3.3 2M12 14.2v4.2M10.1 13.1l-3.3 2M10.1 10.9l-3.3-2" />
        </svg>
      );
    case "cloud":
      return <Cloud className={glyphClass} aria-hidden="true" />;
    case "database":
      return <Database className={glyphClass} aria-hidden="true" />;
    case "router":
      return <Router className={glyphClass} aria-hidden="true" />;
    default:
      return <Server className={glyphClass} aria-hidden="true" />;
  }
}

interface HostIconBadgeProps {
  icon?: string | null;
  groupColor?: string | null;
  seed?: string;
  size?: keyof typeof SIZE_MAP;
  className?: string;
}

export const HostIconBadge: React.FC<HostIconBadgeProps> = ({
  icon,
  groupColor,
  seed = "host",
  size = "md",
  className = "",
}) => {
  const iconId = normalizeHostIcon(icon);
  const preset = getHostIconPreset(iconId);
  const sz = SIZE_MAP[size];

  const isCustomIcon = iconId !== "default";
  const toneClass =
    isCustomIcon || groupColor ? "" : getFallbackTone(seed);
  const style: React.CSSProperties | undefined = isCustomIcon
    ? {
        backgroundColor: `${preset.color}20`,
        color: preset.color,
      }
    : groupColor
      ? {
          backgroundColor: `${groupColor}20`,
          color: groupColor,
        }
      : undefined;

  return (
    <div
      className={`flex shrink-0 items-center justify-center ${sz.box} ${toneClass} ${className}`}
      style={style}
      title={isCustomIcon ? preset.label : undefined}
    >
      {renderGlyph(iconId, sz.glyph)}
    </div>
  );
};
