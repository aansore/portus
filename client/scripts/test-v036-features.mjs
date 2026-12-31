import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractSnippetVariables } from "../src/lib/batchExec.ts";
import { sanitizeUserError } from "../src/lib/errorFormat.ts";
import {
  shouldApplyTerminalScrollInertia,
  stepMomentum,
  VelocityTracker,
} from "../src/lib/scrollInertia.ts";
import {
  computeHandlePositions,
  detectDoubleTap,
  normalizeSelectionRange,
  selectionRangeToXtermArgs,
  updateSelectionHandle,
} from "../src/lib/terminalSelection.ts";
import { renameTabInList } from "../src/lib/terminalTabs.ts";
import {
  reorderVirtualKeys,
  VirtualKeyTouchController,
} from "../src/lib/virtualKeyTouch.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

// 1. Terminal selection & handle math unit tests
{
  const norm = normalizeSelectionRange({ col: 10, row: 5 }, { col: 3, row: 2 });
  assert.equal(norm.swapped, true);
  assert.deepEqual(norm.range, {
    start: { col: 3, row: 2 },
    end: { col: 10, row: 5 },
  });

  const args = selectionRangeToXtermArgs(
    { start: { col: 2, row: 1 }, end: { col: 5, row: 2 } },
    80
  );
  assert.deepEqual(args, { col: 2, row: 1, length: 84 });

  // Dragging start handle past end swaps handle cleanly
  const crossed = updateSelectionHandle(
    { start: { col: 4, row: 2 }, end: { col: 8, row: 2 } },
    "start",
    { col: 12, row: 2 }
  );
  assert.equal(crossed.activeHandle, "end");
  assert.deepEqual(crossed.range, {
    start: { col: 8, row: 2 },
    end: { col: 12, row: 2 },
  });

  // Dragging end handle before start swaps handle cleanly
  const crossedBack = updateSelectionHandle(
    crossed.range,
    "end",
    { col: 2, row: 1 }
  );
  assert.equal(crossedBack.activeHandle, "start");
  assert.deepEqual(crossedBack.range, {
    start: { col: 2, row: 1 },
    end: { col: 8, row: 2 },
  });

  const pos = computeHandlePositions(
    { start: { col: 2, row: 10 }, end: { col: 4, row: 12 } },
    10,
    80,
    24,
    800,
    480
  );
  assert.equal(pos.start.visible, true);
  assert.equal(pos.start.x, 20);
  assert.equal(pos.start.y, 20);
  assert.equal(pos.end.visible, true);
  assert.equal(pos.end.x, 50);
  assert.equal(pos.end.y, 60);

  const offscreen = computeHandlePositions(
    { start: { col: 0, row: 2 }, end: { col: 2, row: 50 } },
    10,
    80,
    24,
    800,
    480
  );
  assert.equal(offscreen.start.visible, false);
  assert.equal(offscreen.end.visible, false);

  assert.equal(
    detectDoubleTap({ timeMs: 1000, clientX: 50, clientY: 60 }, 1220, 58, 65),
    true
  );
  assert.equal(
    detectDoubleTap({ timeMs: 1000, clientX: 50, clientY: 60 }, 1500, 50, 60),
    false
  );
  assert.equal(
    detectDoubleTap({ timeMs: 1000, clientX: 50, clientY: 60 }, 1120, 120, 60),
    false
  );
}

// 2. Scroll inertia & TUI alternate buffer guard
{
  const tracker = new VelocityTracker(100, 3.8);
  tracker.addSample(0, 100);
  tracker.addSample(80, 140);
  assert.equal(tracker.computeVelocity(), 2);

  tracker.addSample(1000, 150);
  assert.equal(tracker.computeVelocity(), 3.8, "velocity should be clamped");

  const s1 = stepMomentum(1.5, 16, 250, 0.04);
  assert.equal(s1.done, false);
  assert.ok(s1.deltaPx > 0);
  assert.ok(s1.nextVelocity < 1.5 && s1.nextVelocity > 0);

  const sDone = stepMomentum(0.02, 16, 250, 0.04);
  assert.equal(sDone.done, true);
  assert.equal(sDone.nextVelocity, 0);

  assert.equal(
    shouldApplyTerminalScrollInertia({
      isAlternateBuffer: false,
      hasSelectionHandles: false,
      isPinching: false,
      isLongPressActive: false,
    }),
    true
  );
  assert.equal(
    shouldApplyTerminalScrollInertia({
      isAlternateBuffer: true,
      hasSelectionHandles: false,
      isPinching: false,
      isLongPressActive: false,
    }),
    false,
    "must never hijack fullscreen alternate-buffer TUI apps"
  );
  assert.equal(
    shouldApplyTerminalScrollInertia({
      isAlternateBuffer: false,
      hasSelectionHandles: true,
      isPinching: false,
      isLongPressActive: false,
    }),
    false
  );
}

