"""Draw the Receips icons with Pillow: a white receipt with a torn edge on blue."""
from pathlib import Path

from PIL import Image, ImageDraw

BLUE = (47, 111, 235)
PAPER = (255, 255, 255)
OUT = Path(__file__).resolve().parent.parent / "icons"


def make(size, scale=0.62):
    big = size * 4
    image = Image.new("RGB", (big, big), BLUE)
    draw = ImageDraw.Draw(image)
    h = big * scale
    w = h * 0.72
    x, y = (big - w) / 2, (big - h) / 2
    teeth = 6
    step = w / teeth
    edge = [(x + w - i * step / 2, y + h - (step * 0.6 if i % 2 else 0)) for i in range(teeth * 2 + 1)]
    draw.polygon([(x, y), (x + w, y), *edge], fill=PAPER)
    line = h * 0.06
    for row, width in enumerate((0.7, 0.5, 0.6)):
        top = y + h * (0.17 + row * 0.17)
        draw.rounded_rectangle((x + w * 0.15, top, x + w * (0.15 + width), top + line), line / 2, fill=BLUE)
    return image.resize((size, size), Image.LANCZOS)


OUT.mkdir(exist_ok=True)
make(180).save(OUT / "apple-touch-icon.png")
make(192).save(OUT / "icon-192.png")
make(512).save(OUT / "icon-512.png")
make(512, 0.48).save(OUT / "icon-maskable-512.png")
