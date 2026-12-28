import fs from "node:fs";
import path from "node:path";

const androidMainDir = path.resolve(
  process.env.PORTUS_ANDROID_MAIN_DIR || "src-tauri/gen/android/app/src/main"
);
const manifestPath = path.join(androidMainDir, "AndroidManifest.xml");
const javaRoot = path.join(androidMainDir, "java");

if (!fs.existsSync(manifestPath)) {
  throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
}
if (!fs.existsSync(javaRoot)) {
  throw new Error(`Android java source root not found at ${javaRoot}`);
}

// 1. Patch AndroidManifest.xml idempotently: storage permissions, legacy external storage, and adjustResize
let manifest = fs.readFileSync(manifestPath, "utf8");

// Ensure xmlns:tools is declared on <manifest ...>
const manifestTagMatch = manifest.match(/<manifest\b[^>]*>/s);
if (!manifestTagMatch) {
  throw new Error("Could not locate <manifest> element in AndroidManifest.xml");
}
if (!/xmlns:tools=/.test(manifestTagMatch[0])) {
  const updatedManifestTag = manifestTagMatch[0].replace(
    ">",
    '\n    xmlns:tools="http://schemas.android.com/tools">'
  );
  manifest = manifest.replace(manifestTagMatch[0], updatedManifestTag);
}

// Inject storage permissions before <application
const requiredPermissions = [
  {
    name: "android.permission.READ_EXTERNAL_STORAGE",
    xml: '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  },
  {
    name: "android.permission.WRITE_EXTERNAL_STORAGE",
    xml: '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />',
  },
  {
    name: "android.permission.READ_MEDIA_IMAGES",
    xml: '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  },
  {
    name: "android.permission.READ_MEDIA_VIDEO",
    xml: '    <uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />',
  },
  {
    name: "android.permission.READ_MEDIA_AUDIO",
    xml: '    <uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />',
  },
  {
    name: "android.permission.MANAGE_EXTERNAL_STORAGE",
    xml: '    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" tools:ignore="ScopedStorage" />',
  },
];

const missingPerms = requiredPermissions.filter(
  (perm) => !manifest.includes(`android:name="${perm.name}"`)
);
if (missingPerms.length > 0) {
  const appTagIdx = manifest.search(/<application\b/);
  if (appTagIdx === -1) {
    throw new Error("Could not locate <application> element in AndroidManifest.xml");
  }
  const block = `${missingPerms.map((p) => p.xml).join("\n")}\n\n`;
  manifest = manifest.slice(0, appTagIdx) + block + manifest.slice(appTagIdx);
}

// Ensure android:requestLegacyExternalStorage="true" on <application>
const appTagMatch = manifest.match(/<application\b[^>]*>/s);
if (!appTagMatch) {
  throw new Error("Could not locate <application> element in AndroidManifest.xml");
}
if (!/android:requestLegacyExternalStorage=/.test(appTagMatch[0])) {
  const updatedAppTag = appTagMatch[0].replace(
    ">",
    '\n        android:requestLegacyExternalStorage="true">'
  );
  manifest = manifest.replace(appTagMatch[0], updatedAppTag);
}

// Ensure android:windowSoftInputMode="adjustResize" on .MainActivity
const activityRegex = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/s;
const match = manifest.match(activityRegex);
if (!match) {
  throw new Error("Could not locate .MainActivity <activity> element in AndroidManifest.xml");
}

let activityTag = match[0];
if (/android:windowSoftInputMode="[^"]*"/.test(activityTag)) {
  activityTag = activityTag.replace(
    /android:windowSoftInputMode="[^"]*"/,
    'android:windowSoftInputMode="adjustResize"'
  );
} else {
  activityTag = activityTag.replace(
    ">",
    '\n            android:windowSoftInputMode="adjustResize">'
  );
}
if (/android:launchMode="[^"]*"/.test(activityTag)) {
  activityTag = activityTag.replace(
    /android:launchMode="[^"]*"/,
    'android:launchMode="singleTask"'
  );
} else {
  activityTag = activityTag.replace(
    ">",
    '\n            android:launchMode="singleTask">'
  );
}
manifest = manifest.replace(match[0], activityTag);
fs.writeFileSync(manifestPath, manifest, "utf8");
console.log(
  `Patched ${manifestPath} with storage permissions, requestLegacyExternalStorage, adjustResize, and singleTask`
);

// 2. Locate MainActivity.kt recursively
function findMainActivity(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivity(full);
      if (found) return found;
    } else if (entry.isFile() && entry.name === "MainActivity.kt") {
      return full;
    }
  }
  return null;
}

