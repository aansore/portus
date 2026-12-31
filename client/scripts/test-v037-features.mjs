import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  shouldShowVirtualKeyboard,
  shouldAutoFocusTerminalOnPaneFocus,
  shouldOpenMobileKeyboardOnTouchEnd,
} from "../src/lib/terminalInput.ts";
import {
  filterSftpHosts,
  groupSftpHosts,
  resolveSftpHostSelection,
} from "../src/lib/sftpHostPicker.ts";
import { computeFlipDeltas, resolveDragTargetIndex } from "../src/lib/virtualKeyTouch.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");

function readClientFile(relPath) {
  return fs.readFileSync(path.join(clientDir, relPath), "utf8");
}

function compareSemver(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

// 1. Virtual keyboard visibility logic
assert.equal(shouldShowVirtualKeyboard(false, true), false, "Explicitly closed VKB stays closed on mobile");
assert.equal(shouldShowVirtualKeyboard(false, false), false, "Explicitly closed VKB stays closed on desktop");
assert.equal(shouldShowVirtualKeyboard(true, false), true, "Explicitly opened VKB stays open on desktop");
assert.equal(shouldShowVirtualKeyboard(true, true), true, "Explicitly opened VKB stays open on mobile");
assert.equal(shouldShowVirtualKeyboard(null, true), true, "Default mobile shows VKB");
assert.equal(shouldShowVirtualKeyboard(null, false), false, "Default desktop hides VKB");

// 2. Auto-focus guard
assert.equal(shouldAutoFocusTerminalOnPaneFocus(true), false, "Mobile should not auto-focus terminal on pane focus");
assert.equal(shouldAutoFocusTerminalOnPaneFocus(false), true, "Desktop may auto-focus terminal on pane focus");

// 3. Mobile tap keyboard decision
const cleanTap = {
  moved: false,
  longPressTriggered: false,
  durationMs: 120,
  wasPinching: false,
  wasScrolling: false,
  hadSelectionHandles: false,
  hadContextMenu: false,
  isDoubleTap: false,
};
assert.equal(shouldOpenMobileKeyboardOnTouchEnd(cleanTap), true, "Clean short tap opens mobile keyboard");
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, moved: true }),
  false,
  "Moved touch must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, longPressTriggered: true }),
  false,
  "Long press must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, wasPinching: true }),
  false,
  "Pinch gesture must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, wasScrolling: true }),
  false,
  "Scroll gesture must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, hadSelectionHandles: true }),
  false,
  "Tap dismissing selection handles must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, hadContextMenu: true }),
  false,
  "Tap dismissing context menu must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, isDoubleTap: true }),
  false,
  "Double tap word-select must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, durationMs: 380 }),
  false,
  "Duration >= 380ms must not open keyboard"
);
assert.equal(
  shouldOpenMobileKeyboardOnTouchEnd({ ...cleanTap, durationMs: -1 }),
  false,
  "Negative duration must not open keyboard"
);

// 4. FLIP reorder deltas & drag hysteresis hit-testing
const prevRects = new Map([
  ["Esc", { left: 10, top: 20 }],
  ["Tab", { left: 70, top: 20 }],
  ["Ctrl", { left: 130, top: 20 }],
  ["Alt", { left: 10, top: 60 }],
]);
const nextRects = new Map([
  ["Esc", { left: 10.2, top: 20.1 }], // sub-threshold jitter ignored
  ["Tab", { left: 130, top: 20 }],
  ["Ctrl", { left: 70, top: 20 }],
  ["NewKey", { left: 10, top: 100 }], // missing in prev ignored
]);
const deltas = computeFlipDeltas(prevRects, nextRects);
assert.equal(deltas.size, 2, "Only moved existing keys should have FLIP deltas");
assert.deepEqual(deltas.get("Tab"), { dx: -60, dy: 0 });
assert.deepEqual(deltas.get("Ctrl"), { dx: 60, dy: 0 });
assert.equal(deltas.has("Esc"), false);
assert.equal(deltas.has("NewKey"), false);

