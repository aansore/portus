export interface SanitizedTerminalPaste {
  text: string;
  strippedTrailingNewlines: boolean;
  hasInternalNewlines: boolean;
  lineCount: number;
}

export function sanitizeTerminalPaste(raw: string): SanitizedTerminalPaste {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const stripped = normalized.replace(/\n+$/, "");
  const strippedTrailingNewlines = stripped.length < normalized.length;
  const hasInternalNewlines = stripped.includes("\n");
  const lineCount = stripped.length === 0 ? 0 : stripped.split("\n").length;
  return {
    text: stripped,
    strippedTrailingNewlines,
    hasInternalNewlines,
    lineCount,
  };
}

export function flattenMultilinePaste(cleaned: string): string {
  return cleaned
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n+/g, " ");
}

export function extractWordBounds(
  lineText: string,
  col: number
): { start: number; length: number } | null {
  if (!lineText) return null;
  const maxCol = Math.max(0, Math.min(col, lineText.length - 1));
  const isWordChar = (ch: string) => !/\s/.test(ch);

  if (isWordChar(lineText[maxCol] ?? " ")) {
    let start = maxCol;
    while (start > 0 && isWordChar(lineText[start - 1])) {
      start -= 1;
    }
    let end = maxCol + 1;
    while (end < lineText.length && isWordChar(lineText[end])) {
      end += 1;
    }
    return { start, length: Math.max(1, end - start) };
  }

  const trimmedStart = lineText.search(/\S/);
  if (trimmedStart === -1) return null;
  const trimmedEnd = lineText.trimEnd().length;
  return {
    start: trimmedStart,
    length: Math.max(1, trimmedEnd - trimmedStart),
  };
}