const mainActivityPath = findMainActivity(javaRoot);
if (!mainActivityPath) {
  throw new Error(`MainActivity.kt not found under ${javaRoot}`);
}

const existingKotlin = fs.readFileSync(mainActivityPath, "utf8");
const pkgMatch = existingKotlin.match(/^package\s+([^\r\n]+)/m);
const pkgLine = pkgMatch ? `package ${pkgMatch[1].trim()}` : "package io.portus.app";

const patchedKotlin = `${pkgLine}

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.ceil

class MainActivity : TauriActivity() {
  private var lastImeVisible: Boolean? = null
  private var lastImeHeightPx: Int = -1
  private var lastSafeTopDp: Int = 0
  private var lastSafeBottomDp: Int = 0
  private var lastSafeLeftDp: Int = 0
  private var lastSafeRightDp: Int = 0
  private var attachedWebView: WebView? = null
  private var lastIsDark: Boolean = false
  private var lastBgHex: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode =
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      }
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode =
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    super.onCreate(savedInstanceState)

    val nightMode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    lastIsDark = nightMode == Configuration.UI_MODE_NIGHT_YES
    lastBgHex = if (lastIsDark) "#090b10" else "#f2f4f8"
    applySystemBars(lastIsDark, lastBgHex)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (isFinishing || isDestroyed) return
        val contentView = findViewById<View>(android.R.id.content)
        val wv = attachedWebView ?: contentView?.let { findWebView(it) }
        if (wv == null) {
          exitToBackground()
          return
        }
        wv.evaluateJavascript(
          "(function(){ return window.__PORTUS_HANDLE_BACK__ ? window.__PORTUS_HANDLE_BACK__() : 'exit'; })()"
        ) { result ->
          val cleaned = result?.trim()?.trim('"') ?: "exit"
          if (cleaned == "exit") {
            runOnUiThread { exitToBackground() }
          }
        }
      }
    })

    val contentView = findViewById<View>(android.R.id.content) ?: return
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
      val sysBars = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
      val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) && ime.bottom > 0

      // True edge-to-edge immersive: never pad top/left/right or closed-IME bottom.
      // Only resize bottom padding while the soft keyboard (IME) is visible.
      view.setPadding(0, 0, 0, if (imeVisible) ime.bottom else 0)

      val density = view.resources.displayMetrics.density.let { if (it > 0f) it else 1f }
      val topDp = ceil(sysBars.top / density).toInt()
      val bottomDp = if (imeVisible) 0 else ceil(sysBars.bottom / density).toInt()
      val leftDp = ceil(sysBars.left / density).toInt()
      val rightDp = ceil(sysBars.right / density).toInt()
      if (
        lastSafeTopDp != topDp ||
        lastSafeBottomDp != bottomDp ||
        lastSafeLeftDp != leftDp ||
        lastSafeRightDp != rightDp
      ) {
        lastSafeTopDp = topDp
        lastSafeBottomDp = bottomDp
        lastSafeLeftDp = leftDp
        lastSafeRightDp = rightDp
        dispatchSafeInsetsToWebView(view, topDp, bottomDp, leftDp, rightDp)
      }

      val imeHeightDp = (ime.bottom / density).toInt()
      if (lastImeVisible != imeVisible || lastImeHeightPx != ime.bottom) {
        lastImeVisible = imeVisible
        lastImeHeightPx = ime.bottom
        dispatchImeToWebView(view, imeVisible, imeHeightDp)
      }

      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentView)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    attachedWebView = webView
    webView.setBackgroundColor(resolveBgColor(lastIsDark, lastBgHex))
    webView.addJavascriptInterface(AndroidStorageBridge(), "PortusAndroidStorage")
    webView.addJavascriptInterface(AndroidSystemBridge(), "PortusAndroidSystem")
    dispatchStoragePermission(webView)
    dispatchSafeInsets(webView)
  }

  override fun onResume() {
    super.onResume()
    applySystemBars(lastIsDark, lastBgHex)
    attachedWebView?.let {
      dispatchStoragePermission(it)
      dispatchSafeInsets(it)
    }
    findViewById<View>(android.R.id.content)?.let { ViewCompat.requestApplyInsets(it) }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      applySystemBars(lastIsDark, lastBgHex)
    }
  }

  override fun onDestroy() {
    attachedWebView = null
    super.onDestroy()
  }

  private fun exitToBackground() {
    if (isFinishing || isDestroyed) return
    if (!moveTaskToBack(true)) {
      val homeIntent = Intent(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK
      }
      try {
        startActivity(homeIntent)
      } catch (_: Throwable) {
        // Do not call finish(): destroying TauriActivity/WryActivity tears down Tao's
        // process-global event loop and triggers libhwui destroyed-mutex SIGABRT on reopen.
      }
    }
  }

  private fun resolveBgColor(isDark: Boolean, bgHex: String?): Int {
    val resolvedHex = bgHex ?: if (isDark) "#090b10" else "#f2f4f8"
    return try {
      Color.parseColor(resolvedHex)
    } catch (_: IllegalArgumentException) {
      if (isDark) Color.parseColor("#090b10") else Color.parseColor("#f2f4f8")
    }
  }

  private fun applySystemBars(isDark: Boolean, bgHex: String?) {
    lastIsDark = isDark
    if (!bgHex.isNullOrBlank()) {
      lastBgHex = bgHex
    }
    val parsedColor = resolveBgColor(isDark, lastBgHex)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    val decorView = window.decorView
    decorView.setBackgroundColor(parsedColor)
    findViewById<View>(android.R.id.content)?.setBackgroundColor(parsedColor)
    attachedWebView?.setBackgroundColor(parsedColor)
    val controller = WindowCompat.getInsetsController(window, decorView)
    controller.isAppearanceLightStatusBars = !isDark
    controller.isAppearanceLightNavigationBars = !isDark
    @Suppress("DEPRECATION")
    run {
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isStatusBarContrastEnforced = false
      window.isNavigationBarContrastEnforced = false
    }
  }

  private fun checkStorageGranted(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.READ_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED
    }
  }

  private fun externalStoragePath(): String {
    return Environment.getExternalStorageDirectory()?.absolutePath ?: "/storage/emulated/0"
  }

  private fun dispatchSafeInsets(webView: WebView) {
    val topDp = lastSafeTopDp
    val bottomDp = lastSafeBottomDp
    val leftDp = lastSafeLeftDp
    val rightDp = lastSafeRightDp
    val js = "(function(){" +
      "var r=document.documentElement;if(r){" +
      "r.style.setProperty('--portus-safe-top','\${topDp}px');" +
      "r.style.setProperty('--portus-safe-bottom','\${bottomDp}px');" +
      "r.style.setProperty('--portus-safe-left','\${leftDp}px');" +
      "r.style.setProperty('--portus-safe-right','\${rightDp}px');}" +
      "var d={top:$topDp,bottom:$bottomDp,left:$leftDp,right:$rightDp};" +
      "window.__PORTUS_SAFE_INSETS__=d;" +
      "window.dispatchEvent(new CustomEvent('portus:safe-insets',{detail:d}));" +
      "})();"
    webView.post {
      webView.evaluateJavascript(js, null)
    }
  }

  private fun dispatchSafeInsetsToWebView(
    root: View,
    topDp: Int,
    bottomDp: Int,
    leftDp: Int,
    rightDp: Int
  ) {
    lastSafeTopDp = topDp
    lastSafeBottomDp = bottomDp
    lastSafeLeftDp = leftDp
    lastSafeRightDp = rightDp
    val webView = attachedWebView ?: findWebView(root) ?: return
    dispatchSafeInsets(webView)
  }

  private fun dispatchStoragePermission(webView: WebView) {
    val granted = checkStorageGranted()
    val escapedPath = externalStoragePath()
      .replace("\\\\", "\\\\\\\\")
      .replace("'", "\\\\'")
    val js = "window.__PORTUS_ANDROID_STORAGE_GRANTED__ = $granted; " +
      "window.__PORTUS_ANDROID_STORAGE_PATH__ = '$escapedPath'; " +
      "window.dispatchEvent(new CustomEvent('portus:storage-permission', { detail: { granted: $granted, path: '$escapedPath' } }));"
    webView.post {
      webView.evaluateJavascript(js, null)
    }
  }

  private inner class AndroidSystemBridge {
    @JavascriptInterface
    fun setSystemBars(isDark: Boolean, bgHex: String?) {
      runOnUiThread {
        applySystemBars(isDark, bgHex)
      }
    }

    @JavascriptInterface
    fun getSafeInsetsJson(): String {
      return """{"top":$lastSafeTopDp,"bottom":$lastSafeBottomDp,"left":$lastSafeLeftDp,"right":$lastSafeRightDp}"""
    }

    @JavascriptInterface
    fun exitApp() {
      runOnUiThread {
        finish()
      }
    }
  }

  private inner class AndroidStorageBridge {
    @JavascriptInterface
    fun hasStoragePermission(): Boolean = checkStorageGranted()

    @JavascriptInterface
    fun getExternalStoragePath(): String = externalStoragePath()

    @JavascriptInterface
    fun requestStoragePermission() {
      runOnUiThread {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          try {
            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
              data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
          } catch (_: Exception) {
            try {
              startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            } catch (_: Exception) {
              // Device does not expose all-files access settings
            }
          }
        } else {
          this@MainActivity.requestPermissions(
            arrayOf(
              Manifest.permission.READ_EXTERNAL_STORAGE,
              Manifest.permission.WRITE_EXTERNAL_STORAGE
            )
          ) { _ ->
            attachedWebView?.let { dispatchStoragePermission(it) }
          }
        }
      }
    }
  }

  private fun dispatchImeToWebView(root: View, visible: Boolean, heightDp: Int) {
    val webView = findWebView(root) ?: return
    val js = "window.__PORTUS_IME_MANAGED__ = true; window.dispatchEvent(new CustomEvent('portus:ime', { detail: { visible: $visible, height: $heightDp } }));"
    webView.post {
      webView.evaluateJavascript(js, null)
    }
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val found = findWebView(view.getChildAt(i))
        if (found != null) return found
      }
    }
    return null
  }
}
`;

