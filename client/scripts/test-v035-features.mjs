import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SYNC_FAILURE_RETRY_COOLDOWN_MS,
  getSyncButtonClasses,
  getSyncButtonState,
  isSyncConnectionError,
  shouldDeferBackgroundSyncRetry,
} from "../src/lib/syncUi.ts";
import {
  MAX_IMPORT_FILE_BYTES,
  PORTUS_EXPORT_ENCRYPTED_FORMAT,
  PORTUS_EXPORT_FORMAT,
  buildEncryptedExportEnvelope,
  buildPlaintextExportPayload,
  buildVaultImportPlan,
  decryptEncryptedImport,
  inspectRawImportText,
  preflightImportPayload,
} from "../src/lib/vaultPortability.ts";
import {
  DEFAULT_FONT_FAMILY,
  EMOJI_FONT_FALLBACKS,
  NERD_FONT_FAMILY,
  buildTerminalFontFamily,
} from "../src/lib/terminalFontFamily.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

// 1. Android double-back exit & reopen crash fix checks
const patchSrc = fs.readFileSync(path.join(__dirname, "patch-android-ime.mjs"), "utf8");
assert.equal(patchSrc.includes('android:launchMode="singleTask"'), true);
assert.equal(patchSrc.includes("private fun exitToBackground()"), true);
assert.equal(patchSrc.includes("moveTaskToBack(true)"), true);
assert.equal(patchSrc.includes("override fun onDestroy()"), true);
const appSrc = fs.readFileSync(path.join(srcDir, "App.tsx"), "utf8");
assert.equal(appSrc.includes('if (outcome.action === "exit")'), true);
assert.equal(appSrc.includes("lastHostsBackAtRef.current = 0;"), true);
assert.equal(appSrc.includes("state.vaultStatus.lockTimeoutMinutes === 0"), true);

// 2. Offline-first startup chain (local first, background async remote sync)
const storeSrc = fs.readFileSync(path.join(srcDir, "store/usePortusStore.ts"), "utf8");
const phaseAIdx = storeSrc.indexOf("loadingData: false,");
const bgRefreshIdx = storeSrc.indexOf("syncRefreshProfile().catch(() => null)");
assert.ok(phaseAIdx > 0 && bgRefreshIdx > phaseAIdx, "usePortusStore must finish local loadingData before remote syncRefreshProfile");

const webBackendSrc = fs.readFileSync(path.join(srcDir, "lib/webBackend.ts"), "utf8");
assert.equal(webBackendSrc.includes("restoreWebSessionAndSyncInBackground"), true);
assert.equal(webBackendSrc.includes("if (hasOfflineCache) {"), true);
assert.equal(webBackendSrc.includes("void webSyncNow().catch(() => {"), true);
assert.equal(webBackendSrc.includes("export async function webVaultImportAtomic("), true);

// 3. HostsView removes sync banner/prompt text; More -> E2EE Sync cleaned up; Data Import/Export in Keys & Security
const hostsSrc = fs.readFileSync(path.join(srcDir, "components/HostsView.tsx"), "utf8");
assert.equal(hostsSrc.includes("OfflineStatusBanner"), false, "HostsView must not import or render OfflineStatusBanner");
assert.equal(hostsSrc.includes('t("nav.offlineMode")'), false, "HostsView must not render offline sync text prompt");
assert.equal(hostsSrc.includes('t("nav.e2eeSynced")'), false, "HostsView must not render synced text prompt");
assert.equal(hostsSrc.includes("getSyncButtonClasses("), true, "HostsView mobile sync button must use syncUi classes");

