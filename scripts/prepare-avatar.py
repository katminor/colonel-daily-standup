"""Makes Colonel Daily's video-tile picture (his "profile picture" in the call) from assets/source/avatar.png.

    .venv/bin/python scripts/prepare-avatar.py

Zoom guests have no account photo, so the only way to show a picture is the bot's own video tile. The result is a
1280x720 JPEG (the picture centred on the screen's brown) at assets/avatar.jpg.
"""
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SIZE = (1280, 720)
BROWN = (0x9A, 0x64, 0x49)

img = ImageOps.exif_transpose(Image.open(ROOT / "assets" / "source" / "avatar.png")).convert("RGB")
fitted = ImageOps.contain(img, SIZE, Image.LANCZOS)
out = Image.new("RGB", SIZE, BROWN)
out.paste(fitted, ((SIZE[0] - fitted.width) // 2, (SIZE[1] - fitted.height) // 2))
out.save(ROOT / "assets" / "avatar.jpg", quality=92)
print("assets/avatar.jpg", out.size)
