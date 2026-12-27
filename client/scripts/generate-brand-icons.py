#!/usr/bin/env python3
"""Generate unified Portus brand icons for Web, Linux, Windows, macOS, and Mobile.

Draws the exact same viewBox="0 0 512 512" geometry as client/public/favicon.svg
and client/src/components/PortusLogo.tsx using 4x supersampling (2048x2048 -> Lanczos).
"""

from __future__ import annotations

import io
import math
import struct
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT / "public"
TAURI_ICONS_DIR = ROOT / "src-tauri" / "icons"

SCALE = 4
BASE = 512
SIZE = BASE * SCALE  # 2048


def s(v: float) -> float:
    return v * SCALE


def lerp_color(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(round(c1[0] + (c2[0] - c1[0]) * t)),
        int(round(c1[1] + (c2[1] - c1[1]) * t)),
        int(round(c1[2] + (c2[2] - c1[2]) * t)),
    )


def make_vertical_gradient(
    width: int,
    height: int,
    stops: list[tuple[float, tuple[int, int, int]]],
) -> Image.Image:
    col = Image.new("RGB", (1, height))
    px = col.load()
    for y in range(height):
        pos = y / max(1, height - 1)
        if pos <= stops[0][0]:
            color = stops[0][1]
        elif pos >= stops[-1][0]:
            color = stops[-1][1]
        else:
            color = stops[-1][1]
            for i in range(len(stops) - 1):
                p0, c0 = stops[i]
                p1, c1 = stops[i + 1]
                if p0 <= pos <= p1:
                    t = (pos - p0) / max(1e-9, p1 - p0)
                    color = lerp_color(c0, c1, t)
                    break
        px[0, y] = color
    return col.resize((width, height), Image.Resampling.NEAREST)


def draw_thick_line_mask(draw: ImageDraw.ImageDraw, x1: float, y1: float, x2: float, y2: float, width: float) -> None:
    r = width / 2.0
    draw.line([(x1, y1), (x2, y2)], fill=255, width=int(round(width)))
    for x, y in ((x1, y1), (x2, y2)):
        draw.ellipse([x - r, y - r, x + r, y + r], fill=255)


def draw_thick_arc_mask(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    radius: float,
    start_deg: float,
    end_deg: float,
    stroke: float,
    steps: int = 240,
) -> None:
    r = stroke / 2.0
    for i in range(steps + 1):
        ang = math.radians(start_deg + (end_deg - start_deg) * (i / steps))
        x = cx + radius * math.cos(ang)
        y = cy + radius * math.sin(ang)
        draw.ellipse([x - r, y - r, x + r, y + r], fill=255)


def draw_rounded_polygon_mask(
    draw: ImageDraw.ImageDraw,
    points: list[tuple[float, float]],
    stroke: float,
) -> None:
    draw.polygon(points, fill=255)
    for i in range(len(points)):
        p1 = points[i]
        p2 = points[(i + 1) % len(points)]
        draw_thick_line_mask(draw, p1[0], p1[1], p2[0], p2[1], stroke)


def build_anchor_mask() -> Image.Image:
    mask = Image.new("L", (SIZE, SIZE), 0)
    d = ImageDraw.Draw(mask)

    # Top shackle ring: cx=256, cy=152, r=25, stroke=20
    ring_outer = s(25 + 10)
    ring_inner = s(25 - 10)
    cx, cy_ring = s(256), s(152)
    d.ellipse([cx - ring_outer, cy_ring - ring_outer, cx + ring_outer, cy_ring + ring_outer], fill=255)
    d.ellipse([cx - ring_inner, cy_ring - ring_inner, cx + ring_inner, cy_ring + ring_inner], fill=0)

    # Vertical shaft: (256, 184) -> (256, 368), stroke=28
    draw_thick_line_mask(d, s(256), s(184), s(256), s(368), s(28))

    # Horizontal crossbar: (186, 224) -> (326, 224), stroke=24
    draw_thick_line_mask(d, s(186), s(224), s(326), s(224), s(24))

    # Lower fluke arc: center (256, 260), R=108, 24° -> 156°, stroke=28
    draw_thick_arc_mask(d, s(256), s(260), s(108), 24.0, 156.0, s(28))

    # Rounded-join fluke arrowheads matching favicon.svg polygon + stroke-width=8
    left_poly = [(s(142.7), s(271.0)), (s(135.0), s(320.4)), (s(184.4), s(298.4))]
    right_poly = [(s(369.3), s(271.0)), (s(377.0), s(320.4)), (s(327.6), s(298.4))]
    draw_rounded_polygon_mask(d, left_poly, s(8))
    draw_rounded_polygon_mask(d, right_poly, s(8))

    return mask


