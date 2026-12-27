import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  UI_THEME_STORAGE_KEY,
  normalizeCursorStyle,
  normalizeUiThemeMode,
  readCachedUiThemeMode,
  resolveUiTheme,
  writeCachedUiThemeMode,
} from "../src/lib/theme.ts";
import {
  buildPortusDragPayload,
  extractDroppedWebItems,
  extractInputFilesWithRelativePaths,
  hitTestPane,
  isDroppedUploadBatch,
  normalizeRelativeUploadPath,
  parsePortusDragPayload,
} from "../src/lib/sftpDragDrop.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

function createMemoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
  };
}

// 1. theme.ts helpers
assert.equal(normalizeUiThemeMode("light"), "light");
assert.equal(normalizeUiThemeMode("dark"), "dark");
assert.equal(normalizeUiThemeMode("system"), "system");
assert.equal(normalizeUiThemeMode("invalid"), "system");
assert.equal(normalizeUiThemeMode(undefined), "system");

assert.equal(normalizeCursorStyle("block"), "block");
assert.equal(normalizeCursorStyle("underline"), "underline");
assert.equal(normalizeCursorStyle("bar"), "bar");
assert.equal(normalizeCursorStyle("beam"), "block");
assert.equal(normalizeCursorStyle(null), "block");

assert.equal(resolveUiTheme("light", true), "light");
assert.equal(resolveUiTheme("dark", false), "dark");
assert.equal(resolveUiTheme("system", true), "dark");
assert.equal(resolveUiTheme("system", false), "light");

const mem = createMemoryStorage();
assert.equal(readCachedUiThemeMode(null), "system");
assert.equal(readCachedUiThemeMode(mem), "system");
writeCachedUiThemeMode(mem, "light");
assert.equal(mem.getItem(UI_THEME_STORAGE_KEY), "light");
assert.equal(readCachedUiThemeMode(mem), "light");
writeCachedUiThemeMode(mem, "dark");
assert.equal(readCachedUiThemeMode(mem), "dark");

const throwingStorage = {
  getItem() {
    throw new Error("storage denied");
  },
  setItem() {
    throw new Error("storage denied");
  },
};
assert.equal(readCachedUiThemeMode(throwingStorage), "system");
writeCachedUiThemeMode(throwingStorage, "light");

// 2. sftpDragDrop.ts path sanitization & batch detection
assert.equal(
  normalizeRelativeUploadPath("/var/www", "app/index.html"),
  "/var/www/app/index.html"
);
assert.equal(
  normalizeRelativeUploadPath("/var/www/", "../secret/./dir\\file.txt"),
  "/var/www/secret/dir/file.txt"
);
assert.equal(
  normalizeRelativeUploadPath("/", "folder/sub/notes.md"),
  "/folder/sub/notes.md"
);
assert.equal(normalizeRelativeUploadPath("/tmp", "../../.."), "/tmp");
assert.equal(normalizeRelativeUploadPath("/", ""), "/");

assert.equal(isDroppedUploadBatch({ files: [], emptyDirs: [] }), true);
assert.equal(isDroppedUploadBatch([]), false);

// Mock FileSystemDirectoryEntry with nested file + empty subdir
const mockNestedFile = new File(["hello"], "nested.txt", { type: "text/plain" });
const makeDirEntry = (name, children) => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader() {
    let done = false;
    return {
      readEntries(cb) {
        if (done) {
          cb([]);
          return;
        }
        done = true;
        cb(children);
      },
    };
  },
});
const makeFileEntry = (file) => ({
  isFile: true,
  isDirectory: false,
  name: file.name,
  file(cb) {
    cb(file);
  },
});

const rootDir = makeDirEntry("proj", [
  makeDirEntry("src", [makeFileEntry(mockNestedFile)]),
  makeDirEntry("empty-dir", []),
]);

