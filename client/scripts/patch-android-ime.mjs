import fs from "node:fs";
import path from "node:path";

const androidMainDir = path.resolve("src-tauri/gen/android/app/src/main");
const manifestPath = path.join(androidMainDir, "AndroidManifest.xml");
const javaRoot = path.join(androidMainDir, "java");

if (!fs.existsSync(manifestPath)) {
  throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
}
if (!fs.existsSync(javaRoot)) {
  throw new Error(`Android java source root not found at ${javaRoot}`);
}

// 1. Patch AndroidManifest.xml with android:windowSoftInputMode="adjustResize"
let manifest = fs.readFileSync(manifestPath, "utf8");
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
manifest = manifest.replace(match[0], activityTag);
fs.writeFileSync(manifestPath, manifest, "utf8");
console.log(`Patched ${manifestPath} with android:windowSoftInputMode="adjustResize"`);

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

import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.max

class MainActivity : TauriActivity() {
  private var lastImeVisible: Boolean? = null
  private var lastImeHeightPx: Int = -1

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    val contentView = findViewById<View>(android.R.id.content) ?: return
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
      val sysBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
      val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) && ime.bottom > 0
      val bottomInset = max(sysBars.bottom, ime.bottom)

      view.setPadding(sysBars.left, sysBars.top, sysBars.right, bottomInset)

      val density = view.resources.displayMetrics.density
      val imeHeightDp = if (density > 0f) (ime.bottom / density).toInt() else ime.bottom
      if (lastImeVisible != imeVisible || lastImeHeightPx != ime.bottom) {
        lastImeVisible = imeVisible
        lastImeHeightPx = ime.bottom
        dispatchImeToWebView(view, imeVisible, imeHeightDp)
      }

      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentView)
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
console.log(`Patched ${mainActivityPath} (${pkgLine}) with WindowInsets IME listener`);