def render_master(rounded: bool, variant: str = "light") -> Image.Image:
    if variant == "dark":
        # Dark background gradient: #14223d -> #0b1220
        bg_rgb = make_vertical_gradient(
            SIZE,
            SIZE,
            [(0.0, (0x14, 0x22, 0x3D)), (1.0, (0x0B, 0x12, 0x20))],
        )
        fg_stops = [
            (118.0 / BASE, (0x7D, 0xD3, 0xFC)),
            (252.0 / BASE, (0x38, 0xBD, 0xF8)),
            (386.0 / BASE, (0x0E, 0xA5, 0xE9)),
        ]
        rim_color = None
    else:
        # Light background gradient: #ffffff -> #eaf1fb with subtle #d5e2f5 rim
        bg_rgb = make_vertical_gradient(
            SIZE,
            SIZE,
            [(0.0, (0xFF, 0xFF, 0xFF)), (1.0, (0xEA, 0xF1, 0xFB))],
        )
        fg_stops = [
            (118.0 / BASE, (0x02, 0x84, 0xC7)),
            (252.0 / BASE, (0x00, 0x7A, 0xFF)),
            (386.0 / BASE, (0x1D, 0x4E, 0xD8)),
        ]
        rim_color = (0xD5, 0xE2, 0xF5, 0xFF)

    if rounded:
        bg_alpha = Image.new("L", (SIZE, SIZE), 0)
        pad = int(round(s(6))) if rim_color else 0
        radius = int(round(s(108 if rim_color else 112)))
        ImageDraw.Draw(bg_alpha).rounded_rectangle(
            [pad, pad, SIZE - 1 - pad, SIZE - 1 - pad],
            radius=radius,
            fill=255,
        )
        canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        canvas.paste(bg_rgb, (0, 0), bg_alpha)
        if rim_color:
            rim_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
            ImageDraw.Draw(rim_layer).rounded_rectangle(
                [pad, pad, SIZE - 1 - pad, SIZE - 1 - pad],
                radius=radius,
                outline=rim_color,
                width=int(round(s(12))),
            )
            canvas = Image.alpha_composite(canvas, rim_layer)
    else:
        canvas = bg_rgb.convert("RGBA")

    fg_rgb = make_vertical_gradient(SIZE, SIZE, fg_stops)
    anchor_mask = build_anchor_mask()
    fg_rgba = fg_rgb.convert("RGBA")
    fg_rgba.putalpha(anchor_mask)
    canvas = Image.alpha_composite(canvas, fg_rgba)

    if not rounded:
        return canvas.convert("RGB")
    return canvas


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


def main() -> None:
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    TAURI_ICONS_DIR.mkdir(parents=True, exist_ok=True)

    rounded_dark = render_master(rounded=True, variant="dark")
    opaque_dark = render_master(rounded=False, variant="dark")
    rounded_light = render_master(rounded=True, variant="light")

    # Tauri desktop & mobile source icons (dark default per v0.3.2)
    for filename, sz in [
        ("app-icon.png", 1024),
        ("icon.png", 512),
        ("128x128@2x.png", 256),
        ("128x128.png", 128),
        ("32x32.png", 32),
    ]:
        out = TAURI_ICONS_DIR / filename
        rounded_dark.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA dark)")

    # Keep explicit dark and light master icons for adaptive themes
    dark_app_out = TAURI_ICONS_DIR / "app-icon-dark.png"
    rounded_dark.resize((1024, 1024), Image.Resampling.LANCZOS).save(dark_app_out, format="PNG", optimize=True)
    print(f"Wrote {dark_app_out} (1024x1024 RGBA dark)")

    light_app_out = TAURI_ICONS_DIR / "app-icon-light.png"
    rounded_light.resize((1024, 1024), Image.Resampling.LANCZOS).save(light_app_out, format="PNG", optimize=True)
    print(f"Wrote {light_app_out} (1024x1024 RGBA light)")

    # 32px layer first per Tauri v2 docs
    ico_sizes = [32, 16, 24, 48, 64, 256]
    tauri_ico = TAURI_ICONS_DIR / "icon.ico"
    write_ico(rounded_dark, tauri_ico, ico_sizes)
    print(f"Wrote {tauri_ico} (frames: {ico_sizes})")

    tauri_icns = TAURI_ICONS_DIR / "icon.icns"
    write_icns(rounded_dark, tauri_icns)
    print(f"Wrote {tauri_icns} (16..1024 ICNS dark)")

    # Web / PWA icons (dark default + explicit dark and light variants)
    write_ico(rounded_dark, PUBLIC_DIR / "favicon.ico", ico_sizes)
    print(f"Wrote {PUBLIC_DIR / 'favicon.ico'}")

    for filename, sz in [
        ("favicon-32x32.png", 32),
        ("icon-192.png", 192),
        ("icon-512.png", 512),
    ]:
        out = PUBLIC_DIR / filename
        rounded_dark.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA dark)")

    for filename, sz in [
        ("icon-192-dark.png", 192),
        ("icon-512-dark.png", 512),
    ]:
        out = PUBLIC_DIR / filename
        rounded_dark.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA dark)")

    for filename, sz in [
        ("icon-192-light.png", 192),
        ("icon-512-light.png", 512),
    ]:
        out = PUBLIC_DIR / filename
        rounded_light.resize((sz, sz), Image.Resampling.LANCZOS).save(out, format="PNG", optimize=True)
        print(f"Wrote {out} ({sz}x{sz} RGBA light)")

    # iOS Safari Add-to-Home-Screen icon MUST be opaque RGB square
    apple_out = PUBLIC_DIR / "apple-touch-icon.png"
    opaque_dark.resize((180, 180), Image.Resampling.LANCZOS).save(apple_out, format="PNG", optimize=True)
    print(f"Wrote {apple_out} (180x180 opaque RGB dark)")


if __name__ == "__main__":
    main()