const mobileMoreSrc = fs.readFileSync(path.join(srcDir, "components/MobileMoreView.tsx"), "utf8");
assert.equal(mobileMoreSrc.includes('data-testid="more-e2ee-sync-row"'), true);
assert.equal(mobileMoreSrc.includes("offline.lastSynced"), true);
assert.equal(mobileMoreSrc.includes("formatShortSyncTime("), true, "More -> E2EE Sync must format concise last-sync time");
assert.equal(mobileMoreSrc.includes("syncStatus.email"), false, "More -> E2EE Sync must NOT show email");
assert.equal(mobileMoreSrc.includes("RefreshCw"), false, "More -> E2EE Sync must NOT have circular sync button");
assert.equal(mobileMoreSrc.includes("triggerSyncNow"), false, "More -> E2EE Sync must NOT trigger sync from removed circular button");
assert.equal(mobileMoreSrc.includes("offline.reasonUnreachable"), false, "More -> E2EE Sync must NOT display sync error reason text");
assert.equal(mobileMoreSrc.includes("errorText"), false, "More -> E2EE Sync must NOT render sync error text below last synced time");
assert.equal(mobileMoreSrc.includes("bg-red-500/15"), true, "More -> E2EE Sync must use red color on sync error");
assert.equal(mobileMoreSrc.includes('data-testid="more-data-portability-row"'), true);
const keysSecIdx = mobileMoreSrc.indexOf('t("more.keysSecurity")');
const dataRowIdx = mobileMoreSrc.indexOf('data-testid="more-data-portability-row"');
const appearanceIdx = mobileMoreSrc.indexOf('t("more.appearance")');
assert.ok(
  keysSecIdx > 0 && dataRowIdx > keysSecIdx && dataRowIdx < appearanceIdx,
  "Data Import & Export row must be placed inside Keys & Security section"
);

const settingsSrc = fs.readFileSync(path.join(srcDir, "components/SettingsView.tsx"), "utf8");
assert.equal(settingsSrc.includes("OfflineStatusBanner"), false, "SettingsView E2EE Sync must NOT import or render OfflineStatusBanner");
assert.equal(settingsSrc.includes("offline.failureDetail"), false, "SettingsView E2EE Sync must NOT render failure detail banner");
assert.equal(settingsSrc.includes("getSyncButtonClasses("), true);
assert.equal(settingsSrc.includes("<DataPortabilitySection />"), true);

const sidebarSrc = fs.readFileSync(path.join(srcDir, "components/Sidebar.tsx"), "utf8");
assert.equal(sidebarSrc.includes("getSyncButtonClasses("), true);

// 4. Sync buttons: normal style when healthy, red ONLY on connection error ("offline" | "warning")
assert.equal(isSyncConnectionError("offline"), true);
assert.equal(isSyncConnectionError("warning"), true);
assert.equal(isSyncConnectionError("synced"), false);
assert.equal(isSyncConnectionError("syncing"), false);
assert.equal(isSyncConnectionError("pending"), false);
assert.equal(isSyncConnectionError("unconfigured"), false);

assert.equal(getSyncButtonClasses("synced", "solid").includes("bg-brand"), true);
assert.equal(getSyncButtonClasses("synced", "solid").includes("bg-red-600"), false);
assert.equal(getSyncButtonClasses("synced", "icon").includes("liquid-glass-pill"), true);
assert.equal(getSyncButtonClasses("synced", "icon").includes("bg-red-600"), false);
assert.equal(getSyncButtonClasses("synced", "sidebar").includes("bg-red-600"), false);
assert.equal(getSyncButtonClasses("syncing", "solid").includes("bg-red-600"), false);
assert.equal(getSyncButtonClasses("pending", "sidebar").includes("bg-red-600"), false);
assert.equal(getSyncButtonClasses("unconfigured", "sidebar").includes("bg-red-600"), false);

for (const errState of ["offline", "warning"]) {
  const solid = getSyncButtonClasses(errState, "solid");
  const icon = getSyncButtonClasses(errState, "icon");
  const sidebar = getSyncButtonClasses(errState, "sidebar");
  for (const cls of [solid, icon, sidebar]) {
    assert.equal(cls.includes("bg-red-600"), true);
    assert.equal(cls.includes("text-white"), true);
    assert.equal(cls.includes("dark:bg-red-600"), true);
    assert.equal(cls.includes("dark:text-white"), true);
    assert.equal(cls.includes("bg-amber-400"), false);
  }
}
assert.equal(getSyncButtonState({ configured: false, loggedIn: false, syncing: false }), "unconfigured");

