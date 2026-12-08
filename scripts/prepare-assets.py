"""Turns the raw artwork in assets/source/ into the tight, level PNGs the overlay uses (assets/graphics/).

Run after changing anything in assets/source/:
    python3 -m venv .venv && .venv/bin/pip install pillow && .venv/bin/python scripts/prepare-assets.py

The scroll pieces are hand drawn and slightly crooked, so this script measures how crooked and turns each piece
until it sits level. It also measures a few things the page needs (rods.json, ornament.json).
"""
import json
import math
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "source"
OUT = ROOT / "assets" / "graphics"
OUT.mkdir(parents=True, exist_ok=True)

INK = (0x1F, 0x0F, 0x1D)


def tight(img, limit=None):
    """Crop to the non-transparent pixels (optionally only looking inside `limit` = (l, t, r, b))."""
    rgba = img.convert("RGBA")
    region = rgba.crop(limit) if limit else rgba
    box = region.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox()
    if limit:
        box = (box[0] + limit[0], box[1] + limit[1], box[2] + limit[0], box[3] + limit[1])
    return rgba.crop(box)


def save(img, name):
    img.save(OUT / name)
    print(f"{name:22} {img.size[0]}x{img.size[1]}")


def fit_slope(points):
    n = len(points)
    mx, my = sum(p[0] for p in points) / n, sum(p[1] for p in points) / n
    return sum((x - mx) * (y - my) for x, y in points) / sum((x - mx) ** 2 for x, _ in points)


def horizontal_edge(img, from_top):
    """(slope, intercept) of the rod's top or bottom outline across its middle: y = intercept + slope * x."""
    alpha = img.getchannel("A")
    pts = []
    for x in range(110, min(460, img.width - 20), 10):
        ys = [y for y in range(alpha.height) if alpha.getpixel((x, y)) > 128]
        pts.append((x, ys[0] if from_top else ys[-1]))
    slope = fit_slope(pts)
    n = len(pts)
    return slope, sum(p[1] for p in pts) / n - slope * sum(p[0] for p in pts) / n


def vertical_edges_slope(img):
    """Average dx/dy of the paper's left and right outlines."""
    alpha = img.getchannel("A")
    left, right = [], []
    for y in range(60, img.height - 60, 8):
        xs = [x for x in range(img.width) if alpha.getpixel((x, y)) > 128]
        left.append((y, xs[0]))
        right.append((y, xs[-1]))
    return (fit_slope(left) + fit_slope(right)) / 2


def turn(img, degrees):
    """Rotate counter-clockwise by `degrees` without light fringes, then re-crop tight."""
    solid = Image.new("RGBA", img.size, INK + (0,))  # transparent pixels carry the ink colour, so edges stay dark
    solid.paste(img, mask=img.getchannel("A"))
    return tight(solid.rotate(degrees, resample=Image.BICUBIC, expand=True))


def level(img, measure):
    """Rotate so that `measure(img)` (a tilt in degrees) is as close to zero as possible."""
    tilt = measure(img)
    best = min((turn(img, a) for a in (tilt, -tilt)), key=lambda c: abs(measure(c)))
    return best, tilt, measure(best)


# --- The Daily artwork: trim the empty brown margin so the graphic itself can be lined up with the scrolls.
art = Image.open(SRC / "art-the-daily.webp").convert("RGB")
background = art.getpixel((5, 5))
mask = Image.new("L", art.size, 0)
px, mpx = art.load(), mask.load()
for y in range(art.height):
    for x in range(art.width):
        r, g, b = px[x, y]
        if abs(r - background[0]) + abs(g - background[1]) + abs(b - background[2]) > 24:
            mpx[x, y] = 255
art = art.crop(mask.getbbox())
save(art, "art-the-daily.png")

# Where the black outline of the arch + banner sits inside the art (the pale sun and ornaments around it don't count).
# The page lines the scrolls up with this box rather than with the outer decoration.
dark = Image.new("L", art.size, 0)
apx, dpx = art.load(), dark.load()
for y in range(art.height):
    for x in range(art.width):
        r, g, b = apx[x, y]
        if r + g + b < 130:
            dpx[x, y] = 255
