import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  pageTransitionClassName,
  resolvePageTransition,
} from "../src/lib/pageTransition.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

// 1. Unit tests for pageTransition.ts
assert.equal(resolvePageTransition(null, "hosts"), "fade");
assert.equal(resolvePageTransition("hosts", "hosts"), "fade");
assert.equal(resolvePageTransition("settings", "settings", "terminal", "sync"), "fade");
assert.equal(resolvePageTransition("hosts", "terminal"), "forward");
assert.equal(resolvePageTransition("hosts", "more"), "forward");
assert.equal(resolvePageTransition("more", "hosts"), "backward");
assert.equal(resolvePageTransition("sftp", "terminal"), "backward");
for (const sub of ["keychain", "tunnels", "settings", "admin"]) {
  assert.equal(
    resolvePageTransition("more", sub),
    "push",
    `more -> ${sub} must push`
  );
  assert.equal(
    resolvePageTransition(sub, "more"),
    "pop",
    `${sub} -> more must pop`
  );
}
assert.equal(pageTransitionClassName("push"), "portus-page-push");
assert.equal(pageTransitionClassName("pop"), "portus-page-pop");
assert.equal(pageTransitionClassName("forward"), "portus-page-forward");
assert.equal(pageTransitionClassName("backward"), "portus-page-backward");
assert.equal(pageTransitionClassName("fade"), "portus-page-fade");

// 2. MobileMoreView static assertions (items 1, 2, 5)
const moreSrc = fs.readFileSync(
  path.join(srcDir, "components/MobileMoreView.tsx"),
  "utf8"
);
assert.equal(moreSrc.includes('t("more.appearance")'), true, "MobileMoreView must use more.appearance");
assert.equal(moreSrc.includes('t("more.syncAppearance")'), false, "MobileMoreView must not use more.syncAppearance");
assert.equal(moreSrc.includes('openMobileSettings("password")'), true, "MobileMoreView must link to password under Keys & Security");
assert.equal(moreSrc.includes("mobileMoreScrollTop"), true, "MobileMoreView must save/restore mobileMoreScrollTop");
assert.equal(moreSrc.includes("setMobileMoreScrollTop"), true, "MobileMoreView must persist scroll top before navigating");
assert.equal(
  moreSrc.includes("mobile-top-safe mobile-bottom-safe h-full w-full overflow-y-auto px-4"),
  true,
  "MobileMoreView must use a non-flex block scroll container with mobile-bottom-safe"
);
const keysSecIdx = moreSrc.indexOf('t("more.keysSecurity")');
const pwIdx = moreSrc.indexOf('openMobileSettings("password")');
const appearanceIdx = moreSrc.indexOf('t("more.appearance")');
assert.ok(keysSecIdx > 0 && pwIdx > keysSecIdx && pwIdx < appearanceIdx, "Change Password row must be under Keys & Security");

// 3. SettingsView static assertions (items 2, 3, 4)
const settingsSrc = fs.readFileSync(
  path.join(srcDir, "components/SettingsView.tsx"),
  "utf8"
);
assert.match(
  settingsSrc,
  /const showChangePassword = isMobile\s*\?\s*mobileSettingsFocus === "password"\s*:\s*syncStatus\.loggedIn;/,
  "SettingsView must show Change Password only on mobile password focus"
);
assert.match(
  settingsSrc,
  /mobile-top-safe mobile-bottom-safe h-full overflow-y-auto px-4 sm:px-6 md:py-6/,
  "SettingsView must use mobile-bottom-safe without sm:p-6 overriding safe padding"
);
const sessionStart = settingsSrc.indexOf("{showSessionAutoLock && (");
const pwStart = settingsSrc.indexOf("{showChangePassword && (");
const syncStart = settingsSrc.indexOf("{showSyncSection && (");
const devIdx = settingsSrc.indexOf('t("settings.authorizedDevices"');
assert.ok(
  sessionStart > 0 && devIdx > sessionStart && devIdx < pwStart && pwStart < syncStart,
  "Authorized Devices must live inside showSessionAutoLock, not showSyncSection"
);

// 4. VaultGate routes mobile mustChangePassword to password focus
const vaultGateSrc = fs.readFileSync(
  path.join(srcDir, "components/VaultGate.tsx"),
  "utf8"
);
assert.equal(
  vaultGateSrc.includes('openMobileSettings("password")'),
  true,
  "VaultGate must route mobile mustChangePassword to password focus"
);
assert.equal(
  vaultGateSrc.includes('openMobileSettings("sync")'),
  false,
  "VaultGate must not route mobile mustChangePassword to sync"
);

// 5. HostsView assertions (items 6, 9, 11)
const hostsSrc = fs.readFileSync(
  path.join(srcDir, "components/HostsView.tsx"),
  "utf8"
);
assert.equal(
  hostsSrc.includes('<div className="h-full w-full overflow-y-auto">'),
  true,
  "HostsView outer scroll container must be non-flex block overflow-y-auto"
);
assert.equal(
  hostsSrc.includes("mobile-top-safe mobile-bottom-safe flex flex-col space-y-4 px-4 md:hidden"),
  true,
  "HostsView mobile container must use mobile-bottom-safe"
);
const mobileHostFnMatch = hostsSrc.match(
  /const renderMobileHostRow = \(host: Host\) => \{([\s\S]*?)^\s{2}\};/m
);
assert.ok(mobileHostFnMatch, "Could not locate renderMobileHostRow");
assert.equal(
  mobileHostFnMatch[1].includes('<div className="min-w-0 flex-1">'),
  true,
  "Mobile host info block must have no onClick handler"
);
assert.equal(
  (mobileHostFnMatch[1].match(/connectHostTerminal/g) ?? []).length,
  1,
  "Mobile host row should only call connectHostTerminal from the explicit connect button"
);

