export interface SelectionPoint {
  col: number;
  row: number;
}

export interface SelectionRange {
  start: SelectionPoint;
  end: SelectionPoint;
}

export type HandleKind = "start" | "end";

export interface TapRecord {
  timeMs: number;
  clientX: number;
  clientY: number;
}

export interface HandleScreenPosition {
  x: number;
  y: number;
  visible: boolean;
}

export function compareSelectionPoints(
  a: SelectionPoint,
  b: SelectionPoint
): number {
  if (a.row !== b.row) {
    return a.row - b.row;
  }
  return a.col - b.col;
}

export function normalizeSelectionRange(
  a: SelectionPoint,
  b: SelectionPoint
): { range: SelectionRange; swapped: boolean } {
  if (compareSelectionPoints(a, b) <= 0) {
    return {
      range: {
        start: { col: a.col, row: a.row },
        end: { col: b.col, row: b.row },
      },
      swapped: false,
    };
  }
  return {
    range: {
      start: { col: b.col, row: b.row },
      end: { col: a.col, row: a.row },
    },
    swapped: true,
  };
}

export function selectionRangeToXtermArgs(
  range: SelectionRange,
  cols: number
): { col: number; row: number; length: number } {
  const safeCols = Math.max(1, Math.floor(cols));
  const { range: norm } = normalizeSelectionRange(range.start, range.end);
  const length = Math.max(
    1,
    (norm.end.row - norm.start.row) * safeCols +
      (norm.end.col - norm.start.col) +
      1
  );
  return {
    col: Math.max(0, norm.start.col),
    row: Math.max(0, norm.start.row),
    length,
  };
}

export function updateSelectionHandle(
  range: SelectionRange,
  handle: HandleKind,
  target: SelectionPoint
): { range: SelectionRange; activeHandle: HandleKind } {
  const safeTarget: SelectionPoint = {
    col: Math.max(0, Math.floor(target.col)),
    row: Math.max(0, Math.floor(target.row)),
  };
  if (handle === "start") {
    const { range: next, swapped } = normalizeSelectionRange(
      safeTarget,
      range.end
    );
    return {
      range: next,
      activeHandle: swapped ? "end" : "start",
    };
  }
  const { range: next, swapped } = normalizeSelectionRange(
    range.start,
    safeTarget
  );
  return {
    range: next,
    activeHandle: swapped ? "start" : "end",
  };
}

export function computeHandlePositions(
  range: SelectionRange,
  viewportY: number,
  cols: number,
  rows: number,
  screenWidth: number,
  screenHeight: number
): { start: HandleScreenPosition; end: HandleScreenPosition } {
  const safeCols = Math.max(1, cols);
  const safeRows = Math.max(1, rows);
  const cellW = screenWidth / safeCols;
  const cellH = screenHeight / safeRows;

  const { range: norm } = normalizeSelectionRange(range.start, range.end);
  const startViewRow = norm.start.row - viewportY;
  const endViewRow = norm.end.row - viewportY;

  return {
    start: {
      x: Math.max(0, Math.min(screenWidth, norm.start.col * cellW)),
      y: (startViewRow + 1) * cellH,
      visible: startViewRow >= 0 && startViewRow <= safeRows - 1,
    },
    end: {
      x: Math.max(0, Math.min(screenWidth, (norm.end.col + 1) * cellW)),
      y: (endViewRow + 1) * cellH,
      visible: endViewRow >= 0 && endViewRow <= safeRows - 1,
    },
  };
}

export function detectDoubleTap(
  prev: TapRecord | null,
  nowMs: number,
  clientX: number,
  clientY: number,
  maxIntervalMs = 320,
  maxDistPx = 28
): boolean {
  if (!prev) return false;
  const dt = nowMs - prev.timeMs;
  if (dt < 0 || dt > maxIntervalMs) return false;
  const dist = Math.hypot(clientX - prev.clientX, clientY - prev.clientY);
  return dist <= maxDistPx;
}
