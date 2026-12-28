import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const patchScript = path.join(__dirname, "patch-android-ime.mjs");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "portus-android-patch-test-"));
const mainDir = path.join(tmpRoot, "app", "src", "main");
const pkgDir = path.join(mainDir, "java", "com", "portus", "app");
const valuesDir = path.join(mainDir, "res", "values");
fs.mkdirSync(pkgDir, { recursive: true });
fs.mkdirSync(valuesDir, { recursive: true });

const manifestPath = path.join(mainDir, "AndroidManifest.xml");
const mainActivityPath = path.join(pkgDir, "MainActivity.kt");
const icBgPath = path.join(valuesDir, "ic_launcher_background.xml");

const initialManifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

const initialMainActivity = `package com.portus.app

class MainActivity : TauriActivity()
`;

const initialIcBg = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FFFFFF</color>
</resources>
`;

try {
  fs.writeFileSync(manifestPath, initialManifest, "utf8");
  fs.writeFileSync(mainActivityPath, initialMainActivity, "utf8");
  fs.writeFileSync(icBgPath, initialIcBg, "utf8");

  const env = { ...process.env, PORTUS_ANDROID_MAIN_DIR: mainDir };
  execFileSync(process.execPath, [patchScript], { env, stdio: "inherit" });
  const manifestOnce = fs.readFileSync(manifestPath, "utf8");
  const activityOnce = fs.readFileSync(mainActivityPath, "utf8");
  const icBgOnce = fs.readFileSync(icBgPath, "utf8");

  // Run a second time to verify idempotency
  execFileSync(process.execPath, [patchScript], { env, stdio: "inherit" });
  const manifestTwice = fs.readFileSync(manifestPath, "utf8");
  const activityTwice = fs.readFileSync(mainActivityPath, "utf8");
  const icBgTwice = fs.readFileSync(icBgPath, "utf8");

  assert.equal(manifestTwice, manifestOnce, "AndroidManifest.xml patch must be idempotent");
  assert.equal(activityTwice, activityOnce, "MainActivity.kt patch must be idempotent");
  assert.equal(icBgTwice, icBgOnce, "ic_launcher_background.xml patch must be idempotent");

  // Manifest assertions
  assert.match(manifestOnce, /xmlns:tools="http:\/\/schemas\.android\.com\/tools"/);
  assert.match(manifestOnce, /android:requestLegacyExternalStorage="true"/);
  assert.match(manifestOnce, /android:windowSoftInputMode="adjustResize"/);

  const requiredPermissions = [
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_AUDIO",
    "android.permission.MANAGE_EXTERNAL_STORAGE",
  ];
  for (const perm of requiredPermissions) {
    const matches = manifestOnce.match(new RegExp(perm.replace(/\./g, "\\."), "g")) ?? [];
    assert.equal(matches.length, 1, `Expected exactly 1 declaration of ${perm}, got ${matches.length}`);
  }
  assert.match(manifestOnce, /tools:ignore="ScopedStorage"/);

  // Adaptive icon background assertion (#FFFFFF full-bleed square per v0.3.4)
  assert.match(icBgOnce, /<color name="ic_launcher_background">#FFFFFF<\/color>/);
  assert.doesNotMatch(icBgOnce, /#0E1628/);
  assert.doesNotMatch(icBgOnce, /#F0F5FC/);

  // Adaptive icon XML & safe-zone mipmap assets verification
  const resDir = path.join(mainDir, "res");
  const adaptiveXmlPath = path.join(resDir, "mipmap-anydpi-v26", "ic_launcher.xml");
  const adaptiveRoundXmlPath = path.join(resDir, "mipmap-anydpi-v26", "ic_launcher_round.xml");
  assert.equal(fs.existsSync(adaptiveXmlPath), true, "Expected mipmap-anydpi-v26/ic_launcher.xml");
  assert.equal(fs.existsSync(adaptiveRoundXmlPath), true, "Expected mipmap-anydpi-v26/ic_launcher_round.xml");
  for (const density of ["mipmap-mdpi", "mipmap-hdpi", "mipmap-xhdpi", "mipmap-xxhdpi", "mipmap-xxxhdpi"]) {
    for (const fileName of ["ic_launcher.png", "ic_launcher_round.png", "ic_launcher_foreground.png"]) {
      const iconPath = path.join(resDir, density, fileName);
      assert.equal(fs.existsSync(iconPath), true, `Expected ${iconPath}`);
    }
  }

  // XML well-formedness & safe-zone icon verification via python3
  execFileSync(
    "python3",
    [
      "-c",
      "import sys, xml.etree.ElementTree as ET; [ET.parse(p) for p in sys.argv[1:]]",
      manifestPath,
      icBgPath,
      adaptiveXmlPath,
      adaptiveRoundXmlPath,
    ],
    { stdio: "inherit" }
  );
  execFileSync(
    "python3",
    [path.join(__dirname, "verify-icons.py"), "--android-res", resDir],
    { stdio: "inherit" }
  );

  // MainActivity assertions
  assert.match(activityOnce, /class MainActivity : TauriActivity\(\)/);
  assert.match(activityOnce, /override fun onWebViewCreate\(webView: WebView\)/);
  assert.match(activityOnce, /override fun onResume\(\)/);
  assert.match(activityOnce, /override fun onWindowFocusChanged\(hasFocus: Boolean\)/);
  assert.match(activityOnce, /AndroidStorageBridge/);
  assert.match(activityOnce, /PortusAndroidStorage/);
  assert.match(activityOnce, /hasStoragePermission/);
  assert.match(activityOnce, /getExternalStoragePath/);
  assert.match(activityOnce, /requestStoragePermission/);
  assert.match(activityOnce, /ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION/);
  assert.match(activityOnce, /portus:storage-permission/);
  assert.match(activityOnce, /AndroidSystemBridge/);
  assert.match(activityOnce, /PortusAndroidSystem/);
  assert.match(activityOnce, /setSystemBars/);
  assert.match(activityOnce, /getSafeInsetsJson/);
  assert.equal(
    activityOnce.includes('return """{"top":$lastSafeTopDp,"bottom":$lastSafeBottomDp,"left":$lastSafeLeftDp,"right":$lastSafeRightDp}"""'),
    true,
    "getSafeInsetsJson must emit valid Kotlin raw string JSON"
  );
  assert.doesNotMatch(activityOnce, /return "\{"top"/);
  assert.match(activityOnce, /isAppearanceLightStatusBars/);
  assert.match(activityOnce, /setDecorFitsSystemWindows\(window,\s*false\)/);
  assert.match(activityOnce, /LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS/);
  assert.match(activityOnce, /LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES/);
  assert.match(activityOnce, /view\.setPadding\(0,\s*0,\s*0,\s*if \(imeVisible\) ime\.bottom else 0\)/);
  assert.doesNotMatch(activityOnce, /view\.setPadding\(sysBars\.left,\s*sysBars\.top,\s*sysBars\.right,\s*bottomInset\)/);
  assert.match(activityOnce, /--portus-safe-top/);
  assert.match(activityOnce, /--portus-safe-bottom/);
  // v0.3.3: editable inputs & terminal must keep native WebView long-press enabled
  assert.doesNotMatch(activityOnce, /isLongClickable\s*=\s*false/);
  assert.doesNotMatch(activityOnce, /setOnLongClickListener\s*\{\s*true\s*\}/);
  assert.match(manifestOnce, /android:launchMode="singleTask"/);
  assert.match(activityOnce, /OnBackPressedCallback/);
  assert.match(activityOnce, /__PORTUS_HANDLE_BACK__/);
  assert.match(activityOnce, /private fun exitToBackground\(\)/);
  assert.match(activityOnce, /moveTaskToBack\(true\)/);
  assert.match(activityOnce, /override fun onDestroy\(\)/);
  const backCallbackMatch = activityOnce.match(
    /onBackPressedDispatcher\.addCallback[\s\S]*?\n    \}\)/
  );
  assert.ok(backCallbackMatch, "Expected OnBackPressedCallback block in MainActivity.kt");
  assert.doesNotMatch(
    backCallbackMatch[0],
    /\bfinish\s*\(/,
    "OnBackPressedCallback must NOT call finish() (triggers libhwui destroyed-mutex SIGABRT on reopen)"
  );
  assert.match(activityOnce, /displayCutout/);

  console.log("Android patch idempotency, XML validity, white adaptive icon, Kotlin raw string JSON, immersive status bar, safe insets, restored long-press, safe background back handler, singleTask launchMode, and storage bridge checks passed.");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
