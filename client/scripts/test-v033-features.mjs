import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyBatchErrorToJob,
  applyBatchResultsToJob,
  cancelBatchJob,
  classifyHostExecResult,
  createInitialBatchJob,
  formatAllBatchOutputForCopy,
  formatHostOutputForCopy,
  getRetryableHostIds,
  markBatchHostsRunning,
} from "../src/lib/batchExec.ts";
import {
  filterHostIconPresets,
  HOST_ICON_PRESETS,
} from "../src/lib/hostIcons.ts";
import {
  classifyLongPressTarget,
  shouldAllowContextMenu,
  shouldAllowSelection,
  shouldBlockMutation,
} from "../src/lib/mobileLongPress.ts";
import {
  extractWordBounds,
  flattenMultilinePaste,
  sanitizeTerminalPaste,
} from "../src/lib/terminalClipboard.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const srcDir = path.join(clientDir, "src");

// 1. Batch execution state machine unit tests
assert.deepEqual(
  classifyHostExecResult({ hostId: "h1", hostName: "a", exitCode: 0, stdout: "ok", stderr: "" }),
  { status: "success", reason: null }
);
assert.equal(
  classifyHostExecResult({ hostId: "h2", hostName: "b", exitCode: 1, stdout: "", stderr: "boom\nline2" }).status,
  "failed"
);
assert.equal(
  classifyHostExecResult({ hostId: "h3", hostName: "c", exitCode: null, stdout: "", stderr: "", error: "Command timed out after 60s" }).status,
  "timeout"
);

const initialJob = createInitialBatchJob({
  id: "job-1",
  snippetId: "s1",
  snippetName: "Check Uptime",
  renderedCommand: "uptime",
  variables: {},
  hosts: [
    { id: "h1", name: "web-1", hostname: "10.0.0.1" },
    { id: "h2", name: "web-2", hostname: "10.0.0.2" },
    { id: "h3", name: "web-3", hostname: "10.0.0.3" },
  ],
  nowIso: "2026-12-27T00:00:00Z",
});
assert.equal(initialJob.status, "running");
assert.equal(initialJob.hosts.length, 3);
assert.equal(initialJob.hosts.every((h) => h.status === "running"), true);

const partialJob = applyBatchResultsToJob(
  initialJob,
  [
    { hostId: "h1", hostName: "web-1", exitCode: 0, stdout: "up 10 days\n", stderr: "" },
    { hostId: "h2", hostName: "web-2", exitCode: 2, stdout: "", stderr: "permission denied" },
    { hostId: "h3", hostName: "web-3", exitCode: null, stdout: "", stderr: "", error: "Command timed out after 60s" },
  ],
  ["h1", "h2", "h3"],
  "2026-12-27T00:01:00Z"
);
assert.equal(partialJob.status, "partial");
assert.deepEqual(getRetryableHostIds(partialJob, "failed"), ["h2", "h3"]);
assert.deepEqual(getRetryableHostIds(partialJob, "all"), ["h1", "h2", "h3"]);

// Retry only failed hosts preserves succeeded output on h1
const retryingFailed = markBatchHostsRunning(partialJob, ["h2", "h3"], "2026-12-27T00:02:00Z");
assert.equal(retryingFailed.status, "running");
assert.equal(retryingFailed.hosts[0].status, "success");
assert.equal(retryingFailed.hosts[0].stdout, "up 10 days\n");
assert.equal(retryingFailed.hosts[1].status, "running");
assert.equal(retryingFailed.hosts[2].status, "running");

const afterRetry = applyBatchResultsToJob(
  retryingFailed,
  [
    { hostId: "h2", hostName: "web-2", exitCode: 0, stdout: "up 2 days\n", stderr: "" },
    { hostId: "h3", hostName: "web-3", exitCode: 0, stdout: "up 5 days\n", stderr: "" },
  ],
  ["h2", "h3"],
  "2026-12-27T00:02:10Z"
);
assert.equal(afterRetry.status, "success");
assert.equal(formatHostOutputForCopy(afterRetry.hosts[0]).includes("up 10 days"), true);
assert.equal(formatAllBatchOutputForCopy(afterRetry).includes("Check Uptime"), true);

const erroredJob = applyBatchErrorToJob(initialJob, "context deadline exceeded", ["h1", "h2", "h3"]);
assert.equal(erroredJob.status, "timeout");
const cancelledJob = cancelBatchJob(initialJob);
assert.equal(cancelledJob.status, "cancelled");
assert.equal(cancelledJob.hosts.every((h) => h.status === "cancelled"), true);

