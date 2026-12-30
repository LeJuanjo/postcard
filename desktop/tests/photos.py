"""Draw simple landscapes to test with: python photos.py <folder> <count> [seed]"""
import random
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

out, count, seed = Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]) if len(sys.argv) > 3 else 1
out.mkdir(parents=True, exist_ok=True)
for n in range(count):
    r = random.Random(seed * 1000 + n)
    w, h = [(1600, 2000), (2100, 1400), (1500, 2100), (1800, 1800)][n % 4]
    im = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(im)
    a, b = [tuple(r.randrange(60, 250) for _ in range(3)) for _ in range(2)]
    for y in range(h):
        d.line((0, y, w, y), fill=tuple(int(a[i] + (b[i] - a[i]) * y / h) for i in range(3)))
    for layer in range(5):
        base, shade = h * (0.4 + layer * 0.12), 170 - layer * 32
        pts = [(x * w / 9, base + r.uniform(-0.17, 0.1) * h) for x in range(10)]
        d.polygon([(0, h), *pts, (w, h)], fill=(shade // 2, int(shade * 0.7), shade))
    x, y, s = r.randrange(w), r.randrange(int(h * 0.3)), w // 12
    d.ellipse((x - s, y - s, x + s, y + s), fill=(255, 235, 190))
    exif = im.getexif()
    if n == 2:  # stored sideways, as many cameras do
        im = im.rotate(90, expand=True)
        exif[0x0112] = 6
    # Uneven light in patches, so that every picture is recognisably its own.
    light = Image.frombytes("L", (12, 12), bytes(r.randrange(90, 255) for _ in range(144))).resize(im.size, Image.BICUBIC)
    im = Image.composite(im, Image.new("RGB", im.size, (20, 24, 34)), light)
    im.filter(ImageFilter.GaussianBlur(1)).save(out / f"photo-{n + 1}.jpg", quality=92, exif=exif)
