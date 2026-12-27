import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEVICE_SETTINGS_STORAGE_KEY,
  normalizeAppSettings,
  readDeviceSettings,
  writeDeviceSettings,
} from "../src/lib/deviceSettings.ts";
import {
  EXIT_DOUBLE_BACK_WINDOW_MS,
  clearBackOverlaysForTest,
  decideMobileBackAction,
  dismissTopBackOverlay,
  hasBackOverlays,
  popBackOverlay,
  pushBackOverlay,
} from "../src/lib/mobileBackNav.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

// 1. mobileBackNav decision matrix
assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: true,
    unlocked: true,
    activeSection: "settings",
    lastHostsBackAt: 0,
    nowMs: 1000,
  }),
  { action: "dismiss_overlay" }
);

for (const sub of ["keychain", "tunnels", "settings", "admin"]) {
  assert.deepEqual(
    decideMobileBackAction({
      hasOverlay: false,
      unlocked: true,
      activeSection: sub,
      lastHostsBackAt: 0,
      nowMs: 2000,
    }),
    { action: "navigate", section: "more", resetExitPrompt: true },
    `Back from ${sub} must return to more`
  );
}

for (const tab of ["terminal", "sftp", "snippets", "more"]) {
  assert.deepEqual(
    decideMobileBackAction({
      hasOverlay: false,
      unlocked: true,
      activeSection: tab,
      lastHostsBackAt: 0,
      nowMs: 3000,
    }),
    { action: "navigate", section: "hosts", resetExitPrompt: true },
    `Back from ${tab} must return to hosts`
  );
}

assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: false,
    unlocked: true,
    activeSection: "hosts",
    lastHostsBackAt: 0,
    nowMs: 5000,
  }),
  { action: "warn_exit", lastBackAt: 5000 }
);

assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: false,
    unlocked: true,
    activeSection: "hosts",
    lastHostsBackAt: 5000,
    nowMs: 5000 + EXIT_DOUBLE_BACK_WINDOW_MS - 100,
  }),
  { action: "exit" }
);

assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: false,
    unlocked: true,
    activeSection: "hosts",
    lastHostsBackAt: 5000,
    nowMs: 5000 + EXIT_DOUBLE_BACK_WINDOW_MS + 1,
  }),
  { action: "warn_exit", lastBackAt: 5000 + EXIT_DOUBLE_BACK_WINDOW_MS + 1 }
);

// Locked VaultGate also uses double-back exit guard
assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: false,
    unlocked: false,
    activeSection: "settings",
    lastHostsBackAt: 0,
    nowMs: 8000,
  }),
  { action: "warn_exit", lastBackAt: 8000 }
);
assert.deepEqual(
  decideMobileBackAction({
    hasOverlay: false,
    unlocked: false,
    activeSection: "settings",
    lastHostsBackAt: 8000,
    nowMs: 8500,
  }),
  { action: "exit" }
);

// LIFO overlay stack
clearBackOverlaysForTest();
assert.equal(hasBackOverlays(), false);
const calls = [];
const id1 = pushBackOverlay(() => calls.push("first"));
const id2 = pushBackOverlay(() => calls.push("second"));
assert.equal(hasBackOverlays(), true);
assert.equal(dismissTopBackOverlay(), true);
assert.deepEqual(calls, ["second"]);
popBackOverlay(id2); // idempotent after dismissal
assert.equal(dismissTopBackOverlay(), true);
assert.deepEqual(calls, ["second", "first"]);
popBackOverlay(id1);
assert.equal(hasBackOverlays(), false);
assert.equal(dismissTopBackOverlay(), false);

// 2. deviceSettings.ts round-trip, clamping, and error fallback
const defaults = {
  theme: "one-dark",
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: 14,
  copyOnSelect: true,
  scrollback: 5000,
  customServerUrl: "",
  customUpdaterUrl: "",
  autoCheckUpdates: true,
  virtualKeyboardKeys: ["Esc", "Tab", "Ctrl", "Alt"],
  language: "en",
  cursorStyle: "block",
  uiTheme: "system",
};

const mem = createMemoryStorage();
assert.deepEqual(readDeviceSettings(mem, defaults), defaults);
assert.deepEqual(readDeviceSettings(null, defaults), defaults);

const saved = writeDeviceSettings(
  mem,
  {
    ...defaults,
    fontSize: 99,
    scrollback: 100,
    language: "zh",
    cursorStyle: "bar",
    uiTheme: "light",
    virtualKeyboardKeys: [],
  },
  defaults
);
assert.equal(saved.fontSize, 26);
assert.equal(saved.scrollback, 5000);
assert.equal(saved.language, "zh");
assert.equal(saved.cursorStyle, "bar");
assert.equal(saved.uiTheme, "light");
assert.deepEqual(saved.virtualKeyboardKeys, defaults.virtualKeyboardKeys);
assert.ok(mem.getItem(DEVICE_SETTINGS_STORAGE_KEY));
assert.deepEqual(readDeviceSettings(mem, defaults), saved);