// 4b. 30s sync failure retry cooldown checks
assert.equal(SYNC_FAILURE_RETRY_COOLDOWN_MS, 30_000);
assert.equal(shouldDeferBackgroundSyncRetry(0, 1000), false);
assert.equal(shouldDeferBackgroundSyncRetry(1000, 29_000), true);
assert.equal(shouldDeferBackgroundSyncRetry(1000, 31_000), false);
assert.equal(appSrc.includes("SYNC_FAILURE_RETRY_COOLDOWN_MS"), true);
assert.equal(storeSrc.includes("shouldDeferBackgroundSyncRetry("), true);
assert.equal(webBackendSrc.includes("const WEB_SYNC_RETRY_DELAY_MS = 30_000;"), true);
const rustSyncSrc = fs.readFileSync(path.join(clientDir, "src-tauri/src/sync/mod.rs"), "utf8");
assert.equal(rustSyncSrc.includes("const SYNC_RETRY_DELAY_SECS: u64 = 30;"), true);
assert.equal(rustSyncSrc.includes("last_failure_at: Option<std::time::Instant>"), true);

// 5. Data Portability engine checks
const now = "2026-12-28T00:00:00.000Z";
const sampleSettings = {
  theme: "tokyo-night",
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: 15,
  copyOnSelect: true,
  scrollback: 10000,
  customServerUrl: "https://private-should-never-export.example",
  autoCheckUpdates: false,
  virtualKeyboardKeys: ["Esc", "Tab"],
  language: "zh",
  cursorStyle: "bar",
  uiTheme: "dark",
};

const sampleVault = {
  groups: [
    { id: "g1", name: "Production", parentId: null, icon: null, color: "#22c55e", createdAt: now, updatedAt: now },
  ],
  hosts: [
    {
      id: "h1",
      name: "app-01",
      hostname: "10.0.1.10",
      port: 22,
      username: "deploy",
      groupId: "g1",
      tags: ["prod", "web"],
      pinned: true,
      protocol: "ssh",
      authType: "password",
      password: "SUPER_SECRET_PASSWORD",
      keyId: "k1",
      certificate: "CERT_BODY",
      jumpHostId: null,
      proxyType: "socks5",
      proxyHost: "127.0.0.1",
      proxyPort: 1080,
      proxyUsername: "proxyuser",
      proxyPassword: "SECRET_PROXY_PASSWORD",
      agentForwarding: false,
      keepaliveIntervalSecs: 30,
      autoReconnect: true,
      notes: "Primary app node",
      icon: "ubuntu",
      createdAt: now,
      updatedAt: now,
    },
  ],
  keys: [
    {
      id: "k1",
      name: "deploy-key",
      keyType: "ed25519",
      publicKey: "ssh-ed25519 AAAA...",
      privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----SECRET",
      passphrase: "KEY_PASS",
      certificate: null,
      fingerprint: "SHA256:abc123",
      createdAt: now,
      updatedAt: now,
    },
  ],
  snippets: [
    {
      id: "s1",
      name: "Disk Usage",
      groupName: "Ops",
      command: "df -h",
      description: "Check disk",
      variables: [],
      createdAt: now,
      updatedAt: now,
    },
  ],
  tunnels: [
    {
      id: "t1",
      name: "DB Local",
      hostId: "h1",
      forwardType: "local",
      bindAddress: "127.0.0.1",
      bindPort: 15432,
      targetHost: "127.0.0.1",
      targetPort: 5432,
      autoStart: false,
      createdAt: now,
      updatedAt: now,
    },
  ],
  settings: sampleSettings,
};

