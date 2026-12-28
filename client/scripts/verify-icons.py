#!/usr/bin/env python3
"""Verify Portus brand icon assets across Web, Desktop, and Android.

Checks:
- Required files, dimensions, color modes, and valid ICO / ICNS headers.
- Full-bleed opaque white launcher icons have zero dark pixels or transparency
  in all 4 corners and along the outer 4px ring (prevents double-masking artifacts).
- Transparent icons have pure (0, 0, 0, 0) corners and opaque centered subject.
- Subject bounding box center is within <= 2px of canvas center on both axes.
- `app-icon.png` has >= 12% margin on every side.
- Android `ic_launcher_foreground.png` across all 5 densities fits 100% of
  visible pixels (alpha >= 16) inside Android's 66dp circular safe zone
  (radius <= 33/108 of canvas size).

Optional flag:
  --android-res <path>  Also verify generated Android res/mipmap-* & XML files.
"""

from __future__ import annotations

import argparse
import math
import struct
import xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TAURI_ICONS = ROOT / "src-tauri" / "icons"
ANDROID_ICONS = TAURI_ICONS / "android"
PUBLIC_DIR = ROOT / "public"
UI_LOGO = ROOT / "src" / "assets" / "portus-logo.png"

ANDROID_DENSITIES = [
    ("mipmap-mdpi", 48, 108),
    ("mipmap-hdpi", 72, 162),
    ("mipmap-xhdpi", 96, 216),
    ("mipmap-xxhdpi", 144, 324),
    ("mipmap-xxxhdpi", 192, 432),
]


def subject_bbox_transparent(img: Image.Image, alpha_thresh: int = 16) -> tuple[int, int, int, int]:
    w, h = img.size
    pixels = img.load()
    min_x, min_y = w, h
    max_x, max_y = -1, -1
    for y in range(h):
        for x in range(w):
            if pixels[x, y][3] >= alpha_thresh:
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y
    if max_x < 0:
        raise AssertionError("Icon is completely transparent")
    return (min_x, min_y, max_x + 1, max_y + 1)


def subject_bbox_nonwhite(img: Image.Image, white_thresh: int = 248) -> tuple[int, int, int, int]:
    rgb = img.convert("RGB")
    w, h = rgb.size
    pixels = rgb.load()
    min_x, min_y = w, h
    max_x, max_y = -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b = pixels[x, y]
            if r < white_thresh or g < white_thresh or b < white_thresh:
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y
    if max_x < 0:
        raise AssertionError("Icon is completely white")
    return (min_x, min_y, max_x + 1, max_y + 1)


def assert_centered(path: Path, bbox: tuple[int, int, int, int], w: int, h: int, tol: float = 2.0) -> None:
    cx = (bbox[0] + bbox[2]) / 2.0
    cy = (bbox[1] + bbox[3]) / 2.0
    dx = abs(cx - w / 2.0)
    dy = abs(cy - h / 2.0)
    assert dx <= tol and dy <= tol, (
        f"{path}: subject not centered (bbox={bbox}, center=({cx:.1f},{cy:.1f}), "
        f"canvas=({w/2:.1f},{h/2:.1f}), diff=({dx:.1f},{dy:.1f}))"
    )