left, top, right, bottom = dark.getbbox()
# The pale "crown" (sun, arc, clouds) above the arch: the top border has to stop short of it.
crown_box = mask.crop((0, 0, art.width, top)).getbbox()
(OUT / "art.json").write_text(json.dumps({"width": art.width, "height": art.height,
                                          "outline": {"left": left, "top": top, "right": right, "bottom": bottom},
                                          "crown": {"left": crown_box[0], "right": crown_box[2], "top": crown_box[1]}}, indent=2) + "\n")
print("outline box", (left, top, right, bottom), "crown", crown_box, "of", art.size)

for state in ("empty", "crown", "checked"):
    save(tight(Image.open(SRC / f"box-{state}.webp")), f"box-{state}.png")

# --- Paper: make its left/right outlines vertical.
paper = tight(Image.open(SRC / "paper.webp"))
paper, before, after = level(paper, lambda im: math.degrees(math.atan(vertical_edges_slope(im))))
print(f"paper leaned {before:.2f} deg -> {after:.2f} deg")
save(paper, "paper.png")


def rod_tilt(img):
    """Mean tilt of the top and bottom outline, in degrees (negative = rises to the right)."""
    return math.degrees(math.atan((horizontal_edge(img, True)[0] + horizontal_edge(img, False)[0]) / 2))


# --- Rods: make them level. Some source files also contain a stray palette screenshot lower down, so only look at the top strip.
# The closed-scroll look puts a copy turned 180 degrees under the title rod; turning (unlike mirroring) keeps the edge slope,
# so the two touch flat. We also measure where that copy must start so its top edge meets the title rod's bottom edge.
rods = {}
for color in ("blue", "green", "orange", "purple", "lavender", "red"):
    rod = tight(Image.open(SRC / f"rod-{color}.webp"), limit=(0, 0, 700, 800))
    rod, before, after = level(rod, rod_tilt)
    print(f"rod-{color} tilt {before:.2f} deg -> {after:.2f} deg")
    save(rod, f"rod-{color}.png")
    slope, y0 = horizontal_edge(rod, from_top=False)  # bottom outline: y = y0 + slope * x
    # a copy turned 180 degrees and placed at offset d has its top edge at d + h - y0 - w*slope + slope*x; match y0 + slope*x
    rods[color] = {"closedOffset": round(2 * y0 + rod.width * slope - rod.height, 1), "width": rod.width, "height": rod.height}
(OUT / "rods.json").write_text(json.dumps(rods, indent=2) + "\n")

# --- Ornament: a vertical divider (line, dots, star, dots, line). Record where its pieces are so the page can
# crop it between pieces (never through a dot or the star) and repeat it without stretching.
orn = tight(Image.open(SRC / "ornament.webp"))
alpha = orn.getchannel("A")
pieces, start = [], None
for y in range(orn.height + 1):
    ink = y < orn.height and any(alpha.getpixel((x, y)) > 8 for x in range(orn.width))
    if ink and start is None:
        start = y
    if not ink and start is not None:
        pieces.append({"y": start, "h": y - start})
        start = None
for piece in pieces:
    piece["kind"] = "line" if piece["h"] > 40 else "dot"
save(orn, "ornament.png")
save(orn.rotate(90, expand=True), "ornament-h.png")  # the same divider lying down, for the top border

# The cross-out: one of the ornament's plain lines, turned sideways. The page stretches it over a name.
line = orn.crop((0, pieces[0]["y"], orn.width, pieces[0]["y"] + pieces[0]["h"]))
line = tight(line).rotate(90, expand=True)
save(line, "strike.png")
(OUT / "ornament.json").write_text(json.dumps({"width": orn.width, "height": orn.height, "pieces": pieces}, indent=2) + "\n")
print("ornament pieces", [(p["y"], p["h"], p["kind"]) for p in pieces])
