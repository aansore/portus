import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeAppSettings } from "../src/lib/deviceSettings.ts";
import {
  classifyOfflineReason,
  resolveConflictStrategy,
  shouldDegradeToOffline,
} from "../src/lib/offlineSync.ts";
import { randomBytes } from "../src/lib/webCrypto.ts";
import {
  WEB_OFFLINE_VAULT_KEY,
  clearEncryptedOfflineVault,
  loadEncryptedOfflineVault,
  saveEncryptedOfflineVault,
} from "../src/lib/webOfflineCache.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

// 1. Icon verification (full-bleed white corners, Android 66dp safe zone across all 5 densities, centering)
execFileSync("python3", [path.join(__dirname, "verify-icons.py")], { stdio: "inherit" });

// 2. Offline reason classification & degradation helper
assert.equal(classifyOfflineReason("fetch failed", null, false), "network_offline");
assert.equal(classifyOfflineReason("Request timed out after 10s", null, true), "timeout");
assert.equal(classifyOfflineReason("Bad gateway", 504, true), "timeout");
assert.equal(classifyOfflineReason("Unauthorized", 401, true), "auth_failed");
assert.equal(classifyOfflineReason("Session expired or device revoked", null, true), "auth_failed");
assert.equal(classifyOfflineReason("ECONNREFUSED 127.0.0.1:8080", null, true), "unreachable");

assert.equal(shouldDegradeToOffline({ offline: true }), true);
assert.equal(
  shouldDegradeToOffline({ configured: true, loggedIn: false, offlineReason: "auth_failed" }),
  true
);
assert.equal(
  shouldDegradeToOffline({ configured: true, loggedIn: true, offline: false, lastError: null }),
  false
);

// 3. Conflict-safe merge rules
assert.equal(
  resolveConflictStrategy({
    localDirty: true,
    localVersion: 2,
    localUpdatedAt: "2026-12-27T10:00:00Z",
    remoteVersion: 9,
    remoteUpdatedAt: "2026-12-27T12:00:00Z",
    source: "pull",
  }),
  "keep_local_bump",
  "pull must never overwrite dirty local edits"
);
assert.equal(
  resolveConflictStrategy({
    localDirty: true,
    localVersion: 2,
    localUpdatedAt: "2026-12-27T12:05:00Z",
    remoteVersion: 3,
    remoteUpdatedAt: "2026-12-27T12:00:00Z",
    source: "push_conflict",
  }),
  "keep_local_bump",
  "push_conflict must preserve newer local unsynced edits"
);
assert.equal(
  resolveConflictStrategy({
    localDirty: true,
    localVersion: 2,
    localUpdatedAt: "2026-12-27T11:00:00Z",
    remoteVersion: 3,
    remoteUpdatedAt: "2026-12-27T12:00:00Z",
    source: "push_conflict",
  }),
  "apply_remote",
  "push_conflict with strictly newer remote timestamp applies remote"
);
assert.equal(
  resolveConflictStrategy({
    localDirty: false,
    localVersion: 2,
    localUpdatedAt: "2026-12-27T10:00:00Z",
    remoteVersion: 2,
    remoteDeleted: false,
    localDeleted: false,
    remoteUpdatedAt: "2026-12-27T10:00:00Z",
    source: "pull",
  }),
  "noop"
);

// 4. Web encrypted offline vault cache round-trip, wrong-key rejection, zero plaintext, and clear
const storage = createMemoryStorage();
const keyA = randomBytes(32);
const keyB = randomBytes(32);
const secretHostname = "super-secret-prod-node.internal";
const snapshot = {
  version: 1,
  serverCursor: 42,
  lastSyncedAt: "2026-12-27T18:00:00.000Z",
  hosts: [
    {
      id: "h1",
      entity: { id: "h1", name: "prod-1", hostname: secretHostname },
      version: 3,
      deleted: false,
      updatedAt: "2026-12-27T18:00:00.000Z",
      dirty: true,
    },
  ],
  groups: [],
  keys: [],
  snippets: [],
  tunnels: [],
  history: [],
};

assert.equal(saveEncryptedOfflineVault(storage, keyA, snapshot), true);
const rawStored = storage.getItem(WEB_OFFLINE_VAULT_KEY);
assert.ok(rawStored && rawStored.length > 0);
assert.equal(rawStored.includes(secretHostname), false, "offline cache must not contain plaintext");
assert.equal(loadEncryptedOfflineVault(storage, keyB), null, "wrong key must fail decryption");
assert.deepEqual(loadEncryptedOfflineVault(storage, keyA), snapshot);
clearEncryptedOfflineVault(storage);
assert.equal(loadEncryptedOfflineVault(storage, keyA), null);