// 3. Virtual key reordering & touch dragging state
{
  const keys = ["Esc", "Tab", "Ctrl", "Alt", "Up"];
  assert.deepEqual(reorderVirtualKeys(keys, 4, 0), ["Up", "Esc", "Tab", "Ctrl", "Alt"]);
  assert.deepEqual(reorderVirtualKeys(keys, 0, 2), ["Tab", "Ctrl", "Esc", "Alt", "Up"]);
  assert.equal(reorderVirtualKeys(keys, 2, 2), keys);
  assert.equal(reorderVirtualKeys(keys, -1, 2), keys);

  const ctrl = new VirtualKeyTouchController({
    dragThresholdPx: 8,
    onSendKey: () => {},
    onTapKey: () => {},
  });
  ctrl.handleTouchStart({
    identifier: 9,
    label: "Esc",
    clientX: 100,
    clientY: 0,
    scrollLeft: 0,
    repeatable: true,
  });
  assert.equal(ctrl.isDragging(), false);
  ctrl.handleTouchMove({ identifier: 9, clientX: 60, clientY: 0 });
  assert.equal(ctrl.isDragging(), true);
  ctrl.handleTouchEnd({ identifier: 9 });
  assert.equal(ctrl.isDragging(), false);
  ctrl.dispose();
}

// 4. Terminal tab rename helper
{
  const tabs = [
    { id: "t1", title: "prod-web", focusedPaneId: "p1", root: { type: "leaf", paneId: "p1", sessionId: "s1" } },
    { id: "t2", title: "staging-db", focusedPaneId: "p2", root: { type: "leaf", paneId: "p2", sessionId: "s2" } },
  ];
  const renamed = renameTabInList(tabs, "t1", "  API Gateway  ");
  assert.equal(renamed[0].title, "API Gateway");
  assert.equal(renamed[1].title, "staging-db");
  assert.equal(renameTabInList(tabs, "t1", "   "), tabs);
  assert.equal(renameTabInList(tabs, "missing", "New"), tabs);
}

// 5. Shared snippet variable extraction
{
  assert.deepEqual(extractSnippetVariables("echo {{host}} {{ port }} {{host}}"), ["host", "port"]);
  assert.deepEqual(extractSnippetVariables("ls -la"), []);
}

// 6. Error sanitization (Req 8)
{
  const stackErr = "Sync error: HTTP request error: error decoding response body\n    at fetch (app.js:12:4)";
  const zhResp = sanitizeUserError(stackErr, { lang: "zh" });
  const enResp = sanitizeUserError(stackErr, { lang: "en" });
  assert.equal(zhResp, "服务端响应异常，请稍后重试");
  assert.equal(enResp, "Server returned an invalid response.");
  assert.equal(zhResp.includes("at "), false);
  assert.equal(enResp.includes("decoding"), false);

  assert.equal(
    sanitizeUserError("HTTP 502 Bad Gateway from https://secret.example.com/api", { lang: "en" }),
    "Server returned an invalid response."
  );
  assert.equal(
    sanitizeUserError("Failed to list local dir '/': Permission denied (os error 13)", { lang: "zh" }),
    "没有访问权限"
  );
  assert.equal(
    sanitizeUserError("Request timed out after 10000ms (deadline exceeded)", { lang: "zh" }),
    "请求超时，请稍后重试"
  );
  assert.equal(
    sanitizeUserError("connection refused (os error 111)", { lang: "en" }),
    "Server refused or closed the connection."
  );
  assert.equal(
    sanitizeUserError("401 Unauthorized: token expired", { lang: "zh" }),
    "身份验证失败或登录已过期"
  );
  assert.equal(
    sanitizeUserError('{"code":500,"trace":"internal::db::boom"}', { lang: "en" }),
    "Server returned an invalid response."
  );
  assert.equal(
    sanitizeUserError('{"foo":"bar","trace":"internal::db::boom"}', { lang: "en" }),
    "Operation failed. Please try again."
  );
  assert.equal(
    sanitizeUserError("Cryptographic error: AEAD decryption failed", { lang: "zh" }),
    "密码不正确或数据解密失败"
  );
  assert.equal(
    sanitizeUserError("SSH error: russh key exchange failed", { lang: "en" }),
    "SSH connection or authentication failed."
  );
}