// 5a. Plaintext export ALWAYS strips secrets and customServerUrl, with valid SHA-256 checksum
const plain = buildPlaintextExportPayload({
  vault: sampleVault,
  appVersion: "0.3.5",
  includeSecrets: true, // MUST still be stripped in plaintext!
});
assert.equal(plain.format, PORTUS_EXPORT_FORMAT);
assert.equal(plain.schemaVersion, 1);
assert.equal(plain.includesSecrets, false);
assert.equal(plain.data.sshKeys.length, 0);
assert.equal(plain.data.hosts[0].password, null);
assert.equal(plain.data.hosts[0].proxyPassword, null);
assert.equal(plain.data.hosts[0].certificate, null);
assert.equal(plain.data.hosts[0].keyId, null);
assert.equal("customServerUrl" in plain.data.settings, false);
assert.equal(plain.excludedSecrets.sshKeysOmitted, 1);
assert.equal(plain.excludedSecrets.hostPasswordsOmitted, 1);
assert.equal(plain.excludedSecrets.proxyPasswordsOmitted, 1);
assert.equal(plain.excludedSecrets.certificatesOmitted, 1);
const plainJson = JSON.stringify(plain);
assert.equal(plainJson.includes("SUPER_SECRET_PASSWORD"), false);
assert.equal(plainJson.includes("SECRET_PROXY_PASSWORD"), false);
assert.equal(plainJson.includes("OPENSSH PRIVATE KEY"), false);
assert.equal(plainJson.includes("private-should-never-export"), false);

// 5b. Preflight inspection & tampered checksum rejection
const inspectedPlain = inspectRawImportText(plainJson);
assert.equal(inspectedPlain.kind, "plaintext");
const emptyVault = {
  hosts: [],
  groups: [],
  keys: [],
  snippets: [],
  tunnels: [],
  settings: { ...sampleSettings, customServerUrl: "https://keep-local.example" },
};
const preflightOk = preflightImportPayload(inspectedPlain.payload, emptyVault, false);
assert.equal(preflightOk.valid, true);
assert.equal(preflightOk.checksumValid, true);
assert.equal(preflightOk.counts.hosts.added, 1);
assert.equal(preflightOk.counts.groups.added, 1);
assert.equal(preflightOk.tagsCount, 2);

const tampered = structuredClone(plain);
tampered.data.hosts[0].hostname = "evil.example";
const preflightTampered = preflightImportPayload(tampered, emptyVault, false);
assert.equal(preflightTampered.valid, false);
assert.equal(preflightTampered.checksumValid, false);

// 5c. Oversized file rejection
assert.throws(
  () => inspectRawImportText("{}", MAX_IMPORT_FILE_BYTES + 1),
  /MB limit/
);

// 5d. Encrypted package round-trip (with fast test KDF params), wrong passphrase rejection, opt-in secrets
const fastKdf = { memory_kib: 1024, iterations: 1, parallelism: 1 };
const envelope = await buildEncryptedExportEnvelope(
  { vault: sampleVault, appVersion: "0.3.5", includeSecrets: true },
  "correct-horse-battery",
  fastKdf
);
assert.equal(envelope.format, PORTUS_EXPORT_ENCRYPTED_FORMAT);
assert.equal(envelope.encrypted, true);
assert.equal(envelope.includesSecrets, true);
const encJson = JSON.stringify(envelope);
assert.equal(encJson.includes("SUPER_SECRET_PASSWORD"), false);
assert.equal(encJson.includes("10.0.1.10"), false);

const inspectedEnc = inspectRawImportText(encJson);
assert.equal(inspectedEnc.kind, "encrypted_locked");
await assert.rejects(
  () => decryptEncryptedImport(inspectedEnc.envelope, "wrong-passphrase"),
  /Incorrect passphrase/
);
const decrypted = await decryptEncryptedImport(inspectedEnc.envelope, "correct-horse-battery");
assert.equal(decrypted.includesSecrets, true);
assert.equal(decrypted.data.sshKeys.length, 1);
assert.equal(decrypted.data.hosts[0].password, "SUPER_SECRET_PASSWORD");
const preflightEnc = preflightImportPayload(decrypted, emptyVault, true);
assert.equal(preflightEnc.valid, true);
assert.equal(preflightEnc.counts.sshKeys.added, 1);

