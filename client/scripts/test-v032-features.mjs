import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  advanceNavTransition,
  createInitialNavTransition,
} from "../src/lib/pageTransition.ts";
import {
  HOST_ICON_PRESETS,
  getHostIconPreset,
  normalizeHostIcon,
} from "../src/lib/hostIcons.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

// 1. Page transition state machine: same-page updates must preserve exact ref (no flash replay)
const init = createInitialNavTransition("hosts", "menu");
assert.equal(init.kind, "fade");
assert.equal(init.className, "portus-page-fade");

const toTerminal = advanceNavTransition(init, "terminal", "menu");
assert.equal(toTerminal.kind, "forward");
assert.equal(toTerminal.className, "portus-page-forward");
assert.notEqual(toTerminal, init);

// Re-rendering while staying on terminal (e.g. connected status update) keeps exact same object
const terminalRerender = advanceNavTransition(toTerminal, "terminal", "menu");
assert.strictEqual(terminalRerender, toTerminal);
assert.equal(terminalRerender.className, "portus-page-forward");

// Returning to hosts transitions backward and keeps ref stable on subsequent renders
const backToHosts = advanceNavTransition(terminalRerender, "hosts", "menu");
assert.equal(backToHosts.kind, "backward");
assert.equal(backToHosts.className, "portus-page-backward");
assert.strictEqual(advanceNavTransition(backToHosts, "hosts", "menu"), backToHosts);

// More -> settings push / pop and focus switch inside settings
const onMore = advanceNavTransition(backToHosts, "more", "menu");
const pushSettings = advanceNavTransition(onMore, "settings", "appearance");
assert.equal(pushSettings.kind, "push");
assert.strictEqual(advanceNavTransition(pushSettings, "settings", "appearance"), pushSettings);
const switchSettingsFocus = advanceNavTransition(pushSettings, "settings", "session");
assert.equal(switchSettingsFocus.kind, "fade");
const popMore = advanceNavTransition(switchSettingsFocus, "more", "menu");
assert.equal(popMore.kind, "pop");

// Changing focus while NOT on settings must not trigger a fake transition
const hostsWithOtherFocus = advanceNavTransition(backToHosts, "hosts", "session");
assert.strictEqual(hostsWithOtherFocus, backToHosts);

// 2. Host icon presets & normalization
assert.ok(HOST_ICON_PRESETS.length >= 18, "Expected at least 18 built-in host icons");
const ids = new Set(HOST_ICON_PRESETS.map((p) => p.id));
for (const expected of [
  "default",
  "ubuntu",
  "debian",
  "archlinux",
  "raspberrypi",
  "centos",
  "fedora",
  "alpine",
  "kali",
  "linux",
  "macos",
  "windows",
  "freebsd",
  "docker",
  "kubernetes",
  "cloud",
  "database",
  "router",
]) {
  assert.equal(ids.has(expected), true, `Missing host icon preset: ${expected}`);
}
assert.equal(ids.size, HOST_ICON_PRESETS.length, "Host icon IDs must be unique");
assert.equal(normalizeHostIcon("  Ubuntu "), "ubuntu");
assert.equal(normalizeHostIcon("ARCHLINUX"), "archlinux");
assert.equal(normalizeHostIcon("nonexistent"), "default");
assert.equal(normalizeHostIcon(null), "default");
assert.equal(normalizeHostIcon(undefined), "default");
assert.equal(getHostIconPreset("raspberrypi").label, "Raspberry Pi");
assert.equal(getHostIconPreset("unknown").id, "default");

// 3. Static assertions for dark default icons
const logoSrc = fs.readFileSync(path.join(srcDir, "components/PortusLogo.tsx"), "utf8");
assert.equal(logoSrc.includes('variant = "dark"'), true, "PortusLogo default variant must be dark");

const indexHtml = fs.readFileSync(path.join(clientDir, "index.html"), "utf8");
assert.equal(indexHtml.includes('svgIcon.setAttribute("href"'), false, "index.html must not dynamically override dark favicon.svg");
assert.equal(indexHtml.includes("/favicon.svg"), true);