// 7. Static wiring assertions for all 8 requirements
const vkbSrc = fs.readFileSync(path.join(srcDir, "components/VirtualKeyboardBar.tsx"), "utf8");
assert.equal(vkbSrc.includes("PINNED_IME_KEYS"), false, "VirtualKeyboardBar must not override user key order");
assert.equal(vkbSrc.includes("no-scrollbar"), true);
assert.equal(vkbSrc.includes("reorderVirtualKeys"), true);
assert.equal(vkbSrc.includes("data-vkb-order-index"), true);
assert.equal(vkbSrc.includes("createMomentumScroller"), true);

const wsSrc = fs.readFileSync(path.join(srcDir, "components/TerminalWorkspace.tsx"), "utf8");
assert.equal(wsSrc.includes("no-scrollbar"), true);
assert.equal(wsSrc.includes('setActiveSection("snippets")'), false, "Mobile header must remove old snippets nav button");
assert.equal(wsSrc.includes("SplitSquareHorizontal"), true);
assert.equal(wsSrc.includes("onDoubleClick"), true);
assert.equal(wsSrc.includes("renameModalTab"), true);

const splitSrc = fs.readFileSync(path.join(srcDir, "components/SplitPaneTree.tsx"), "utf8");
assert.equal(splitSrc.includes("onSplitRight"), false);
assert.equal(splitSrc.includes("onSplitDown"), false);

const xtermSrc = fs.readFileSync(path.join(srcDir, "components/XtermPane.tsx"), "utf8");
assert.equal(xtermSrc.includes("SplitSquareHorizontal"), false, "Pane header must not include split buttons");
assert.equal(xtermSrc.includes("SplitSquareVertical"), false, "Pane header must not include split buttons");
assert.equal(xtermSrc.includes("PaneSnippetModal"), true);
assert.equal(xtermSrc.includes("data-selection-handle"), true);
assert.equal(xtermSrc.includes("detectDoubleTap"), true);
assert.equal(xtermSrc.includes("is-scrolling"), true);
assert.equal(xtermSrc.includes("shouldApplyTerminalScrollInertia"), true);
assert.equal(xtermSrc.includes('"alternate"'), true);

const cssSrc = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
assert.equal(cssSrc.includes(".portus-xterm-host.is-scrolling .xterm-viewport"), true);
assert.equal(cssSrc.includes(".portus-momentum-x"), true);
assert.equal(cssSrc.includes(".portus-selection-handle"), true);

const appSrc = fs.readFileSync(path.join(srcDir, "App.tsx"), "utf8");
assert.equal(appSrc.includes("DesktopTitleBar"), true);

const libRs = fs.readFileSync(path.join(clientDir, "src-tauri/src/lib.rs"), "utf8");
assert.equal(libRs.includes("commands::window_set_theme"), true);
assert.equal(libRs.includes("set_decorations(false)"), true);

const capConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/capabilities/default.json"), "utf8"));
assert.equal(capConf.permissions.includes("core:window:allow-set-theme"), true);
assert.equal(capConf.permissions.includes("core:window:allow-start-dragging"), true);

// 8. Version >= 0.3.6 & package-lock.json sync checks
const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(clientDir, "package-lock.json"), "utf8"));
const tauriConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = fs.readFileSync(path.join(clientDir, "src-tauri/Cargo.toml"), "utf8");
const webBackend = fs.readFileSync(path.join(srcDir, "lib/webBackend.ts"), "utf8");

const [maj, min, pat] = pkg.version.split(".").map(Number);
assert.equal(maj > 0 || min > 3 || (min === 3 && pat >= 6), true, `Expected version >= 0.3.6, got ${pkg.version}`);
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[""].version, pkg.version);
assert.equal(tauriConf.version, pkg.version);
assert.equal(tauriConf.app.windows[0].titleBarStyle, "Overlay");
assert.equal(tauriConf.app.windows[0].hiddenTitle, true);
assert.equal(tauriConf.app.windows[0].backgroundColor, "#090b10");
assert.equal(cargoToml.includes(`version = "${pkg.version}"`), true);
assert.equal(webBackend.includes(`const APP_VERSION = "${pkg.version}";`), true);

console.log(`v0.3.6 terminal selection, inertia, vkb drag-reorder, pane snippets, tab rename, desktop frame, error sanitization, and version (${pkg.version}) sync checks passed.`);