// Drag slot hysteresis tests: narrow (40px) next to wide (100px) + second row
const dragSlots = [
  { index: 0, left: 0, top: 0, width: 40, height: 32 },
  { index: 1, left: 46, top: 0, width: 100, height: 32 },
  { index: 2, left: 0, top: 38, width: 60, height: 32 },
];
// Moving narrow->wide right: before wide center (46 + 50 = 96) must NOT swap
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 80,
    pointerY: 16,
    currentIndex: 0,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  null,
  "Moving right into wider pill must wait until crossing its center"
);
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 100,
    pointerY: 16,
    currentIndex: 0,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  1,
  "Moving right past wider pill center swaps"
);
// Moving wide->narrow left: before narrow center (20) must NOT swap
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 30,
    pointerY: 16,
    currentIndex: 1,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  null,
  "Moving left into narrower pill must wait until crossing its center"
);
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 18,
    pointerY: 16,
    currentIndex: 1,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  0,
  "Moving left past narrower pill center swaps"
);
// Reverse-swap cooldown blocks immediate ping-pong
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 18,
    pointerY: 16,
    currentIndex: 1,
    lastSwappedFromIndex: 0,
    lastSwapTimeMs: 400,
    nowMs: 520,
    reverseCooldownMs: 200,
  }),
  null,
  "Reverse-swap within cooldown window must be blocked"
);
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 18,
    pointerY: 16,
    currentIndex: 1,
    lastSwappedFromIndex: 0,
    lastSwapTimeMs: 400,
    nowMs: 650,
    reverseCooldownMs: 200,
  }),
  0,
  "Reverse-swap after cooldown window is allowed"
);
// Cross-row downward threshold (25% into row below: 38 + 8 = 46)
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 25,
    pointerY: 42,
    currentIndex: 0,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  null,
  "Cross-row downward swap requires passing top 25% of target row"
);
assert.equal(
  resolveDragTargetIndex({
    slots: dragSlots,
    pointerX: 25,
    pointerY: 50,
    currentIndex: 0,
    lastSwappedFromIndex: null,
    lastSwapTimeMs: 0,
    nowMs: 500,
  }),
  2,
  "Cross-row downward swap triggers past 25% threshold"
);

// 5. SFTP host picker helpers
const groups = [
  { id: "g-prod", name: "Production" },
  { id: "g-dev", name: "Development" },
];
const hosts = [
  {
    id: "h1",
    name: "Dev Box",
    hostname: "10.0.0.2",
    username: "ubuntu",
    port: 22,
    protocol: "ssh",
    groupId: "g-dev",
    tags: ["staging"],
    pinned: false,
  },
  {
    id: "h2",
    name: "Prod API",
    hostname: "api.internal",
    username: "deploy",
    port: 2222,
    protocol: "ssh",
    groupId: "g-prod",
    tags: ["critical"],
    pinned: true,
  },
  {
    id: "h3",
    name: "Raspberry Pi",
    hostname: "pi.local",
    username: "pi",
    port: 22,
    protocol: "ssh",
    groupId: null,
    tags: ["home"],
    pinned: false,
  },
  {
    id: "h4",
    name: "Orphan Host",
    hostname: "orphan.local",
    username: "root",
    port: 22,
    protocol: "ssh",
    groupId: "missing-group",
    tags: [],
    pinned: false,
  },
];

const allSorted = filterSftpHosts(hosts, groups, "");
assert.equal(allSorted[0].id, "h2", "Pinned host should sort first");
assert.equal(allSorted.length, 4);

const byGroup = filterSftpHosts(hosts, groups, "production");
assert.deepEqual(
  byGroup.map((h) => h.id),
  ["h2"],
  "Filter should match group name"
);
const byTag = filterSftpHosts(hosts, groups, "home");
assert.deepEqual(
  byTag.map((h) => h.id),
  ["h3"],
  "Filter should match tags"
);
const byPort = filterSftpHosts(hosts, groups, "2222");
assert.deepEqual(
  byPort.map((h) => h.id),
  ["h2"],
  "Filter should match port"
);

const buckets = groupSftpHosts(allSorted, groups);
assert.equal(buckets.length, 3, "Should produce prod, dev, and ungrouped buckets");
assert.equal(buckets[0].groupName, "Production");
assert.equal(buckets[1].groupName, "Development");
assert.equal(buckets[2].groupId, null);
assert.deepEqual(
  buckets[2].hosts.map((h) => h.id),
  ["h3", "h4"],
  "Hosts without valid group belong in ungrouped bucket"
);

assert.equal(
  resolveSftpHostSelection({ nextHostId: "", currentConnectedHostId: "h1", hasActiveSession: true }),
  "clear"
);
assert.equal(
  resolveSftpHostSelection({ nextHostId: "h1", currentConnectedHostId: "h1", hasActiveSession: true }),
  "noop",
  "Reselecting already connected host should be noop"
);
assert.equal(
  resolveSftpHostSelection({ nextHostId: "h1", currentConnectedHostId: "h1", hasActiveSession: false }),
  "connect",
  "Selecting host with no active session should connect"
);
assert.equal(
  resolveSftpHostSelection({ nextHostId: "h2", currentConnectedHostId: "h1", hasActiveSession: true }),
  "connect",
  "Selecting different host should connect"
);

