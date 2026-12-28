#!/usr/bin/env python3
"""Generate unified Portus brand icons for Web, Desktop, Mobile, and React UI.

Derives every icon asset from the committed master PNG at:
  client/assets/brand-icon-source.png

Key design rules:
- Launcher icons (`app-icon*.png`, `apple-touch-icon.png`, Android legacy
  `ic_launcher.png` / `ic_launcher_round.png`) are FULL-BLEED OPAQUE #FFFFFF
  squares with NO pre-baked rounded corners or dark corner pixels, so OS
  launchers can apply their own masks cleanly without double-masking artifacts.
- Android adaptive `ic_launcher_foreground.png` across all 5 densities uses a
  transparent background and fill_ratio=0.54 so 100% of visible pixels lie
  strictly inside Android's 66dp circular safe zone (of the 108dp canvas).
- Desktop/Web/UI transparent assets keep pure (0,0,0,0) corners with clean
  centered margins.
"""

from __future__ import annotations

import base64
import io
import struct
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE_PNG = ROOT / "assets" / "brand-icon-source.png"
PUBLIC_DIR = ROOT / "public"
TAURI_ICONS_DIR = ROOT / "src-tauri" / "icons"
ANDROID_ICONS_DIR = TAURI_ICONS_DIR / "android"
UI_ASSETS_DIR = ROOT / "src" / "assets"

ANDROID_DENSITIES = [
    # (folder, legacy_launcher_size, adaptive_foreground_size)
    ("mipmap-mdpi", 48, 108),
    ("mipmap-hdpi", 72, 162),
    ("mipmap-xhdpi", 96, 216),
    ("mipmap-xxhdpi", 144, 324),
    ("mipmap-xxxhdpi", 192, 432),
]


def load_trimmed_subject(src_path: Path) -> Image.Image:
    if not src_path.is_file():
        raise FileNotFoundError(f"Brand icon source PNG not found: {src_path}")

    img = Image.open(src_path).convert("RGBA")
    pixels = img.load()
    w, h = img.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if a < 8:
                pixels[x, y] = (0, 0, 0, 0)

    alpha = img.getchannel("A")
    bbox = alpha.getbbox()
    if not bbox:
        raise ValueError("Brand icon source PNG is completely transparent")
    return img.crop(bbox)