// 6. All 7 search boxes must use a flex container with visible <Search icon (never liquid-glass-card directly on <input>)
const searchChecks = [
  ["HostsView.tsx", /flex w-full max-w-md items-center[\s\S]{0,220}<Search[\s\S]{0,260}<input/],
  ["HostsView.tsx", /liquid-glass-card flex items-center gap-2\.5 rounded-full px-3\.5 py-2\.5[\s\S]{0,200}<Search[\s\S]{0,260}<input/],
  ["KeychainView.tsx", /liquid-glass-card flex items-center gap-2\.5 rounded-full px-3\.5 py-2\.5[\s\S]{0,200}<Search[\s\S]{0,260}<input/],
  ["SnippetsView.tsx", /liquid-glass-card flex items-center gap-2\.5 rounded-full px-3\.5 py-2\.5[\s\S]{0,200}<Search[\s\S]{0,260}<input/],
  ["AdminUsersView.tsx", /liquid-glass-card flex max-w-md items-center gap-2\.5 rounded-full px-3\.5 py-2[\s\S]{0,200}<Search[\s\S]{0,260}<input/],
  ["CommandPalette.tsx", /flex items-center gap-2\.5 border-b border-line px-4 py-3\.5[\s\S]{0,180}<Search[\s\S]{0,220}<input/],
  ["XtermPane.tsx", /Search Overlay[\s\S]{0,260}<Search[\s\S]{0,180}<input/],
];
for (const [file, regex] of searchChecks) {
  const src = fs.readFileSync(path.join(srcDir, "components", file), "utf8");
  assert.match(src, regex, `Search box in ${file} must render <Search inside a flex wrapper before <input`);
  assert.doesNotMatch(
    src,
    /<input[^>]*className="[^"]*liquid-glass-card/,
    `${file} must not place liquid-glass-card directly on <input>`
  );
}

// 7. SftpView disables HTML5 drag on mobile & uses mobile-nav-clearance
const sftpSrc = fs.readFileSync(path.join(srcDir, "components/SftpView.tsx"), "utf8");
assert.equal(sftpSrc.includes("mobile-nav-clearance"), true, "SftpView must use mobile-nav-clearance");
assert.equal(sftpSrc.includes("draggable={allowHtmlDrag}"), true, "SftpView rows must use draggable={allowHtmlDrag}");

// 8. index.css tokens, transitions (no forwards!), and mobile long-press suppression
const css = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
for (const token of [
  "--portus-safe-top",
  "--portus-safe-bottom",
  "--portus-safe-left",
  "--portus-safe-right",
  ".mobile-bottom-safe",
  ".mobile-nav-clearance",
  ".portus-page-fade",
  ".portus-page-forward",
  ".portus-page-backward",
  ".portus-page-push",
  ".portus-page-pop",
  "-webkit-touch-callout: none",
  "user-select: none",
]) {
  assert.equal(css.includes(token), true, `index.css must include ${token}`);
}
for (const cls of ["fade", "forward", "backward", "push", "pop"]) {
  const m = css.match(new RegExp(`\\.portus-page-${cls}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `Missing .portus-page-${cls}`);
  assert.equal(m[1].includes("backwards"), true, `.portus-page-${cls} must use backwards fill-mode`);
  assert.equal(m[1].includes("forwards"), false, `.portus-page-${cls} must NOT use forwards fill-mode`);
}

// 9. App.tsx wires safe-insets sync, long-press guards, and page transitions
const appSrc = fs.readFileSync(path.join(srcDir, "App.tsx"), "utf8");
for (const token of [
  "syncAndroidSafeInsetsToDocument",
  "createInitialNavTransition",
  "advanceNavTransition",
  "nextNavTransition.className",
  'window.addEventListener("contextmenu", onContextMenu, true)',
  'window.addEventListener("selectstart", onSelectStart, true)',
  'window.addEventListener("dragstart", onDragStart, true)',
  "var(--portus-safe-bottom)",
]) {
  assert.equal(appSrc.includes(token), true, `App.tsx must include ${token}`);
}

// 10. i18n parity check for new keys
const enSrc = fs.readFileSync(path.join(srcDir, "i18n/en.ts"), "utf8");
const zhSrc = fs.readFileSync(path.join(srcDir, "i18n/zh.ts"), "utf8");
assert.equal(enSrc.includes('"more.syncAppearance": "Appearance"'), true);
assert.equal(zhSrc.includes('"more.syncAppearance": "外观"'), true);
assert.equal(enSrc.includes('"more.appearance": "Appearance"'), true);
assert.equal(zhSrc.includes('"more.appearance": "外观"'), true);

console.log("v0.3.1 mobile More, Settings, scroll memory, transitions, search icons, no-op host tap, and long-press checks passed.");
