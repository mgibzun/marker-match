"""Готовит сырые растры для тестов и отчёта ядра: Node не умеет декодировать webp.

Запуск из любой папки: python scripts/core-make-fixtures.py
Нужен Pillow. Результат: samples/raw/<имя>.rgba (RGBA, 8 бит, построчно) и samples/raw/<имя>.json.
Папка samples/ в git не попадает.
"""

import json
import sys
from pathlib import Path

from PIL import Image, ImageOps

NAMES = ("page-05-princesses", "painted-card-1")

root = Path(__file__).resolve().parent.parent
samples = root / "samples"
raw = samples / "raw"


def main() -> int:
    raw.mkdir(parents=True, exist_ok=True)
    missing = 0
    for name in NAMES:
        source = samples / f"{name}.webp"
        if not source.exists():
            print(f"нет файла: {source}", file=sys.stderr)
            missing += 1
            continue
        with Image.open(source) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGBA")
        (raw / f"{name}.rgba").write_bytes(image.tobytes())
        meta = {"width": image.width, "height": image.height, "source": source.name}
        (raw / f"{name}.json").write_text(json.dumps(meta, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"{name}: {image.width}x{image.height}")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