const themeSrc = fs.readFileSync(path.join(srcDir, "lib/theme.ts"), "utf8");
assert.equal(themeSrc.includes('svgIcon.setAttribute("href"'), false, "theme.ts must not dynamically override dark favicon.svg");

// 4. Static assertions for App.tsx anti-flash fixes
const appSrc = fs.readFileSync(path.join(srcDir, "App.tsx"), "utf8");
assert.equal(appSrc.includes("createInitialNavTransition"), true);
assert.equal(appSrc.includes("advanceNavTransition"), true);
assert.equal(appSrc.includes("s.syncStatus.loggedIn"), true, "App.tsx must subscribe to primitive syncStatus.loggedIn");
assert.equal(appSrc.includes("s.syncStatus.role === \"admin\""), true, "App.tsx must subscribe to primitive isAdmin");
assert.equal(appSrc.includes("prevNavRef"), false, "App.tsx must not use mutable prevNavRef");

// 5. History cap at 15 across client & Rust storage
const tauriLib = fs.readFileSync(path.join(srcDir, "lib/tauri.ts"), "utf8");
assert.equal(tauriLib.includes("historyList(limit = 15)"), true);

const storeSrc = fs.readFileSync(path.join(srcDir, "store/usePortusStore.ts"), "utf8");
assert.equal(storeSrc.includes("historyList(50)"), false, "usePortusStore must not request 50 history items");
assert.equal((storeSrc.match(/historyList\(15\)/g) ?? []).length >= 3, true);

const webBackend = fs.readFileSync(path.join(srcDir, "lib/webBackend.ts"), "utf8");
assert.equal(webBackend.includes("MAX_CONNECTION_HISTORY_ITEMS = 15"), true);
assert.equal(webBackend.includes("pruneWebHistory"), true);
assert.equal(webBackend.includes("activeHistory.length > 100"), false);

const hostsView = fs.readFileSync(path.join(srcDir, "components/HostsView.tsx"), "utf8");
assert.equal(hostsView.includes("history.slice(0, 15)"), true);
assert.equal(hostsView.includes("history.slice(0, 20)"), false);

const storageRs = fs.readFileSync(path.join(clientDir, "src-tauri/src/storage/mod.rs"), "utf8");
assert.equal(storageRs.includes("MAX_CONNECTION_HISTORY_ITEMS: usize = 15"), true);
assert.equal(storageRs.includes("prune_connection_history"), true);

// 6. HostIconBadge wired in HostModal, HostsView, TerminalWorkspace, CommandPalette
for (const rel of [
  "components/HostModal.tsx",
  "components/HostsView.tsx",
  "components/TerminalWorkspace.tsx",
  "components/CommandPalette.tsx",
]) {
  const src = fs.readFileSync(path.join(srcDir, rel), "utf8");
  assert.equal(src.includes("HostIconBadge"), true, `${rel} must use HostIconBadge`);
}

// 7. Version 0.3.2 consistency
const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, "package.json"), "utf8"));
const tauriConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = fs.readFileSync(path.join(clientDir, "src-tauri/Cargo.toml"), "utf8");
assert.equal(pkg.version, "0.3.2");
assert.equal(tauriConf.version, "0.3.2");
assert.equal(cargoToml.includes('version = "0.3.2"'), true);
assert.equal(webBackend.includes('const APP_VERSION = "0.3.2";'), true);

// 8. Android Kotlin raw string & dark launcher icon in patch-android-ime.mjs
const androidPatch = fs.readFileSync(path.join(clientDir, "scripts/patch-android-ime.mjs"), "utf8");
assert.equal(androidPatch.includes("#0E1628"), true);
assert.equal(
  androidPatch.includes('"""{"top":$lastSafeTopDp,"bottom":$lastSafeBottomDp,"left":$lastSafeLeftDp,"right":$lastSafeRightDp}"""'),
  true
);

console.log("v0.3.2 dark default icons, anti-flash page transitions, 15-item history cap, built-in host icons, and version checks passed.");
