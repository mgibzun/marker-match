"""Кодирует сырой RGBA в JPEG: Node этого не умеет. Вызывается из scripts/ai-common.ts и real-common.ts.

python scripts/ai-jpeg.py ВХОД.rgba ШИРИНА ВЫСОТА КАЧЕСТВО ВЫХОД.jpg
"""

import sys
from pathlib import Path

from PIL import Image

source, width, height, quality, target = sys.argv[1:]
image = Image.frombytes("RGBA", (int(width), int(height)), Path(source).read_bytes())
image.convert("RGB").save(target, "JPEG", quality=int(quality))
