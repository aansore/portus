export function shouldShowVirtualKeyboard(
  showVkbOverride: boolean | null,
  isMobileViewport: boolean
): boolean {
  if (showVkbOverride !== null) {
    return showVkbOverride;
  }
  return Boolean(isMobileViewport);
}

export function shouldAutoFocusTerminalOnPaneFocus(isMobile: boolean): boolean {
  return !isMobile;
}

export interface MobileTapKeyboardDecisionParams {
  moved: boolean;
  longPressTriggered: boolean;
  durationMs: number;
  wasPinching: boolean;
  wasScrolling: boolean;
  hadSelectionHandles: boolean;
  hadContextMenu: boolean;
  isDoubleTap: boolean;
}

export function shouldOpenMobileKeyboardOnTouchEnd(
  params: MobileTapKeyboardDecisionParams
): boolean {
  return (
    !params.moved &&
    !params.longPressTriggered &&
    !params.wasPinching &&
    !params.wasScrolling &&
    !params.hadSelectionHandles &&
    !params.hadContextMenu &&
    !params.isDoubleTap &&
    params.durationMs >= 0 &&
    params.durationMs < 380
  );
}