// 2. Mobile long-press classifier unit tests
function makeEl(props = {}) {
  const attrs = props.attrs ?? {};
  const classes = new Set(props.classes ?? []);
  const el = {
    nodeType: 1,
    tagName: props.tagName ?? "DIV",
    type: props.type ?? "",
    disabled: Boolean(props.disabled),
    readOnly: Boolean(props.readOnly),
    isContentEditable: Boolean(props.isContentEditable),
    parentElement: props.parentElement ?? null,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (selector === ".portus-vkb-key" && cur._classes?.has("portus-vkb-key")) return cur;
        if (selector === ".portus-xterm-host" && cur._classes?.has("portus-xterm-host")) return cur;
        if (selector === ".portus-selectable" && cur._classes?.has("portus-selectable")) return cur;
        if (selector === "[contenteditable]" && cur.getAttribute("contenteditable") !== null) return cur;
        if (selector === '[aria-disabled="true"]' && cur.getAttribute("aria-disabled") === "true") return cur;
        if (selector === '[aria-readonly="true"]' && cur.getAttribute("aria-readonly") === "true") return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    _classes: classes,
  };
  return el;
}

const textInput = makeEl({ tagName: "INPUT", type: "text" });
const readonlyInput = makeEl({ tagName: "INPUT", type: "text", readOnly: true });
const disabledInput = makeEl({ tagName: "INPUT", type: "text", disabled: true });
const textarea = makeEl({ tagName: "TEXTAREA" });
const readonlyTextarea = makeEl({ tagName: "TEXTAREA", readOnly: true });
const ceEditable = makeEl({ attrs: { contenteditable: "true" } });
const ceReadonly = makeEl({ attrs: { contenteditable: "true", "aria-readonly": "true" } });
const ceDisabled = makeEl({ attrs: { contenteditable: "true", "aria-disabled": "true" } });
const termHost = makeEl({ classes: ["portus-xterm-host"] });
const termChild = makeEl({ parentElement: termHost });
const selectablePre = makeEl({ classes: ["portus-selectable"] });
const vkbKey = makeEl({ classes: ["portus-vkb-key"] });
const plainDiv = makeEl({ tagName: "DIV" });

assert.equal(classifyLongPressTarget(textInput), "editable");
assert.equal(classifyLongPressTarget(textarea), "editable");
assert.equal(classifyLongPressTarget(readonlyInput), "readonly");
assert.equal(classifyLongPressTarget(readonlyTextarea), "readonly");
assert.equal(classifyLongPressTarget(disabledInput), "disabled");
assert.equal(classifyLongPressTarget(ceEditable), "editable");
assert.equal(classifyLongPressTarget(ceReadonly), "readonly");
assert.equal(classifyLongPressTarget(ceDisabled), "disabled");
assert.equal(classifyLongPressTarget(termChild), "terminal");
assert.equal(classifyLongPressTarget(selectablePre), "selectable");
assert.equal(classifyLongPressTarget(vkbKey), "blocked");
assert.equal(classifyLongPressTarget(plainDiv), "blocked");

assert.equal(shouldAllowContextMenu("editable"), true);
assert.equal(shouldAllowContextMenu("readonly"), true);
assert.equal(shouldAllowContextMenu("terminal"), true);
assert.equal(shouldAllowContextMenu("selectable"), true);
assert.equal(shouldAllowContextMenu("disabled"), false);
assert.equal(shouldAllowContextMenu("blocked"), false);

assert.equal(shouldAllowSelection("readonly"), true);
assert.equal(shouldBlockMutation("readonly"), true);
assert.equal(shouldBlockMutation("disabled"), true);
assert.equal(shouldBlockMutation("editable"), false);

// 3. Terminal clipboard sanitization & word bounds unit tests
const singleWithCrLf = sanitizeTerminalPaste("ls -la\r\n\r\n");
assert.deepEqual(singleWithCrLf, {
  text: "ls -la",
  strippedTrailingNewlines: true,
  hasInternalNewlines: false,
  lineCount: 1,
});
const multiWithTrailing = sanitizeTerminalPaste("echo one\r\necho two\n");
assert.deepEqual(multiWithTrailing, {
  text: "echo one\necho two",
  strippedTrailingNewlines: true,
  hasInternalNewlines: true,
  lineCount: 2,
});
assert.equal(flattenMultilinePaste(multiWithTrailing.text), "echo one echo two");
assert.deepEqual(extractWordBounds("ssh user@host.example -p 22", 6), { start: 4, length: 17 });
assert.equal(extractWordBounds("   ", 0), null);

