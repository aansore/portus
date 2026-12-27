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

assert (client / "assets/brand-icon-source.png").is_file(), "Missing client/assets/brand-icon-source.png"

expected_pngs = [
    (client / "src-tauri/icons/app-icon.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/app-icon-dark.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/app-icon-light.png", (1024, 1024), "RGBA"),
    (client / "src-tauri/icons/icon.png", (512, 512), "RGBA"),
    (client / "src-tauri/icons/128x128@2x.png", (256, 256), "RGBA"),
    (client / "src-tauri/icons/128x128.png", (128, 128), "RGBA"),
    (client / "src-tauri/icons/32x32.png", (32, 32), "RGBA"),
    (client / "public/favicon-16x16.png", (16, 16), "RGBA"),
    (client / "public/favicon-32x32.png", (32, 32), "RGBA"),
    (client / "public/icon-192.png", (192, 192), "RGBA"),
    (client / "public/icon-512.png", (512, 512), "RGBA"),
    (client / "public/icon-192-dark.png", (192, 192), "RGBA"),
    (client / "public/icon-512-dark.png", (512, 512), "RGBA"),
    (client / "public/icon-192-light.png", (192, 192), "RGBA"),
    (client / "public/icon-512-light.png", (512, 512), "RGBA"),
    (client / "src/assets/portus-logo.png", (512, 512), "RGBA"),
    (client / "public/apple-touch-icon.png", (180, 180), "RGB"),
]
for p, size, mode in expected_pngs:
    assert p.is_file(), f"Missing {p}"
    with Image.open(p) as im:
        assert im.size == size, f"{p}: expected {size}, got {im.size}"
        assert im.mode == mode, f"{p}: expected mode {mode}, got {im.mode}"
        if mode == "RGBA":
            corner = im.getpixel((0, 0))
            center = im.getpixel((im.width // 2, im.height // 2))
            assert corner[3] == 0, f"{p}: expected transparent corner, got {corner}"
            assert center[3] > 200, f"{p}: expected opaque center, got {center}"

# Opaque RGB apple-touch-icon must use white background so dark shield border stays crisp
with Image.open(client / "public/apple-touch-icon.png") as im:
    assert im.getpixel((0, 0)) == (255, 255, 255), f"Expected white apple-touch-icon corner, got {im.getpixel((0, 0))}"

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

print("Unified transparent brand icons, SVG wrappers, manifest, index.html, and Dockerfile checks passed.")
`;

execFileSync("python3", ["-c", pyCheck, clientDir, repoDir], { stdio: "inherit" });

console.log("hostGroupsUi persistence and summary checks passed.");
