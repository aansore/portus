export type LongPressTargetKind =
  | "editable"
  | "readonly"
  | "disabled"
  | "terminal"
  | "selectable"
  | "blocked";

const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
]);

interface NodeLike {
  nodeType?: number;
  tagName?: string;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  isContentEditable?: boolean;
  parentElement?: NodeLike | null;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => NodeLike | null;
}

function asElementLike(target: unknown): NodeLike | null {
  if (!target || typeof target !== "object") return null;
  const node = target as NodeLike;
  // Text node (nodeType === 3) -> inspect its parent element
  if (node.nodeType === 3) {
    return node.parentElement ?? null;
  }
  return node;
}

function getContentEditableAttr(el: NodeLike): string | null {
  const attr = el.getAttribute?.("contenteditable");
  return typeof attr === "string" ? attr.toLowerCase() : null;
}

export function classifyLongPressTarget(target: unknown): LongPressTargetKind {
  const el = asElementLike(target);
  if (!el) return "blocked";

  // Always preserve virtual keyboard touch repeat and suppress native callout
  if (el.closest?.(".portus-vkb-key")) {
    return "blocked";
  }

  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA") {
    if (el.disabled || el.getAttribute?.("aria-disabled") === "true") {
      return "disabled";
    }
    if (el.readOnly || el.getAttribute?.("aria-readonly") === "true") {
      return "readonly";
    }
    return "editable";
  }

  if (tag === "INPUT") {
    const inputType = (el.type ?? el.getAttribute?.("type") ?? "").toLowerCase();
    if (TEXT_INPUT_TYPES.has(inputType)) {
      if (el.disabled || el.getAttribute?.("aria-disabled") === "true") {
        return "disabled";
      }
      if (el.readOnly || el.getAttribute?.("aria-readonly") === "true") {
        return "readonly";
      }
      return "editable";
    }
    return "blocked";
  }

  const ceEl =
    el.closest?.("[contenteditable]") ??
    (getContentEditableAttr(el) !== null ? el : null);
  const ceAttr = ceEl ? getContentEditableAttr(ceEl) : null;
  if (ceAttr !== null && ceAttr !== "false") {
    if (
      el.closest?.('[aria-disabled="true"]') ||
      ceEl?.getAttribute?.("aria-disabled") === "true"
    ) {
      return "disabled";
    }
    if (
      el.closest?.('[aria-readonly="true"]') ||
      ceEl?.getAttribute?.("aria-readonly") === "true"
    ) {
      return "readonly";
    }
    return "editable";
  }
  if (el.isContentEditable === true) {
    if (el.closest?.('[aria-disabled="true"]')) return "disabled";
    if (el.closest?.('[aria-readonly="true"]')) return "readonly";
    return "editable";
  }

  if (el.closest?.(".portus-xterm-host")) {
    return "terminal";
  }

  if (el.closest?.(".portus-selectable")) {
    return "selectable";
  }

  return "blocked";
}

export function shouldAllowContextMenu(kind: LongPressTargetKind): boolean {
  return (
    kind === "editable" ||
    kind === "readonly" ||
    kind === "terminal" ||
    kind === "selectable"
  );
}

export function shouldAllowSelection(kind: LongPressTargetKind): boolean {
  return (
    kind === "editable" ||
    kind === "readonly" ||
    kind === "terminal" ||
    kind === "selectable"
  );
}

export function shouldBlockMutation(kind: LongPressTargetKind): boolean {
  return kind === "readonly" || kind === "disabled";
}