def assert_full_bleed_white_ring(path: Path, img: Image.Image, ring_px: int = 4) -> None:
    w, h = img.size
    pixels = img.load()
    is_rgba = img.mode == "RGBA"
    ring = min(ring_px, max(1, w // 12))
    for y in range(h):
        for x in range(w):
            if x < ring or x >= w - ring or y < ring or y >= h - ring:
                p = pixels[x, y]
                r, g, b = p[0], p[1], p[2]
                assert r >= 250 and g >= 250 and b >= 250, (
                    f"{path}: outer ring pixel ({x},{y}) is not white: {p}"
                )
                if is_rgba:
                    assert p[3] == 255, (
                        f"{path}: outer ring pixel ({x},{y}) must be fully opaque (alpha=255), got {p}"
                    )


def check_android_mipmap_dir(base_dir: Path, check_xml: bool = False) -> None:
    safe_radius_ratio = 33.0 / 108.0
    for density, legacy_sz, fg_sz in ANDROID_DENSITIES:
        mdir = base_dir / density
        fg_path = mdir / "ic_launcher_foreground.png"
        assert fg_path.is_file(), f"Missing Android foreground icon: {fg_path}"
        with Image.open(fg_path) as im:
            assert im.size == (fg_sz, fg_sz), f"{fg_path}: expected {(fg_sz, fg_sz)}, got {im.size}"
            assert im.mode == "RGBA", f"{fg_path}: expected RGBA, got {im.mode}"
            for corner in [(0, 0), (fg_sz - 1, 0), (0, fg_sz - 1), (fg_sz - 1, fg_sz - 1)]:
                px = im.getpixel(corner)
                assert px[3] == 0, f"{fg_path}: corner {corner} must be transparent, got {px}"

            bbox = subject_bbox_transparent(im, alpha_thresh=16)
            assert_centered(fg_path, bbox, fg_sz, fg_sz, tol=2.0)

            cx = fg_sz / 2.0
            cy = fg_sz / 2.0
            max_r = 0.0
            pixels = im.load()
            for y in range(fg_sz):
                for x in range(fg_sz):
                    if pixels[x, y][3] >= 16:
                        r = math.hypot((x + 0.5) - cx, (y + 0.5) - cy) / fg_sz
                        if r > max_r:
                            max_r = r
            assert max_r <= safe_radius_ratio, (
                f"{fg_path}: visible pixel exceeds Android 66dp circular safe zone "
                f"(max_r={max_r:.4f} > {safe_radius_ratio:.4f})"
            )

        for legacy_name in ("ic_launcher.png", "ic_launcher_round.png"):
            lpath = mdir / legacy_name
            assert lpath.is_file(), f"Missing Android legacy icon: {lpath}"
            with Image.open(lpath) as im:
                assert im.size == (legacy_sz, legacy_sz), f"{lpath}: expected {(legacy_sz, legacy_sz)}, got {im.size}"
                assert im.mode == "RGBA", f"{lpath}: expected RGBA, got {im.mode}"
                assert_full_bleed_white_ring(lpath, im, ring_px=3)
                bbox = subject_bbox_nonwhite(im)
                assert_centered(lpath, bbox, legacy_sz, legacy_sz, tol=2.0)

    if check_xml:
        bg_xml = base_dir / "values" / "ic_launcher_background.xml"
        assert bg_xml.is_file(), f"Missing {bg_xml}"
        bg_text = bg_xml.read_text(encoding="utf-8")
        assert "#FFFFFF" in bg_text, f"{bg_xml} must declare #FFFFFF background"
        ET.parse(bg_xml)

        for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
            xml_path = base_dir / "mipmap-anydpi-v26" / name
            assert xml_path.is_file(), f"Missing {xml_path}"
            tree = ET.parse(xml_path)
            root = tree.getroot()
            assert root.tag == "adaptive-icon", f"{xml_path}: root must be <adaptive-icon>"
            xml_text = xml_path.read_text(encoding="utf-8")
            assert "@color/ic_launcher_background" in xml_text, f"{xml_path}: missing background ref"
            assert "@mipmap/ic_launcher_foreground" in xml_text, f"{xml_path}: missing foreground ref"


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify Portus generated icons")
    parser.add_argument(
        "--android-res",
        type=Path,
        default=None,
        help="Optional generated Android res/ directory to verify as well",
    )
    args = parser.parse_args()

    # 1. Full-bleed opaque #FFFFFF launcher icons
    for p, size, mode, check_margin in [
        (TAURI_ICONS / "app-icon.png", (1024, 1024), "RGBA", True),
        (TAURI_ICONS / "app-icon-dark.png", (1024, 1024), "RGBA", True),
        (TAURI_ICONS / "app-icon-light.png", (1024, 1024), "RGBA", True),
        (PUBLIC_DIR / "apple-touch-icon.png", (180, 180), "RGB", True),
    ]:
        assert p.is_file(), f"Missing {p}"
        with Image.open(p) as im:
            assert im.size == size, f"{p}: expected {size}, got {im.size}"
            assert im.mode == mode, f"{p}: expected mode {mode}, got {im.mode}"
            assert_full_bleed_white_ring(p, im, ring_px=4)
            bbox = subject_bbox_nonwhite(im)
            assert_centered(p, bbox, size[0], size[1], tol=2.0)
            if check_margin:
                min_margin = min(bbox[0], bbox[1], size[0] - bbox[2], size[1] - bbox[3]) / size[0]
                assert min_margin >= 0.12, (
                    f"{p}: margin too tight ({min_margin:.3f} < 0.12, bbox={bbox})"
                )

    # 2. Transparent desktop/web/UI icons
    for p, size in [
        (TAURI_ICONS / "icon.png", (512, 512)),
        (TAURI_ICONS / "128x128@2x.png", (256, 256)),
        (TAURI_ICONS / "128x128.png", (128, 128)),
        (TAURI_ICONS / "32x32.png", (32, 32)),
        (PUBLIC_DIR / "favicon-16x16.png", (16, 16)),
        (PUBLIC_DIR / "favicon-32x32.png", (32, 32)),
        (PUBLIC_DIR / "icon-192.png", (192, 192)),
        (PUBLIC_DIR / "icon-512.png", (512, 512)),
        (PUBLIC_DIR / "icon-192-dark.png", (192, 192)),
        (PUBLIC_DIR / "icon-512-dark.png", (512, 512)),
        (PUBLIC_DIR / "icon-192-light.png", (192, 192)),
        (PUBLIC_DIR / "icon-512-light.png", (512, 512)),
        (UI_LOGO, (512, 512)),
    ]:
        assert p.is_file(), f"Missing {p}"
        with Image.open(p) as im:
            assert im.size == size, f"{p}: expected {size}, got {im.size}"
            assert im.mode == "RGBA", f"{p}: expected RGBA, got {im.mode}"
            w, h = size
            for corner in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
                px = im.getpixel(corner)
                assert px == (0, 0, 0, 0), f"{p}: corner {corner} must be (0,0,0,0), got {px}"
            center = im.getpixel((w // 2, h // 2))
            assert center[3] > 200, f"{p}: center must be opaque, got {center}"
            if w >= 64:
                bbox = subject_bbox_transparent(im)
                assert_centered(p, bbox, w, h, tol=2.0)

    # 3. ICO & ICNS headers
    for ico in [TAURI_ICONS / "icon.ico", PUBLIC_DIR / "favicon.ico"]:
        assert ico.is_file(), f"Missing {ico}"
        raw = ico.read_bytes()
        assert len(raw) > 22
        reserved, img_type, count = struct.unpack("<HHH", raw[:6])
        assert (reserved, img_type) == (0, 1) and count >= 1, f"Bad ICO header in {ico}"

    icns = TAURI_ICONS / "icon.icns"
    assert icns.is_file(), f"Missing {icns}"
    raw_icns = icns.read_bytes()
    assert raw_icns[:4] == b"icns" and struct.unpack(">I", raw_icns[4:8])[0] == len(raw_icns)

    # 4. Pre-generated Android icon set
    check_android_mipmap_dir(ANDROID_ICONS, check_xml=False)

    # 5. Optional generated Android res/ verification (used in CI release.yml)
    if args.android_res is not None:
        check_android_mipmap_dir(args.android_res, check_xml=True)

    print("Icon verification passed: full-bleed white corners, centered subjects, >=12% launcher margins, Android 66dp safe zone, ICO/ICNS headers valid.")


if __name__ == "__main__":
    main()