// 5e. Conflict strategies (skip / overwrite / merge) & local secret preservation
const localConflictVault = {
  ...sampleVault,
  groups: [
    { id: "local-g1", name: "production", parentId: null, icon: "server", color: null, createdAt: now, updatedAt: now },
  ],
  hosts: [
    {
      ...sampleVault.hosts[0],
      id: "local-h1",
      groupId: "local-g1",
      tags: ["prod", "existing-tag"],
      notes: "",
      pinned: false,
      password: "KEEP_LOCAL_PASSWORD",
      proxyPassword: "KEEP_LOCAL_PROXY_PASSWORD",
      keyId: "local-k1",
      certificate: "KEEP_LOCAL_CERT",
    },
  ],
};
const incomingForMerge = buildPlaintextExportPayload({
  vault: {
    ...sampleVault,
    hosts: [{ ...sampleVault.hosts[0], tags: ["prod", "imported-tag"], pinned: true }],
  },
  appVersion: "0.3.5",
});

const skipPlan = buildVaultImportPlan(incomingForMerge, localConflictVault, "skip");
assert.equal(skipPlan.summary.groupsSkipped, 1);
assert.equal(skipPlan.summary.hostsSkipped, 1);
assert.equal(skipPlan.bundle.hosts.length, 0);

const overwritePlan = buildVaultImportPlan(incomingForMerge, localConflictVault, "overwrite", {
  applySettings: true,
});
assert.equal(overwritePlan.summary.hostsUpdated, 1);
assert.equal(overwritePlan.bundle.hosts[0].id, "local-h1");
assert.equal(overwritePlan.bundle.hosts[0].groupId, "local-g1");
assert.equal(overwritePlan.bundle.hosts[0].password, "KEEP_LOCAL_PASSWORD");
assert.equal(overwritePlan.bundle.hosts[0].proxyPassword, "KEEP_LOCAL_PROXY_PASSWORD");
assert.equal(overwritePlan.bundle.hosts[0].keyId, "local-k1");
assert.equal(overwritePlan.bundle.hosts[0].certificate, "KEEP_LOCAL_CERT");
assert.equal(overwritePlan.bundle.settings.customServerUrl, sampleSettings.customServerUrl);

const mergePlan = buildVaultImportPlan(incomingForMerge, localConflictVault, "merge");
assert.equal(mergePlan.summary.hostsUpdated, 1);
assert.deepEqual(
  mergePlan.bundle.hosts[0].tags.sort(),
  ["existing-tag", "imported-tag", "prod"]
);
assert.equal(mergePlan.bundle.hosts[0].notes, "Primary app node");
assert.equal(mergePlan.bundle.hosts[0].pinned, true);
assert.equal(mergePlan.bundle.hosts[0].password, "KEEP_LOCAL_PASSWORD");

// 6. Rust atomic import & save command registration
const rustStorageSrc = fs.readFileSync(path.join(clientDir, "src-tauri/src/storage/mod.rs"), "utf8");
const rustLibSrc = fs.readFileSync(path.join(clientDir, "src-tauri/src/lib.rs"), "utf8");
assert.equal(rustStorageSrc.includes("pub fn vault_import_atomic"), true);
assert.equal(rustStorageSrc.includes("unchecked_transaction"), true);
assert.equal(rustLibSrc.includes("commands::vault_import_atomic"), true);
assert.equal(rustLibSrc.includes("commands::vault_export_save_file"), true);