const droppedBatch = await extractDroppedWebItems({
  items: [
    {
      kind: "file",
      webkitGetAsEntry: () => rootDir,
    },
  ],
  files: [],
});
assert.equal(droppedBatch.files.length, 1);
assert.equal(droppedBatch.files[0].relativePath, "proj/src/nested.txt");
assert.equal(droppedBatch.files[0].file, mockNestedFile);
assert.deepEqual(droppedBatch.emptyDirs, ["proj/empty-dir"]);

// Fallback when webkitGetAsEntry is unavailable
const fallbackFile = new File(["abc"], "b.txt");
Object.defineProperty(fallbackFile, "webkitRelativePath", {
  value: "outer/../inner\\b.txt",
});
const fallbackBatch = extractInputFilesWithRelativePaths([fallbackFile]);
assert.equal(fallbackBatch.files.length, 1);
assert.equal(fallbackBatch.files[0].relativePath, "outer/inner/b.txt");
assert.deepEqual(fallbackBatch.emptyDirs, []);

// hitTestPane with DPR=2
const rect = { left: 400, top: 100, right: 800, bottom: 500 };
assert.equal(hitTestPane({ x: 1000, y: 400 }, 2, rect), true); // logical (500, 200)
assert.equal(hitTestPane({ x: 500, y: 400 }, 2, rect), false); // logical (250, 200)
assert.equal(hitTestPane({ x: 1000, y: 400 }, 2, null), false);

// Drag payload roundtrip & legacy string-array fallback
const payload = buildPortusDragPayload([
  { path: "/remote/dir", name: "dir", isDir: true },
  { path: "/remote/a.txt", name: "a.txt", isDir: false },
]);
assert.deepEqual(parsePortusDragPayload(payload), [
  { path: "/remote/dir", name: "dir", isDir: true },
  { path: "/remote/a.txt", name: "a.txt", isDir: false },
]);
assert.deepEqual(parsePortusDragPayload(JSON.stringify(["/legacy/file.log"])), [
  { path: "/legacy/file.log", name: "file.log", isDir: false },
]);
assert.deepEqual(parsePortusDragPayload("not-json"), []);

// 3. Static assertions for v0.2.7 invariants
const sidebarSrc = fs.readFileSync(
  path.join(srcDir, "components/Sidebar.tsx"),
  "utf8"
);
assert.equal(
  sidebarSrc.includes("openLocalTerminal"),
  false,
  "Sidebar.tsx must not contain openLocalTerminal"
);
assert.equal(
  sidebarSrc.includes("nav.localTerminal"),
  false,
  "Sidebar.tsx must not contain nav.localTerminal"
);

const tailwindSrc = fs.readFileSync(
  path.join(clientDir, "tailwind.config.js"),
  "utf8"
);
assert.equal(
  tailwindSrc.includes('darkMode: "class"'),
  true,
  'tailwind.config.js must enable darkMode: "class"'
);

const indexHtml = fs.readFileSync(path.join(clientDir, "index.html"), "utf8");
assert.equal(
  indexHtml.includes("portus_ui_theme_mode"),
  true,
  "index.html must read portus_ui_theme_mode before paint"
);
assert.equal(
  indexHtml.includes("bg-[#0b0e14]"),
  false,
  "index.html must not hardcode dark bg-[#0b0e14]"
);

// Verify every var(--...) used in client/src and tailwind.config.js is defined in index.css
const indexCss = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
const definedVars = new Set(
  Array.from(indexCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g), (m) => m[1])
);
const walkFiles = (dir) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx|js|css)$/.test(entry.name)) out.push(full);
  }
  return out;
};
const filesToScan = [...walkFiles(srcDir), path.join(clientDir, "tailwind.config.js")];
const missingVars = new Set();
for (const file of filesToScan) {
  const content = fs.readFileSync(file, "utf8");
  for (const match of content.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
    if (!definedVars.has(match[1])) missingVars.add(match[1]);
  }
}
assert.deepEqual(
  Array.from(missingVars).sort(),
  [],
  `Undefined CSS vars referenced: ${Array.from(missingVars).join(", ")}`
);

console.log("v0.2.7 feature, drag-drop, theme, sidebar, and CSS variable checks passed.");