// 5. customUpdaterUrl removed & legacy stripped; autoCheckUpdates preserved local-only
const defaults = {
  theme: "tokyo-night",
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: 14,
  copyOnSelect: false,
  scrollback: 5000,
  customServerUrl: "",
  autoCheckUpdates: true,
  virtualKeyboardKeys: ["Esc", "Tab"],
  language: "en",
  cursorStyle: "block",
  uiTheme: "system",
};
const normalizedLegacy = normalizeAppSettings(
  { customUpdaterUrl: "https://legacy.example.com", autoCheckUpdates: false },
  defaults
);
assert.equal("customUpdaterUrl" in normalizedLegacy, false);
assert.equal(normalizedLegacy.autoCheckUpdates, false);

const settingsSrc = fs.readFileSync(path.join(srcDir, "components/SettingsView.tsx"), "utf8");
const updaterHookSrc = fs.readFileSync(path.join(srcDir, "hooks/useUpdater.ts"), "utf8");
const rustModelsSrc = fs.readFileSync(path.join(clientDir, "src-tauri/src/models.rs"), "utf8");
const typesSrc = fs.readFileSync(path.join(srcDir, "types/index.ts"), "utf8");
assert.equal(settingsSrc.includes("customUpdaterUrl"), false);
assert.equal(settingsSrc.includes("customUpdaterLabel"), false);
assert.equal(updaterHookSrc.includes("customUpdaterUrl"), false);
assert.equal(rustModelsSrc.includes("custom_updater_url"), false);
assert.equal(typesSrc.includes("customUpdaterUrl"), false);

const zhSrc = fs.readFileSync(path.join(srcDir, "i18n/zh.ts"), "utf8");
const enSrc = fs.readFileSync(path.join(srcDir, "i18n/en.ts"), "utf8");
assert.equal(zhSrc.includes('"settings.autoCheckUpdates": "自动检查更新"'), true);
assert.equal(zhSrc.includes("customUpdaterLabel"), false);
assert.equal(enSrc.includes("customUpdaterLabel"), false);

// 6. Hidden scrollbars on HostsView Groups & Tags + OfflineStatusBanner mounted
const cssSrc = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
assert.equal(cssSrc.includes(".no-scrollbar"), true);
assert.equal(cssSrc.includes("scrollbar-width: none"), true);
assert.equal(cssSrc.includes(".no-scrollbar::-webkit-scrollbar"), true);

const hostsSrc = fs.readFileSync(path.join(srcDir, "components/HostsView.tsx"), "utf8");
const noScrollbarMatches = hostsSrc.match(/no-scrollbar flex items-center gap-1\.5 overflow-x-auto/g) ?? [];
assert.equal(noScrollbarMatches.length, 2, "Expected .no-scrollbar on both Groups and Tags containers");
assert.equal(settingsSrc.includes("<OfflineStatusBanner"), false, "v0.3.5 removes OfflineStatusBanner from E2EE Sync settings");
assert.equal(hostsSrc.includes("<OfflineStatusBanner"), false, "v0.3.5 removes OfflineStatusBanner from HostsView");

const sidebarSrc = fs.readFileSync(path.join(srcDir, "components/Sidebar.tsx"), "utf8");
assert.equal(sidebarSrc.includes("nav.offlineMode"), true);

// 7. Cross-manifest version consistency (>= 0.3.4)
const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, "package.json"), "utf8"));
const tauriConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = fs.readFileSync(path.join(clientDir, "src-tauri/Cargo.toml"), "utf8");
const webBackend = fs.readFileSync(path.join(srcDir, "lib/webBackend.ts"), "utf8");
const mobileMoreSrc = fs.readFileSync(path.join(srcDir, "components/MobileMoreView.tsx"), "utf8");
const ver = pkg.version;
assert.match(ver, /^\d+\.\d+\.\d+$/);
const [maj, min, pat] = ver.split(".").map(Number);
assert.equal(maj > 0 || min > 3 || (min === 3 && pat >= 4), true, `Expected version >= 0.3.4, got ${ver}`);
assert.equal(tauriConf.version, ver);
assert.equal(cargoToml.includes(`version = "${ver}"`), true);
assert.equal(webBackend.includes(`const APP_VERSION = "${ver}";`), true);
assert.equal(sidebarSrc.includes(`platform?.appVersion ?? "${ver}"`), true);
assert.equal(hostsSrc.includes(`platform?.appVersion ?? "${ver}"`), true);
assert.equal(settingsSrc.includes(`platform?.appVersion ?? "${ver}"`), true);
assert.equal(mobileMoreSrc.includes(`platform?.appVersion ?? "${ver}"`), true);

console.log(`v0.3.4 icon safe-zone, offline sync degradation, encrypted offline cache, updater simplification, hidden scrollbars, and version (${ver}) checks passed.`);
