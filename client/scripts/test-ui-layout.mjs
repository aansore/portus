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

// 3. Verify web/desktop brand assets exist with valid headers & dimensions
const pyCheck = `
import json, struct, sys
from pathlib import Path
from PIL import Image

client = Path(sys.argv[1])
repo = Path(sys.argv[2])

expected_pngs = [
    (client / "src-tauri/icons/app-icon.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/app-icon-dark.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/app-icon-light.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/icon.png", (512, 512), "RGBA"),
    (client / "src-tauri/icons/128x128@2x.png", (256, 256), "RGBA"),
    (client / "src-tauri/icons/128x128.png", (128, 128), "RGBA"),
    (client / "src-tauri/icons/32x32.png", (32, 32), "RGBA"),
    (client / "public/favicon-32x32.png", (32, 32), "RGBA"),
    (client / "public/icon-192.png", (192, 192), "RGBA"),
    (client / "public/icon-512.png", (512, 512), "RGBA"),
    (client / "public/icon-192-dark.png", (192, 192), "RGBA"),
    (client / "public/icon-512-dark.png", (512, 512), "RGBA"),
    (client / "public/icon-192-light.png", (192, 192), "RGBA"),
    (client / "public/icon-512-light.png", (512, 512), "RGBA"),
    (client / "public/apple-touch-icon.png", (180, 180), "RGB"),
]
for p, size, mode in expected_pngs:
    assert p.is_file(), f"Missing {p}"
    with Image.open(p) as im:
        assert im.size == size, f"{p}: expected {size}, got {im.size}"
        assert im.mode == mode, f"{p}: expected mode {mode}, got {im.mode}"

# Default app-icon.png must have a dark background at top-center (v0.3.2)
with Image.open(client / "src-tauri/icons/app-icon.png") as im:
    r, g, b, a = im.getpixel((512, 120))
    assert a == 255 and r < 50 and g < 60 and b < 90, f"Expected dark app-icon background, got {(r, g, b, a)}"

# Explicit light variant must remain light
with Image.open(client / "src-tauri/icons/app-icon-light.png") as im:
    r, g, b, a = im.getpixel((512, 120))
    assert a == 255 and r > 200 and g > 200 and b > 200, f"Expected light app-icon-light background, got {(r, g, b, a)}"

for ico in [client / "src-tauri/icons/icon.ico", client / "public/favicon.ico"]:
    assert ico.is_file(), f"Missing {ico}"
    raw = ico.read_bytes()
    assert len(raw) > 22
    reserved, img_type, count = struct.unpack("<HHH", raw[:6])
    assert (reserved, img_type) == (0, 1) and count >= 1, f"Bad ICO header in {ico}"

icns = client / "src-tauri/icons/icon.icns"
assert icns.is_file(), f"Missing {icns}"
raw_icns = icns.read_bytes()
assert raw_icns[:4] == b"icns" and struct.unpack(">I", raw_icns[4:8])[0] == len(raw_icns)

for svg_name in ["favicon.svg", "favicon-light.svg", "favicon-dark.svg"]:
    svg = (client / "public" / svg_name).read_text(encoding="utf-8")
    assert 'viewBox="0 0 512 512"' in svg and 'y1="184"' in svg, f"Bad geometry in {svg_name}"

default_svg = (client / "public/favicon.svg").read_text(encoding="utf-8")
assert "#14223d" in default_svg and "#0b1220" in default_svg, "Default favicon.svg must use dark palette"

manifest = json.loads((client / "public/manifest.webmanifest").read_text(encoding="utf-8"))
assert manifest["name"] == "Portus"
assert manifest["theme_color"] == "#0b1220", f"Expected #0b1220, got {manifest['theme_color']}"
icon_srcs = {item["src"] for item in manifest["icons"]}
assert {"/icon-192.png", "/icon-512.png"}.issubset(icon_srcs)

index_html = (client / "index.html").read_text(encoding="utf-8")
for token in ["/favicon.svg", "/favicon-32x32.png", "/favicon.ico", "/apple-touch-icon.png", "/manifest.webmanifest", 'name="theme-color"']:
    assert token in index_html, f"Missing {token} in index.html"

dockerfile = (repo / "server/Dockerfile").read_text(encoding="utf-8")
assert "COPY client/public ./public" in dockerfile, "server/Dockerfile must copy client/public"

print("Unified brand icon (dark default + light variant), manifest, index.html, and Dockerfile checks passed.")
`;

execFileSync("python3", ["-c", pyCheck, clientDir, repoDir], { stdio: "inherit" });

console.log("hostGroupsUi persistence and summary checks passed.");