// 7. Version >= 0.3.5 consistency across manifests & UI fallbacks
const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, "package.json"), "utf8"));
const tauriConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = fs.readFileSync(path.join(clientDir, "src-tauri/Cargo.toml"), "utf8");
const [maj, min, pat] = pkg.version.split(".").map(Number);
assert.equal(maj > 0 || min > 3 || (min === 3 && pat >= 5), true, `Expected version >= 0.3.5, got ${pkg.version}`);
assert.equal(tauriConf.version, pkg.version);
assert.equal(cargoToml.includes(`version = "${pkg.version}"`), true);
assert.equal(webBackendSrc.includes(`const APP_VERSION = "${pkg.version}";`), true);
assert.equal(sidebarSrc.includes(`platform?.appVersion ?? "${pkg.version}"`), true);
assert.equal(hostsSrc.includes(`platform?.appVersion ?? "${pkg.version}"`), true);
assert.equal(settingsSrc.includes(`platform?.appVersion ?? "${pkg.version}"`), true);
assert.equal(mobileMoreSrc.includes(`platform?.appVersion ?? "${pkg.version}"`), true);

// 8. Terminal Nerd Font fallback, Unicode 15 grapheme clusters (ZWJ Emoji), and ligatures
const resolvedDefault = buildTerminalFontFamily(DEFAULT_FONT_FAMILY);
assert.equal(
  resolvedDefault,
  `"JetBrains Mono", ${NERD_FONT_FAMILY}, ${EMOJI_FONT_FALLBACKS.join(", ")}, monospace`
);
const resolvedCustom = buildTerminalFontFamily('"Maple Mono"');
assert.equal(
  resolvedCustom,
  `"Maple Mono", ${NERD_FONT_FAMILY}, ${EMOJI_FONT_FALLBACKS.join(", ")}, monospace`
);
const resolvedBareMono = buildTerminalFontFamily("monospace");
assert.equal(
  resolvedBareMono,
  `${NERD_FONT_FAMILY}, ${EMOJI_FONT_FALLBACKS.join(", ")}, monospace`
);
const resolvedDedup = buildTerminalFontFamily(
  `"JetBrains Mono", ${NERD_FONT_FAMILY}, "Apple Color Emoji", monospace`
);
assert.equal(resolvedDedup.split(NERD_FONT_FAMILY).length - 1, 1);
assert.equal(resolvedDedup.split('"Apple Color Emoji"').length - 1, 1);
assert.equal(resolvedDedup.endsWith(", monospace"), true);

const terminalFontsSrc = fs.readFileSync(path.join(srcDir, "themes/terminalFonts.ts"), "utf8");
assert.equal(terminalFontsSrc.includes('@azurity/pure-nerd-font/pure-nerd-font.css'), true);

const xtermPaneSrc = fs.readFileSync(path.join(srcDir, "components/XtermPane.tsx"), "utf8");
assert.equal(xtermPaneSrc.includes("UnicodeGraphemesAddon"), true);
assert.equal(xtermPaneSrc.includes('term.unicode.activeVersion = "15-graphemes"'), true);
assert.equal(xtermPaneSrc.includes("customGlyphs: true"), true);
assert.equal(xtermPaneSrc.includes("LigaturesAddon"), true);
assert.equal(xtermPaneSrc.includes("buildTerminalFontFamily("), true);
assert.equal(xtermPaneSrc.includes("loadTerminalFonts("), true);
assert.equal(xtermPaneSrc.includes("NERD_FONT_PRELOAD_SAMPLE"), true);
assert.equal(xtermPaneSrc.includes("term.clearTextureAtlas()"), true);
const ligaturesIdx = xtermPaneSrc.indexOf("new LigaturesAddon()");
const webglIdx = xtermPaneSrc.indexOf("new WebglAddon()");
assert.ok(
  ligaturesIdx > 0 && webglIdx > ligaturesIdx,
  "LigaturesAddon must be loaded before WebglAddon"
);
assert.equal(settingsSrc.includes("buildTerminalFontFamily(settings.fontFamily)"), true);
assert.ok(pkg.dependencies["@azurity/pure-nerd-font"]);
assert.ok(pkg.dependencies["@xterm/addon-unicode-graphemes"]);
assert.ok(pkg.dependencies["@xterm/addon-ligatures"]);

console.log(`v0.3.5 Android reopen crash fix, offline-first startup, More E2EE Sync status, red sync error buttons, data import/export & rollback, terminal Nerd Font/Emoji/ligatures, and version (${pkg.version}) consistency checks passed.`);