const normalized = normalizeAppSettings(
  { fontSize: 3, cursorStyle: "invalid", uiTheme: "purple" },
  defaults
);
assert.equal(normalized.fontSize, 10);
assert.equal(normalized.cursorStyle, "block");
assert.equal(normalized.uiTheme, "system");

const broken = {
  getItem() {
    throw new Error("denied");
  },
  setItem() {
    throw new Error("denied");
  },
};
assert.deepEqual(readDeviceSettings(broken, defaults), defaults);
writeDeviceSettings(broken, defaults, defaults);

// 3. Static assertions for v0.3.0 UI & safety invariants
const sidebarSrc = fs.readFileSync(
  path.join(srcDir, "components/Sidebar.tsx"),
  "utf8"
);
for (const forbidden of ["setUiTheme", "cycleTheme", "openLocalTerminal"]) {
  assert.equal(
    sidebarSrc.includes(forbidden),
    false,
    `Sidebar.tsx must not contain ${forbidden}`
  );
}

const snippetsSrc = fs.readFileSync(
  path.join(srcDir, "components/SnippetsView.tsx"),
  "utf8"
);
assert.equal(
  snippetsSrc.includes("snippets.pageSubtitle"),
  false,
  "SnippetsView.tsx must not render snippets.pageSubtitle"
);
assert.equal(
  snippetsSrc.includes("openEditor(snip)"),
  true,
  "SnippetsView.tsx rows must open editor directly on click"
);
const listSectionMatch = snippetsSrc.match(
  /visibleSnippets\.map\([\s\S]*?\)\)\}\s*<\/div>/
);
assert.ok(listSectionMatch, "Could not locate snippet list rows in SnippetsView.tsx");
assert.equal(
  listSectionMatch[0].includes("<pre"),
  false,
  "SnippetsView.tsx list rows must not display <pre> command details"
);

const hostModalSrc = fs.readFileSync(
  path.join(srcDir, "components/HostModal.tsx"),
  "utf8"
);
assert.equal(
  hostModalSrc.includes("deleteHost"),
  true,
  "HostModal.tsx must support deleting hosts"
);
assert.equal(
  hostModalSrc.includes("ConfirmDialog"),
  true,
  "HostModal.tsx must confirm host deletion with ConfirmDialog"
);

// Zero window.confirm anywhere under client/src
const walkFiles = (dir) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx|js|jsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
};
const allSrcFiles = walkFiles(srcDir);
for (const file of allSrcFiles) {
  const text = fs.readFileSync(file, "utf8");
  assert.equal(
    /\bwindow\.confirm\s*\(/.test(text),
    false,
    `window.confirm is forbidden: ${file}`
  );
}

// ConfirmDialog must be present across all 8 delete-capable components
const confirmComponents = [
  "HostsView.tsx",
  "HostModal.tsx",
  "SnippetsView.tsx",
  "KeychainView.tsx",
  "PortForwardView.tsx",
  "SftpView.tsx",
  "SettingsView.tsx",
  "AdminUsersView.tsx",
];
for (const name of confirmComponents) {
  const src = fs.readFileSync(path.join(srcDir, "components", name), "utf8");
  assert.equal(
    src.includes("ConfirmDialog"),
    true,
    `${name} must use ConfirmDialog for destructive actions`
  );
}

// Liquid Glass & mobile safe-top tokens in index.css
const indexCss = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
for (const cls of [
  ".portus-canvas",
  ".liquid-glass",
  ".liquid-glass-sidebar",
  ".liquid-glass-card",
  ".liquid-glass-pill",
  ".liquid-glass-modal",
  ".mobile-top-safe",
  ".mobile-header-safe",
  "--bg-surface-solid",
]) {
  assert.equal(
    indexCss.includes(cls),
    true,
    `index.css must define ${cls}`
  );
}

// Every var(--...) used across client/src and tailwind.config.js must be defined in index.css
const definedVars = new Set(
  Array.from(indexCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g), (m) => m[1])
);
const missingVars = new Set();
for (const file of [...allSrcFiles, path.join(clientDir, "tailwind.config.js")]) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
    if (!definedVars.has(m[1])) missingVars.add(m[1]);
  }
}
assert.deepEqual(
  Array.from(missingVars).sort(),
  [],
  `Undefined CSS vars: ${Array.from(missingVars).join(", ")}`
);

console.log("v0.3.0 back-nav, device-settings, Liquid Glass, snippets, and ConfirmDialog checks passed.");
