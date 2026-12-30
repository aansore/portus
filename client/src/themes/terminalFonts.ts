import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource/source-code-pro/400.css";
import "@fontsource/source-code-pro/500.css";
import "@fontsource/source-code-pro/700.css";
import "hack-font/build/web/hack.css";
import "@fontsource/fira-code/400.css";
import "@fontsource/fira-code/500.css";
import "@fontsource/fira-code/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@azurity/pure-nerd-font/pure-nerd-font.css";

export {
  DEFAULT_FONT_FAMILY,
  NERD_FONT_FAMILY,
  EMOJI_FONT_FALLBACKS,
  buildTerminalFontFamily,
} from "../lib/terminalFontFamily";

export interface TerminalFontPreset {
  id: string;
  label: string;
  badge: string;
  family: string;
  primaryName: string;
}

export const TERMINAL_FONT_PRESETS: TerminalFontPreset[] = [
  {
    id: "jetbrains-mono",
    label: "JetBrains Mono",
    badge: "Built-in",
    family: '"JetBrains Mono", monospace',
    primaryName: "JetBrains Mono",
  },
  {
    id: "consolas",
    label: "Consolas",
    badge: "System + Fallback",
    family: '"Consolas", "Cascadia Mono", "Source Code Pro", monospace',
    primaryName: "Consolas",
  },
  {
    id: "source-code-pro",
    label: "Source Code Pro",
    badge: "Built-in",
    family: '"Source Code Pro", monospace',
    primaryName: "Source Code Pro",
  },
  {
    id: "hack",
    label: "Hack",
    badge: "Built-in",
    family: '"Hack", monospace',
    primaryName: "Hack",
  },
  {
    id: "fira-code",
    label: "Fira Code",
    badge: "Built-in",
    family: '"Fira Code", monospace',
    primaryName: "Fira Code",
  },
  {
    id: "ibm-plex-mono",
    label: "IBM Plex Mono",
    badge: "Built-in",
    family: '"IBM Plex Mono", monospace',
    primaryName: "IBM Plex Mono",
  },
  {
    id: "system-mono",
    label: "System Monospace",
    badge: "System",
    family:
      'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    primaryName: "monospace",
  },
];

export function matchFontPreset(fontFamily: string): string {
  const normalized = fontFamily.trim().toLowerCase();
  const exact = TERMINAL_FONT_PRESETS.find(
    (p) => p.family.toLowerCase() === normalized
  );
  if (exact) return exact.id;

  const byPrimary = TERMINAL_FONT_PRESETS.find((p) => {
    const first = normalized.split(",")[0]?.replace(/['"]/g, "").trim() ?? "";
    return (
      first === p.primaryName.toLowerCase() ||
      (p.id === "jetbrains-mono" && normalized === "jetbrains mono, fira code, monospace")
    );
  });
  return byPrimary ? byPrimary.id : "custom";
}