def center_on_square_rgba(subject: Image.Image, canvas_size: int, fill_ratio: float) -> Image.Image:
    sw, sh = subject.size
    max_dim = max(1, int(round(canvas_size * fill_ratio)))
    scale = max_dim / max(sw, sh)
    tw = max(1, int(round(sw * scale)))
    th = max(1, int(round(sh * scale)))
    resized = subject.resize((tw, th), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    ox = (canvas_size - tw) // 2
    oy = (canvas_size - th) // 2
    canvas.paste(resized, (ox, oy), resized)
    return canvas


def center_on_square_opaque_rgba(
    subject: Image.Image,
    canvas_size: int,
    fill_ratio: float,
    bg_rgb: tuple[int, int, int] = (255, 255, 255),
) -> Image.Image:
    rgba = center_on_square_rgba(subject, canvas_size, fill_ratio)
    bg = Image.new("RGBA", (canvas_size, canvas_size), (*bg_rgb, 255))
    return Image.alpha_composite(bg, rgba)


def center_on_square_rgb(
    subject: Image.Image,
    canvas_size: int,
    fill_ratio: float,
    bg_rgb: tuple[int, int, int] = (255, 255, 255),
) -> Image.Image:
    return center_on_square_opaque_rgba(subject, canvas_size, fill_ratio, bg_rgb).convert("RGB")


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def write_ico(master: Image.Image, out_path: Path, sizes: list[int]) -> None:
    frames = [png_bytes(master.resize((sz, sz), Image.Resampling.LANCZOS)) for sz in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = []
    for sz, data in zip(sizes, frames):
        w = sz if sz < 256 else 0
        h = sz if sz < 256 else 0
        entries.append(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    out_path.write_bytes(header + b"".join(entries) + b"".join(frames))


def write_icns(master: Image.Image, out_path: Path) -> None:
    chunks_spec = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
    ]
    body = bytearray()
    for ostype, sz in chunks_spec:
        data = png_bytes(master.resize((sz, sz), Image.Resampling.LANCZOS))
        body.extend(ostype)
        body.extend(struct.pack(">I", len(data) + 8))
        body.extend(data)
    header = b"icns" + struct.pack(">I", len(body) + 8)
    out_path.write_bytes(header + bytes(body))


def write_embedded_svg(master: Image.Image, out_path: Path, embed_size: int = 256) -> None:
    raw = png_bytes(master.resize((embed_size, embed_size), Image.Resampling.LANCZOS))
    b64 = base64.b64encode(raw).decode("ascii")
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">\n'
        f'  <image width="512" height="512" href="data:image/png;base64,{b64}"/>\n'
        "</svg>\n"
    )
    out_path.write_text(svg, encoding="utf-8")


def main() -> None:
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    TAURI_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    ANDROID_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    UI_ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    subject = load_trimmed_subject(SOURCE_PNG)
    print(f"Loaded trimmed subject from {SOURCE_PNG} ({subject.size[0]}x{subject.size[1]})")

    # Transparent masters for Web favicons, Windows/Linux desktop icons, and in-app UI
    standard_master = center_on_square_rgba(subject, 1024, fill_ratio=0.82)
    icns_master = center_on_square_rgba(subject, 1024, fill_ratio=0.78)

    # Full-bleed opaque #FFFFFF square launcher master (14%+ margin top/bottom, ~20.5% left/right)
    # Prevents double-masking dark corners on iOS, Android, and desktop launchers.
    launcher_master = center_on_square_opaque_rgba(subject, 1024, fill_ratio=0.72, bg_rgb=(255, 255, 255))

    # Tauri launcher source icons (full-bleed opaque #FFFFFF square RGBA)
    for filename, sz in [
        ("app-icon.png", 1024),
        ("app-icon-dark.png", 1024),
        ("app-icon-light.png", 1024),
    ]:
        out = TAURI_ICONS_DIR / filename
        launcher_master.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA opaque #FFFFFF full-bleed)")

    # Tauri desktop transparent icons
    for filename, sz in [
        ("icon.png", 512),
        ("128x128@2x.png", 256),
        ("128x128.png", 128),
        ("32x32.png", 32),
    ]:
        out = TAURI_ICONS_DIR / filename
        standard_master.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA transparent)")

    # 32px layer first per Tauri v2 docs
    ico_sizes = [32, 16, 24, 48, 64, 256]
    tauri_ico = TAURI_ICONS_DIR / "icon.ico"
    write_ico(standard_master, tauri_ico, ico_sizes)
    print(f"Wrote {tauri_ico} (frames: {ico_sizes})")

    tauri_icns = TAURI_ICONS_DIR / "icon.icns"
    write_icns(icns_master, tauri_icns)
    print(f"Wrote {tauri_icns} (16..1024 ICNS transparent)")

    # Pre-generated Android icon set across all 5 densities
    # - ic_launcher_foreground.png: transparent RGBA, fill_ratio=0.54 (100% inside 66dp circle of 108dp canvas)
    # - ic_launcher.png / ic_launcher_round.png: full-bleed opaque #FFFFFF square RGBA, fill_ratio=0.68
    for density_dir, legacy_sz, fg_sz in ANDROID_DENSITIES:
        out_dir = ANDROID_ICONS_DIR / density_dir
        out_dir.mkdir(parents=True, exist_ok=True)

        fg_img = center_on_square_rgba(subject, fg_sz, fill_ratio=0.54)
        fg_out = out_dir / "ic_launcher_foreground.png"
        fg_img.save(fg_out, format="PNG", optimize=True)

        legacy_img = center_on_square_opaque_rgba(
            subject, legacy_sz, fill_ratio=0.68, bg_rgb=(255, 255, 255)
        )
        for legacy_name in ("ic_launcher.png", "ic_launcher_round.png"):
            legacy_out = out_dir / legacy_name
            legacy_img.save(legacy_out, format="PNG", optimize=True)

        print(
            f"Wrote {out_dir} (fg={fg_sz}x{fg_sz} transparent safe-zone, "
            f"legacy/round={legacy_sz}x{legacy_sz} opaque #FFFFFF)"
        )

    # Web / PWA transparent icons
    write_ico(standard_master, PUBLIC_DIR / "favicon.ico", ico_sizes)
    print(f"Wrote {PUBLIC_DIR / 'favicon.ico'}")

    for filename, sz in [
        ("favicon-16x16.png", 16),
        ("favicon-32x32.png", 32),
        ("icon-192.png", 192),
        ("icon-512.png", 512),
        ("icon-192-dark.png", 192),
        ("icon-512-dark.png", 512),
        ("icon-192-light.png", 192),
        ("icon-512-light.png", 512),
    ]:
        out = PUBLIC_DIR / filename
        standard_master.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA transparent)")

    # SVG favicon wrappers embedding crisp transparent PNG
    for svg_name in ("favicon.svg", "favicon-dark.svg", "favicon-light.svg"):
        svg_out = PUBLIC_DIR / svg_name
        write_embedded_svg(standard_master, svg_out, embed_size=256)
        print(f"Wrote {svg_out} (transparent SVG wrapper)")

    # iOS Safari Add-to-Home-Screen icon MUST be opaque RGB full-bleed square
    apple_out = PUBLIC_DIR / "apple-touch-icon.png"
    center_on_square_rgb(subject, 180, fill_ratio=0.72, bg_rgb=(255, 255, 255)).save(
        apple_out, format="PNG", optimize=True
    )
    print(f"Wrote {apple_out} (180x180 RGB opaque #FFFFFF full-bleed)")

    # In-app React UI logo asset
    ui_logo_out = UI_ASSETS_DIR / "portus-logo.png"
    standard_master.resize((512, 512), Image.Resampling.LANCZOS).save(
        ui_logo_out, format="PNG", optimize=True
    )
    print(f"Wrote {ui_logo_out} (512x512 RGBA transparent)")


if __name__ == "__main__":
    main()
