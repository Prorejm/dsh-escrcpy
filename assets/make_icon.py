"""Render the dsh-escrcpy plugin icon as PNG.

The marketplace listing only accepts raster icons, so the SVG that DSH itself
renders is redrawn here with Pillow at the requested sizes.

The marketplace shows the icon on an unknown surface, so the PNG uses an
opaque rounded-square badge instead of the transparent outline of the SVG.
"""

from __future__ import annotations

import pathlib
import sys

from PIL import Image, ImageDraw

BACKDROP = (16, 116, 103, 255)
GLYPH = (255, 255, 255, 255)
GLYPH_SOFT = (198, 235, 228, 255)


def draw_icon(size: int) -> Image.Image:
    scale = size / 36.0

    def s(value: float) -> float:
        return value * scale

    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    # Badge backdrop.
    draw.rounded_rectangle(
        [s(0.6), s(0.6), s(35.4), s(35.4)],
        radius=s(8.2),
        fill=BACKDROP,
    )

    # Phone body.
    draw.rounded_rectangle(
        [s(8.6), s(7.0), s(20.2), s(29.6)],
        radius=s(2.2),
        fill=GLYPH_SOFT,
    )

    # Screen bezel.
    draw.rounded_rectangle(
        [s(10.4), s(8.8), s(18.4), s(27.8)],
        radius=s(1.3),
        fill=BACKDROP,
    )

    # Camera lens.
    draw.ellipse(
        [s(14.4 - 2.7), s(13.4 - 2.7), s(14.4 + 2.7), s(13.4 + 2.7)],
        outline=GLYPH,
        width=max(1, round(s(1.4))),
    )
    draw.ellipse(
        [s(14.4 - 1.3), s(13.4 - 1.3), s(14.4 + 1.3), s(13.4 + 1.3)],
        fill=GLYPH,
    )

    # Home indicator.
    draw.line(
        [s(12.4), s(25.6), s(16.4), s(25.6)],
        fill=GLYPH,
        width=max(1, round(s(1.4))),
    )

    # Broadcast arcs in the top-right corner: the mirrored screen.
    for radius in (2.2, 4.4, 6.6):
        draw.arc(
            [s(27.4 - radius), s(7.6 - radius), s(27.4 + radius), s(7.6 + radius)],
            start=90,
            end=180,
            fill=GLYPH,
            width=max(1, round(s(1.6))),
        )

    return image


def main() -> int:
    out_dir = pathlib.Path(__file__).resolve().parent
    for size in (180, 512):
        target = out_dir / f"icon-{size}.png"
        draw_icon(size).save(target, "PNG", optimize=True)
        print(f"wrote {target} ({target.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