// 4. Host icon search/filter unit tests
assert.equal(filterHostIconPresets("").length, HOST_ICON_PRESETS.length);
assert.equal(filterHostIconPresets("rpi").some((p) => p.id === "raspberrypi"), true);
assert.equal(filterHostIconPresets("postgres").some((p) => p.id === "database"), true);
assert.equal(filterHostIconPresets("k8s").some((p) => p.id === "kubernetes"), true);
assert.equal(filterHostIconPresets("definitely-no-such-icon").length, 0);

// 5. Static source wiring assertions
const snippetsSrc = fs.readFileSync(path.join(srcDir, "components/SnippetsView.tsx"), "utf8");
assert.equal(snippetsSrc.includes("setBatchHostIds([])"), true);
assert.equal(snippetsSrc.includes("hosts.slice(0, 2)"), false, "SnippetsView must NOT preselect hosts");
assert.equal(snippetsSrc.includes("snippets.selectHostHint"), true);
assert.equal(snippetsSrc.includes("startSnippetBatchExec"), true);
assert.equal(snippetsSrc.includes("batchReopenBtn"), true);

const appSrc = fs.readFileSync(path.join(srcDir, "App.tsx"), "utf8");
assert.equal(appSrc.includes("BatchExecResultModal"), true);
assert.equal(appSrc.includes("classifyLongPressTarget"), true);
assert.equal(appSrc.includes("beforeinput"), true);

const hostModalSrc = fs.readFileSync(path.join(srcDir, "components/HostModal.tsx"), "utf8");
assert.equal(hostModalSrc.includes("HostIconSelect"), true);
assert.equal(hostModalSrc.includes("setIcon(normalizeHostIcon(editingHost?.icon))"), true);

const logoSrc = fs.readFileSync(path.join(srcDir, "components/PortusLogo.tsx"), "utf8");
assert.equal(logoSrc.includes("portus-logo.png"), true);

const cssSrc = fs.readFileSync(path.join(srcDir, "index.css"), "utf8");
assert.equal(cssSrc.includes("-webkit-touch-callout: default;"), true);
assert.equal(cssSrc.includes(".portus-xterm-host"), true);
assert.equal(cssSrc.includes(".portus-selectable"), true);
assert.equal(cssSrc.includes("#root input,\n  #root textarea {\n    -webkit-touch-callout: none;"), false);

const xtermSrc = fs.readFileSync(path.join(srcDir, "components/XtermPane.tsx"), "utf8");
assert.equal(xtermSrc.includes("sanitizeTerminalPaste"), true);
assert.equal(xtermSrc.includes("handleTerminalContextMenu"), true);
assert.equal(xtermSrc.includes("handleRequestPaste"), true);
assert.equal(xtermSrc.includes("multilinePaste"), true);

// 6. Version >= 0.3.3 consistency across manifests and webBackend
const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, "package.json"), "utf8"));
const tauriConf = JSON.parse(fs.readFileSync(path.join(clientDir, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = fs.readFileSync(path.join(clientDir, "src-tauri/Cargo.toml"), "utf8");
const webBackend = fs.readFileSync(path.join(srcDir, "lib/webBackend.ts"), "utf8");
const cargoMatch = cargoToml.match(/^version = "([^"]+)"/m);
const webMatch = webBackend.match(/const APP_VERSION = "([^"]+)";/);
assert.ok(cargoMatch, "Cargo.toml version missing");
assert.ok(webMatch, "webBackend.ts APP_VERSION missing");
const [maj, min, pat] = pkg.version.split(".").map(Number);
assert.equal(maj > 0 || min > 3 || (min === 3 && pat >= 3), true, `Expected version >= 0.3.3, got ${pkg.version}`);
assert.equal(tauriConf.version, pkg.version);
assert.equal(cargoMatch[1], pkg.version);
assert.equal(webMatch[1], pkg.version);

console.log("v0.3.3 batch exec modal, empty default selection, editable/terminal long-press & safe paste, icon dropdown, transparent brand icons, and version checks passed.");