fs.writeFileSync(mainActivityPath, patchedKotlin, "utf8");
console.log(
  `Patched ${mainActivityPath} (${pkgLine}) with WindowInsets IME/cutout listener, AndroidSystemBridge, back handler, and AndroidStorageBridge`
);

// 3. Patch Android adaptive icon background color and install safe-zone mipmap assets idempotently
const resDir = path.join(androidMainDir, "res");
const valuesDir = path.join(resDir, "values");
fs.mkdirSync(valuesDir, { recursive: true });
const icBgPath = path.join(valuesDir, "ic_launcher_background.xml");
const desiredBgXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FFFFFF</color>
</resources>
`;
if (fs.existsSync(icBgPath)) {
  const originalBg = fs.readFileSync(icBgPath, "utf8");
  const patchedBg = /<color\s+name="ic_launcher_background">[^<]*<\/color>/.test(originalBg)
    ? originalBg.replace(
        /<color\s+name="ic_launcher_background">[^<]*<\/color>/,
        '<color name="ic_launcher_background">#FFFFFF</color>'
      )
    : desiredBgXml;
  if (patchedBg !== originalBg) {
    fs.writeFileSync(icBgPath, patchedBg, "utf8");
    console.log(`Patched ${icBgPath} ic_launcher_background -> #FFFFFF`);
  } else {
    console.log(`Verified ${icBgPath} ic_launcher_background already #FFFFFF`);
  }
} else {
  fs.writeFileSync(icBgPath, desiredBgXml, "utf8");
  console.log(`Created ${icBgPath} with ic_launcher_background #FFFFFF`);
}