// 6. Static wiring checks
const terminalWorkspace = readClientFile("src/components/TerminalWorkspace.tsx");
assert.ok(terminalWorkspace.includes("shouldShowVirtualKeyboard"), "TerminalWorkspace must use shouldShowVirtualKeyboard");
assert.ok(terminalWorkspace.includes("ConfirmDialog"), "TerminalWorkspace must render ConfirmDialog for close confirmation");
assert.ok(
  terminalWorkspace.includes("closeTabConfirmTitle") && terminalWorkspace.includes("closePaneConfirmTitle"),
  "TerminalWorkspace must confirm both tab and pane close"
);
assert.ok(
  terminalWorkspace.includes("hidden shrink-0 items-center gap-1.5 md:flex"),
  "TerminalWorkspace must hide tab-row workspace controls on mobile"
);
assert.ok(
  !terminalWorkspace.includes("FolderSync"),
  "TerminalWorkspace mobile header must not contain FolderSync SFTP button"
);

// Check mobile header right-pill exact order: SplitSquareHorizontal, SplitSquareVertical, Radio, Keyboard
const mobileHeaderIdx = terminalWorkspace.indexOf("isMobileViewport");
assert.ok(mobileHeaderIdx >= 0);
const splitHIdx = terminalWorkspace.indexOf("<SplitSquareHorizontal", mobileHeaderIdx);
const splitVIdx = terminalWorkspace.indexOf("<SplitSquareVertical", splitHIdx);
const radioIdx = terminalWorkspace.indexOf("<Radio", splitVIdx);
const keyboardIdx = terminalWorkspace.indexOf("<Keyboard", radioIdx);
assert.ok(
  splitHIdx > 0 && splitHIdx < splitVIdx && splitVIdx < radioIdx && radioIdx < keyboardIdx,
  "Mobile terminal header buttons must be ordered: SplitSquareHorizontal, SplitSquareVertical, Radio, Keyboard"
);

// Check XtermPane toolbar order and mobile keyboard guards
const xtermPane = readClientFile("src/components/XtermPane.tsx");
assert.ok(xtermPane.includes("shouldOpenMobileKeyboardOnTouchEnd"), "XtermPane must use shouldOpenMobileKeyboardOnTouchEnd");
assert.ok(xtermPane.includes("shouldAutoFocusTerminalOnPaneFocus"), "XtermPane must guard pane auto-focus");
assert.ok(
  xtermPane.includes('inputmode", "none"') || xtermPane.includes('setAttribute("inputmode", "none")'),
  "XtermPane must lock mobile textarea with inputmode=none"
);
const toolbarMarker = "Copy";
const toolbarStart = xtermPane.indexOf("openHostInSftp");
assert.ok(toolbarStart >= 0, "XtermPane must integrate openHostInSftp");
const toolbarSectionStart = xtermPane.lastIndexOf("<div", xtermPane.indexOf("<Copy", xtermPane.indexOf("return (")));
assert.ok(toolbarSectionStart >= 0, "Could not locate XtermPane toolbar JSX");
const paneCopyIdx = xtermPane.indexOf("<Copy", toolbarSectionStart);
const panePasteIdx = xtermPane.indexOf("<ClipboardPaste", paneCopyIdx);
const paneSnippetIdx = xtermPane.indexOf("<Code2", panePasteIdx);
const paneSftpIdx = xtermPane.indexOf("<FolderSync", paneSnippetIdx);
const paneSearchIdx = xtermPane.indexOf("<Search", paneSftpIdx);
const paneCloseIdx = xtermPane.indexOf("<X", paneSearchIdx);
assert.ok(
  paneCopyIdx > 0 &&
    paneCopyIdx < panePasteIdx &&
    panePasteIdx < paneSnippetIdx &&
    paneSnippetIdx < paneSftpIdx &&
    paneSftpIdx < paneSearchIdx &&
    paneSearchIdx < paneCloseIdx,
  `XtermPane toolbar must be ordered Copy, ClipboardPaste, Code2, FolderSync, Search, X (got ${[
    paneCopyIdx,
    panePasteIdx,
    paneSnippetIdx,
    paneSftpIdx,
    paneSearchIdx,
    paneCloseIdx,
  ].join(", ")})`
);

// Ensure toolbarMarker stays used cleanly
assert.ok(toolbarMarker.length > 0);

