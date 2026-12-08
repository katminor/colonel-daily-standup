"""Turns your Kernel of Hope images into 16:9 JPEGs for the bot's video tile.

Drop the originals (png, jpg, webp, gif...) into assets/kernels-source/, then run:
    .venv/bin/python scripts/prepare-kernels.py          # whole image kept, centred, padded to 16:9 with a colour taken from its own edges
    .venv/bin/python scripts/prepare-kernels.py --brown  # pad with the screen's brown instead
    .venv/bin/python scripts/prepare-kernels.py --crop   # fill the frame, trimming the edges instead

Results land in assets/kernels/ (what the bot actually uses).
"""
import sys
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "kernels-source"
OUT = ROOT / "assets" / "kernels"
SIZE = (1280, 720)
BROWN = (0x9A, 0x64, 0x49)

crop = "--crop" in sys.argv
brown = "--brown" in sys.argv


def edge_colour(img, fitted_size):
    """Median colour along the edges of the picture that touch the padding, so the padding blends in."""
    w, h = img.size
    strip = max(2, min(w, h) // 60)
    if fitted_size[0] < SIZE[0]:  # padding on the left and right
        parts = [img.crop((0, 0, strip, h)), img.crop((w - strip, 0, w, h))]
    else:  # padding on the top and bottom
        parts = [img.crop((0, 0, w, strip)), img.crop((0, h - strip, w, h))]
    channels = [[], [], []]
    for part in parts:
        for pixel in part.resize((max(1, part.width // 4), max(1, part.height // 4))).getdata():
            for c in range(3):
                channels[c].append(pixel[c])
    return tuple(sorted(ch)[len(ch) // 2] for ch in channels)

OUT.mkdir(parents=True, exist_ok=True)
done = 0
for path in sorted(SRC.iterdir()):
    if path.name.startswith("."):
        continue
    try:
        img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    except Exception as err:  # not an image, or unreadable
        print(f"skipped {path.name}: {err}")
        continue
    if crop:
        out = ImageOps.fit(img, SIZE, Image.LANCZOS)
    else:
        fitted = ImageOps.contain(img, SIZE, Image.LANCZOS)
        out = Image.new("RGB", SIZE, BROWN if brown else edge_colour(img, fitted.size))
        out.paste(fitted, ((SIZE[0] - fitted.width) // 2, (SIZE[1] - fitted.height) // 2))
    target = OUT / (path.stem + ".jpg")
    out.save(target, quality=88)
    done += 1
print(f"{done} image(s) ready in {OUT}")
