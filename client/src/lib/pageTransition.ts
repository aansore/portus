import { MORE_SUB_SECTIONS } from "./mobileBackNav.ts";
import type { ActiveSection, MobileSettingsFocus } from "../types/index.ts";

export type PageTransitionKind =
  | "fade"
  | "forward"
  | "backward"
  | "push"
  | "pop";

export const SECTION_ORDER: readonly ActiveSection[] = [
  "hosts",
  "terminal",
  "sftp",
  "keychain",
  "tunnels",
  "snippets",
  "admin",
  "settings",
  "more",
];

export function resolvePageTransition(
  prevSection: ActiveSection | null,
  nextSection: ActiveSection,
  prevFocus?: MobileSettingsFocus,
  nextFocus?: MobileSettingsFocus
): PageTransitionKind {
  if (!prevSection) {
    return "fade";
  }
  if (prevSection === "more" && MORE_SUB_SECTIONS.has(nextSection)) {
    return "push";
  }
  if (MORE_SUB_SECTIONS.has(prevSection) && nextSection === "more") {
    return "pop";
  }
  if (prevSection === nextSection) {
    if (prevFocus !== nextFocus) {
      return "fade";
    }
    return "fade";
  }
  const prevIdx = SECTION_ORDER.indexOf(prevSection);
  const nextIdx = SECTION_ORDER.indexOf(nextSection);
  if (prevIdx === -1 || nextIdx === -1) {
    return "fade";
  }
  return nextIdx > prevIdx ? "forward" : "backward";
}

export function pageTransitionClassName(kind: PageTransitionKind): string {
  return `portus-page-${kind}`;
}

export interface NavTransitionState {
  section: ActiveSection;
  focus: MobileSettingsFocus;
  kind: PageTransitionKind;
  className: string;
}

export function createInitialNavTransition(
  section: ActiveSection,
  focus: MobileSettingsFocus
): NavTransitionState {
  return {
    section,
    focus,
    kind: "fade",
    className: pageTransitionClassName("fade"),
  };
}

export function advanceNavTransition(
  prev: NavTransitionState,
  nextSection: ActiveSection,
  nextFocus: MobileSettingsFocus
): NavTransitionState {
  const samePage =
    prev.section === nextSection &&
    (nextSection !== "settings" || prev.focus === nextFocus);
  if (samePage) {
    return prev;
  }
  const kind = resolvePageTransition(
    prev.section,
    nextSection,
    prev.focus,
    nextFocus
  );
  return {
    section: nextSection,
    focus: nextFocus,
    kind,
    className: pageTransitionClassName(kind),
  };
}
