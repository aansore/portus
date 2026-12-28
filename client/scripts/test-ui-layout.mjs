import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  HOST_GROUPS_DESKTOP_KEY,
  HOST_GROUPS_MOBILE_KEY,
  collectDescendantGroupIds,
  getActiveGroupSummary,
  readHostGroupsCollapsed,
  writeHostGroupsCollapsed,
} from "../src/lib/hostGroupsUi.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(clientDir, "..");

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

// 1. Test hostGroupsUi persistence defaults & round-trips
assert.equal(readHostGroupsCollapsed(null, true), false);
assert.equal(readHostGroupsCollapsed(null, false), true);

const mem = createMemoryStorage();
assert.equal(readHostGroupsCollapsed(mem, true), false);
assert.equal(readHostGroupsCollapsed(mem, false), true);

writeHostGroupsCollapsed(mem, true, true);
assert.equal(mem.getItem(HOST_GROUPS_DESKTOP_KEY), "1");
assert.equal(readHostGroupsCollapsed(mem, true), true);
assert.equal(readHostGroupsCollapsed(mem, false), true);

writeHostGroupsCollapsed(mem, false, false);
assert.equal(mem.getItem(HOST_GROUPS_MOBILE_KEY), "0");
assert.equal(readHostGroupsCollapsed(mem, false), false);
assert.equal(readHostGroupsCollapsed(mem, true), true);

// Broken storage must fall back gracefully
const throwingStorage = {
  getItem() {
    throw new Error("denied");
  },
  setItem() {
    throw new Error("denied");
  },
};
assert.equal(readHostGroupsCollapsed(throwingStorage, true), false);
assert.equal(readHostGroupsCollapsed(throwingStorage, false), true);
writeHostGroupsCollapsed(throwingStorage, true, true);

// 2. Test collectDescendantGroupIds & getActiveGroupSummary
const groups = [
  { id: "g-root", name: "Production", parentId: null, color: "#10b981" },
  { id: "g-child", name: "EU", parentId: "g-root", color: "#22d3ee" },
  { id: "g-leaf", name: "K8s", parentId: "g-child" },
  { id: "g-other", name: "Staging", parentId: null, color: "#f59e0b" },
];
const hosts = [
  { groupId: "g-root" },
  { groupId: "g-child" },
  { groupId: "g-leaf" },
  { groupId: "g-other" },
  { groupId: null },
  {},
];

const desc = collectDescendantGroupIds(groups, "g-root");
assert.deepEqual(
  Array.from(desc).sort(),
  ["g-child", "g-leaf", "g-root"]
);

assert.deepEqual(getActiveGroupSummary("ALL", groups, hosts), {
  kind: "all",
  color: "#38bdf8",
  count: 6,
});
assert.deepEqual(getActiveGroupSummary("UNGROUPED", groups, hosts), {
  kind: "ungrouped",
  color: "#94a3b8",
  count: 2,
});
assert.deepEqual(getActiveGroupSummary("g-root", groups, hosts), {
  kind: "group",
  name: "Production",
  color: "#10b981",
  count: 3,
});
assert.deepEqual(getActiveGroupSummary("g-leaf", groups, hosts), {
  kind: "group",
  name: "K8s",
  color: "#38bdf8",
  count: 1,
});
assert.deepEqual(getActiveGroupSummary("missing-id", groups, hosts), {
  kind: "all",
  color: "#38bdf8",
  count: 6,
});

// 3. Verify web/desktop/android brand assets via verify-icons.py + manifest/HTML/Dockerfile checks
execFileSync("python3", [path.join(__dirname, "verify-icons.py")], { stdio: "inherit" });

const pyCheck = `
import json, sys
from pathlib import Path

client = Path(sys.argv[1])
repo = Path(sys.argv[2])

assert (client / "assets/brand-icon-source.png").is_file(), "Missing client/assets/brand-icon-source.png"

for svg_name in ["favicon.svg", "favicon-light.svg", "favicon-dark.svg"]:
    svg = (client / "public" / svg_name).read_text(encoding="utf-8")
    assert 'viewBox="0 0 512 512"' in svg and 'data:image/png;base64,' in svg, f"Bad SVG wrapper in {svg_name}"

manifest = json.loads((client / "public/manifest.webmanifest").read_text(encoding="utf-8"))
assert manifest["name"] == "Portus"
icon_srcs = {item["src"] for item in manifest["icons"]}
assert {"/icon-192.png", "/icon-512.png"}.issubset(icon_srcs)

index_html = (client / "index.html").read_text(encoding="utf-8")
for token in ["/favicon.svg", "/favicon-32x32.png", "/favicon-16x16.png", "/favicon.ico", "/apple-touch-icon.png", "/manifest.webmanifest", 'name="theme-color"']:
    assert token in index_html, f"Missing {token} in index.html"

dockerfile = (repo / "server/Dockerfile").read_text(encoding="utf-8")
assert "COPY client/public ./public" in dockerfile, "server/Dockerfile must copy client/public"

print("SVG wrappers, manifest, index.html, and Dockerfile checks passed.")
`;

execFileSync("python3", ["-c", pyCheck, clientDir, repoDir], { stdio: "inherit" });

console.log("hostGroupsUi persistence and summary checks passed.");