const androidIconsSrcRoot = path.resolve(
  process.env.PORTUS_ANDROID_ICONS_DIR ||
    path.join(path.dirname(new URL(import.meta.url).pathname), "..", "src-tauri", "icons", "android")
);
const mipmapDensities = [
  "mipmap-mdpi",
  "mipmap-hdpi",
  "mipmap-xhdpi",
  "mipmap-xxhdpi",
  "mipmap-xxxhdpi",
];
if (fs.existsSync(androidIconsSrcRoot)) {
  let copiedCount = 0;
  for (const density of mipmapDensities) {
    const srcDensityDir = path.join(androidIconsSrcRoot, density);
    if (!fs.existsSync(srcDensityDir)) continue;
    const dstDensityDir = path.join(resDir, density);
    fs.mkdirSync(dstDensityDir, { recursive: true });
    for (const fileName of fs.readdirSync(srcDensityDir)) {
      if (!fileName.endsWith(".png")) continue;
      fs.copyFileSync(path.join(srcDensityDir, fileName), path.join(dstDensityDir, fileName));
      copiedCount += 1;
    }
  }
  console.log(
    `Installed ${copiedCount} safe-zone Android mipmap icon files from ${androidIconsSrcRoot}`
  );
} else {
  console.log(`Skipped Android mipmap copy (not found: ${androidIconsSrcRoot})`);
}

const anyDpiDir = path.join(resDir, "mipmap-anydpi-v26");
fs.mkdirSync(anyDpiDir, { recursive: true });
const adaptiveIconXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`;
for (const xmlName of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
  const xmlPath = path.join(anyDpiDir, xmlName);
  const prev = fs.existsSync(xmlPath) ? fs.readFileSync(xmlPath, "utf8") : null;
  if (prev !== adaptiveIconXml) {
    fs.writeFileSync(xmlPath, adaptiveIconXml, "utf8");
    console.log(`Wrote ${xmlPath}`);
  }
}
