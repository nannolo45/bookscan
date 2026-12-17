"""Draws the app icon (an open book) as PNG and ICO."""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

out = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
S = 512
im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle((16, 16, S - 16, S - 16), radius=110, fill=(180, 65, 15, 255))
d.polygon([(110, 150), (246, 170), (246, 390), (110, 370)], fill=(255, 255, 255, 255))
d.polygon([(266, 170), (402, 150), (402, 370), (266, 390)], fill=(246, 230, 216, 255))
for i, y in enumerate((205, 240, 275, 310)):
    d.line([(135, y), (222, y + 10)], fill=(180, 65, 15, 255), width=12)
im.save(out / "bookscan.png")
im.save(out / "bookscan.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