// Check VirtualKeyboardBar hysteresis drag + WAAPI FLIP animation wiring
const vkb = readClientFile("src/components/VirtualKeyboardBar.tsx");
assert.ok(vkb.includes("computeFlipDeltas"), "VirtualKeyboardBar must use computeFlipDeltas");
assert.ok(vkb.includes("resolveDragTargetIndex"), "VirtualKeyboardBar must use resolveDragTargetIndex");
assert.ok(!vkb.includes("elementFromPoint"), "VirtualKeyboardBar must not use elementFromPoint for drag hit-testing");
assert.ok(vkb.includes("useLayoutEffect"), "VirtualKeyboardBar must animate FLIP in useLayoutEffect");
assert.ok(vkb.includes("el.animate("), "VirtualKeyboardBar must animate FLIP via WAAPI el.animate");
assert.ok(vkb.includes("translate3d"), "VirtualKeyboardBar must apply translate3d FLIP transform");

// Check SftpView & SftpHostSelect
const sftpView = readClientFile("src/components/SftpView.tsx");
const sftpHostSelect = readClientFile("src/components/SftpHostSelect.tsx");
assert.ok(sftpView.includes("SftpHostSelect"), "SftpView must use SftpHostSelect");
assert.ok(sftpView.includes("resolveSftpHostSelection"), "SftpView must use resolveSftpHostSelection");
assert.ok(sftpView.includes("flex w-full min-w-0 items-center gap-2 sm:w-auto"), "SftpView must place host selector and Connect button side-by-side");
assert.ok(sftpView.includes("relative z-30"), "SftpView connection header must establish z-30 stacking");
assert.ok(!/<select[\s>]/.test(sftpView), "SftpView must not use native <select> for host selection");
assert.ok(sftpHostSelect.includes("createPortal"), "SftpHostSelect must portal dropdown into document.body");
assert.ok(sftpHostSelect.includes("z-[95]"), "SftpHostSelect dropdown must render at z-[95] above sibling glass layers");
assert.ok(sftpHostSelect.includes("HostIconBadge"), "SftpHostSelect must display HostIconBadge");
assert.ok(sftpHostSelect.includes("searchHostPlaceholder"), "SftpHostSelect must include searchable input");

// Check SnippetsView removed leading terminal execute button
const snippetsView = readClientFile("src/components/SnippetsView.tsx");
assert.ok(!snippetsView.includes("snippets.sendActive"), "SnippetsView must not expose leading send-to-active-terminal action");
assert.ok(!/<Terminal[\s/>]/.test(snippetsView), "SnippetsView must not render leading <Terminal /> button");

// Check i18n parity for new v0.3.7 keys
const en = readClientFile("src/i18n/en.ts");
const zh = readClientFile("src/i18n/zh.ts");
const requiredKeys = [
  "terminal.closeTabConfirmTitle",
  "terminal.closeTabConfirmMsg",
  "terminal.closePaneConfirmTitle",
  "terminal.closePaneConfirmMsg",
  "terminal.closeConfirmBtn",
  "terminal.openSftp",
  "sftp.searchHostPlaceholder",
  "sftp.noMatchingHosts",
  "sftp.noHostsAvailable",
  "sftp.connectedBadge",
  "sftp.ungrouped",
];
for (const key of requiredKeys) {
  assert.ok(en.includes(`"${key}"`), `Missing English i18n key: ${key}`);
  assert.ok(zh.includes(`"${key}"`), `Missing Chinese i18n key: ${key}`);
}

// 7. Version parity check (>= 0.3.7)
const pkg = JSON.parse(readClientFile("package.json"));
const pkgLock = JSON.parse(readClientFile("package-lock.json"));
const tauriConf = JSON.parse(readClientFile("src-tauri/tauri.conf.json"));
const cargoToml = readClientFile("src-tauri/Cargo.toml");
const webBackend = readClientFile("src/lib/webBackend.ts");
const cargoVersionMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
const webVersionMatch = webBackend.match(/const\s+APP_VERSION\s*=\s*"([^"]+)"/);

assert.ok(compareSemver(pkg.version, "0.3.7") >= 0, `Expected package.json version >= 0.3.7, got ${pkg.version}`);
assert.equal(pkgLock.version, pkg.version, "package-lock.json root version must match package.json");
assert.equal(pkgLock.packages?.[""]?.version, pkg.version, "package-lock.json workspace version must match package.json");
assert.equal(tauriConf.version, pkg.version, "tauri.conf.json version must match package.json");
assert.equal(cargoVersionMatch?.[1], pkg.version, "Cargo.toml version must match package.json");
assert.equal(webVersionMatch?.[1], pkg.version, "webBackend.ts version must match package.json");

console.log(`PASS: All v0.3.7 tests and static checks passed (version ${pkg.version}).`);
