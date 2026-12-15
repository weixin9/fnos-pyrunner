#!/usr/bin/env python3
"""Generate pyrunner app icons (64, 128, 256 px) from scripts/icon_master.png."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI_IMAGES = ROOT / "app" / "ui" / "images"
MASTER_ICON = Path(__file__).resolve().parent / "icon_master.png"


def resize_with_padding(img, size):
    from PIL import Image

    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    pad = max(1, round(size * 0.03))
    draw_size = size - 2 * pad
    resized = img.resize((draw_size, draw_size), Image.Resampling.LANCZOS)
    canvas.paste(resized, (pad, pad), resized)
    return canvas


def main():
    try:
        from PIL import Image
    except ImportError as exc:
        raise SystemExit("Pillow is required to regenerate icons: pip install pillow") from exc

    if not MASTER_ICON.is_file():
        raise SystemExit(f"Master icon not found: {MASTER_ICON}")

    UI_IMAGES.mkdir(parents=True, exist_ok=True)
    master = Image.open(MASTER_ICON).convert("RGBA")

    for size in (64, 128, 256):
        out = UI_IMAGES / f"icon_{size}.png"
        resize_with_padding(master, size).save(out, format="PNG")
        print(f"Created {out}")

    resize_with_padding(master, 64).save(ROOT / "ICON.PNG", format="PNG")
    resize_with_padding(master, 256).save(ROOT / "ICON_256.PNG", format="PNG")
    resize_with_padding(master, 64).save(ROOT / "app" / "www" / "icon.png", format="PNG")
    print(f"Created {ROOT / 'ICON.PNG'}")
    print(f"Created {ROOT / 'ICON_256.PNG'}")
    print(f"Created {ROOT / 'app' / 'www' / 'icon.png'}")


if __name__ == "__main__":
    main()
