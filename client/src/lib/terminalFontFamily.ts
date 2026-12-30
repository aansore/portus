export const DEFAULT_FONT_FAMILY = '"JetBrains Mono", monospace';
export const NERD_FONT_FAMILY = '"Pure Nerd Font"';
export const EMOJI_FONT_FALLBACKS = [
  '"Apple Color Emoji"',
  '"Segoe UI Emoji"',
  '"Noto Color Emoji"',
] as const;

const GENERIC_FONT_FAMILIES = new Set([
  "monospace",
  "ui-monospace",
  "sans-serif",
  "serif",
  "system-ui",
]);

function normalizeFontToken(token: string): string {
  return token.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
}

/**
 * Appends bundled Nerd Font symbols and cross-platform color Emoji fallbacks
 * before trailing generic families (such as `monospace`), preserving user
 * primary font choice and avoiding duplicates.
 */
export function buildTerminalFontFamily(fontFamily: string): string {
  const raw = fontFamily.trim() || DEFAULT_FONT_FAMILY;
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  const seen = new Set(parts.map(normalizeFontToken));
  const primary: string[] = [];
  const trailingGeneric: string[] = [];

  for (const part of parts) {
    const normalized = normalizeFontToken(part);
    if (
      normalized === "monospace" ||
      (GENERIC_FONT_FAMILIES.has(normalized) && primary.length > 0)
    ) {
      trailingGeneric.push(part);
    } else {
      primary.push(part);
    }
  }

  if (!seen.has("pure nerd font") && !seen.has("purenerdfont")) {
    primary.push(NERD_FONT_FAMILY);
  }

  for (const emojiFont of EMOJI_FONT_FALLBACKS) {
    if (!seen.has(normalizeFontToken(emojiFont))) {
      primary.push(emojiFont);
    }
  }

  if (trailingGeneric.length > 0) {
    primary.push(...trailingGeneric);
  } else if (!seen.has("monospace")) {
    primary.push("monospace");
  }

  return primary.join(", ");
}
