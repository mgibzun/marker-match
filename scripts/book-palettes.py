"""Достаёт палитры всех страниц книги из PDF иллюстратора: python -I scripts/book-palettes.py → out/book-palettes.json

Файл чужой, из интернета, поэтому он только читается: здесь свой небольшой разбор PDF, без библиотек и без запуска
чего-либо из файла. Флаг -I не даёт Python подхватить модули из соседних папок.

Цвета в файле заданы в CMYK с вложенным профилем печати. Таблица профиля переводит краски в Lab под D50
относительно белой бумаги, дальше Lab приводится к D65, как в ядре приложения (src/core/color.ts).
"""

import json
import re
import struct
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "input/book/mariez-colors/couleurs-coloriages-mysteres-Princesses-disney.pdf"
TARGET = ROOT / "out/book-palettes.json"

# ---------- PDF: объекты ----------

SPACE = b"\x00\t\n\x0c\r "
DELIMITERS = b"()<>[]{}/%"


class Name(str):
    """Имя PDF: /Type."""


class Operator(str):
    """Команда потока страницы."""


class Ref(int):
    """Ссылка на объект по номеру."""


END = object()


class Parser:
    """Разбор объектов PDF. В потоке страницы вместо ссылок и ключевых слов попадаются команды."""

    def __init__(self, data: bytes, pos: int = 0):
        self.data, self.pos = data, pos

    def skip(self) -> None:
        data = self.data
        while self.pos < len(data):
            if data[self.pos] in SPACE:
                self.pos += 1
            elif data[self.pos] == 0x25:  # %
                while self.pos < len(data) and data[self.pos] not in b"\r\n":
                    self.pos += 1
            else:
                return

    def word(self) -> bytes:
        start = self.pos
        while self.pos < len(self.data) and self.data[self.pos] not in SPACE + DELIMITERS:
            self.pos += 1
        return self.data[start : self.pos]

    def next(self):
        self.skip()
        data = self.data
        if self.pos >= len(data):
            return END
        two = data[self.pos : self.pos + 2]
        char = data[self.pos : self.pos + 1]
        if two == b"<<":
            self.pos += 2
            items = self.until(">>")
            return {str(items[i]): items[i + 1] for i in range(0, len(items) - 1, 2)}
        if two == b">>":
            self.pos += 2
            return Operator(">>")
        if char == b"[":
            self.pos += 1
            return self.until("]")
        if char in b"]{}":
            self.pos += 1
            return Operator(char.decode())
        if char == b"/":
            self.pos += 1
            return Name(re.sub(rb"#([0-9A-Fa-f]{2})", lambda m: bytes([int(m[1], 16)]), self.word()).decode("latin1"))
        if char == b"(":
            return self.string()
        if char == b"<":
            end = data.index(b">", self.pos)
            digits = re.sub(rb"[^0-9A-Fa-f]", b"", data[self.pos + 1 : end])
            self.pos = end + 1
            return bytes.fromhex((digits + b"0" * (len(digits) % 2)).decode())
        if char == b")":
            raise ValueError(f"Лишняя скобка на {self.pos}")
        word = self.word()
        if re.fullmatch(rb"[+-]?(\d+\.?\d*|\.\d+)", word):
            link = re.compile(rb"\s+\d+\s+R(?![A-Za-z0-9])").match(data, self.pos) if word.isdigit() else None
            if link:
                self.pos = link.end()
                return Ref(word)
            return float(word)
        return {b"true": True, b"false": False, b"null": None}.get(word, Operator(word.decode("latin1")))

    def until(self, stop: str) -> list:
        items = []
        while True:
            item = self.next()
            if item is END or (isinstance(item, Operator) and item == stop):
                return items
            items.append(item)

    def string(self) -> bytes:
        data, out, depth = self.data, bytearray(), 1
        self.pos += 1
        while True:
            char = data[self.pos]
            self.pos += 1
            if char == 0x5C:  # обратная черта
                octal = re.compile(rb"[0-7]{1,3}").match(data, self.pos)
                if octal:
                    self.pos = octal.end()
                    out.append(int(octal[0], 8) & 255)
                    continue
                char = data[self.pos]
                self.pos += 1
                if char == 0x0D and data[self.pos] == 0x0A:
                    self.pos += 1
                if char not in b"\r\n":
                    out.append({0x6E: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12}.get(char, char))
                continue
            depth += {0x28: 1, 0x29: -1}.get(char, 0)
            if depth == 0:
                return bytes(out)
            out.append(char)


class Pdf:
    def __init__(self, data: bytes):
        self.data = data
        start = int(re.search(rb"startxref\s+(\d+)\s+%%EOF\s*$", data)[1])
        self.offsets: dict[int, int] = {}
        while start is not None:
            start = self.table(start)

    def table(self, start: int) -> "int | None":
        """Таблица адресов. Старые таблицы идут следом и не перекрывают новые."""
        parser = Parser(self.data, start)
        if parser.next() != "xref":
            raise ValueError("Таблица адресов сжата: такой PDF этот разбор не читает")
        while True:
            first = parser.next()
            if first == "trailer":
                break
            for number in range(int(first), int(first) + int(parser.next())):
                offset, _, kind = parser.next(), parser.next(), parser.next()
                if kind == "n":
                    self.offsets.setdefault(number, int(offset))
        trailer = parser.next()
        self.root = getattr(self, "root", None) or trailer["Root"]
        return int(trailer["Prev"]) if "Prev" in trailer else None

    def get(self, value):
        while isinstance(value, Ref):
            value = self.read(value)[0]
        return value

    def read(self, number: int) -> tuple:
        parser = Parser(self.data, self.offsets[number])
        if (parser.next(), parser.next(), parser.next()) != (number, 0, "obj"):
            raise ValueError(f"Объект {number} не на своём месте")
        return parser.next(), parser

    def stream(self, number: int) -> bytes:
        info, parser = self.read(number)
        if parser.next() != "stream":
            raise ValueError(f"Объект {number} — не поток")
        start = parser.pos + (2 if self.data[parser.pos : parser.pos + 2] == b"\r\n" else 1)
        raw = self.data[start : start + int(self.get(info["Length"]))]
        filters = self.get(info.get("Filter", []))
        for name in filters if isinstance(filters, list) else [filters]:
            if name != "FlateDecode":
                raise ValueError(f"Поток {number}: сжатие {name} не поддерживается")
            raw = zlib.decompress(raw)
        return raw

    def pages(self) -> list:
        def walk(node: dict, inherited: dict) -> list:
            node = {**inherited, **node}
            if node["Type"] == "Page":
                return [node]
            shared = {key: node[key] for key in ("Resources", "MediaBox") if key in node}
            return [page for kid in self.get(node["Kids"]) for page in walk(self.get(kid), shared)]

        return walk(self.get(self.get(self.root)["Pages"]), {})


# ---------- Профиль печати ----------


class Profile:
    """Таблица A2B1 профиля ICC: краски CMYK → Lab под D50 относительно бумаги (относительный колориметрический перевод)."""

    def __init__(self, data: bytes):
        if data[16:24] != b"CMYKLab " or data[36:40] != b"acsp":
            raise ValueError("Ожидался профиль CMYK → Lab")
        tags = {}
        for i in range(struct.unpack(">I", data[128:132])[0]):
            name, offset, size = struct.unpack(">4sII", data[132 + 12 * i : 144 + 12 * i])
            tags[name] = data[offset : offset + size]
        length = struct.unpack(">I", tags[b"desc"][8:12])[0]
        self.name = tags[b"desc"][12 : 12 + length].rstrip(b"\0").decode("latin1")
        table = tags[b"A2B1"]
        if table[:4] != b"mft2" or data[8] != 2:
            raise ValueError("Ожидалась таблица lut16 профиля версии 2")
        inputs, outputs, self.grid = table[8], table[9], table[10]
        before, after = struct.unpack(">HH", table[48:52])
        values = struct.unpack(f">{(len(table) - 52) // 2}H", table[52:])
        cells = outputs * self.grid**inputs
        self.curves = [values[i * before : (i + 1) * before] for i in range(inputs)]
        self.cells = values[inputs * before : inputs * before + cells]
        tail = values[inputs * before + cells :]
        self.out = [tail[i * after : (i + 1) * after] for i in range(outputs)]

    @staticmethod
    def curve(points, x: float) -> float:
        at = min(1.0, max(0.0, x)) * (len(points) - 1)
        low = min(int(at), len(points) - 2)
        return (points[low] + (points[low + 1] - points[low]) * (at - low)) / 65535

    def lab(self, cmyk) -> tuple:
        places = [self.curve(points, x) * (self.grid - 1) for points, x in zip(self.curves, cmyk)]
        lows = [min(int(p), self.grid - 2) for p in places]
        mixed = [0.0, 0.0, 0.0]
        for corner in range(16):
            weight, index = 1.0, 0
            for channel in range(4):
                up = corner >> channel & 1
                part = places[channel] - lows[channel]
                weight *= part if up else 1 - part
                index = index * self.grid + lows[channel] + up
            for k in range(3):
                mixed[k] += weight * self.cells[3 * index + k]
        l, a, b = (self.curve(points, value / 65535) * 65535 / 256 for points, value in zip(self.out, mixed))
        # В профилях версии 2 L = 100 записывается как 0xFF00, а нулевые a и b — как 0x8000.
        return l * 100 / 255, a - 128, b - 128


D50, D65 = (0.96422, 1.0, 0.82521), (0.95047, 1.0, 1.08883)
# Пересчёт белого D50 → D65 по Брэдфорду.
BRADFORD = ((0.9555766, -0.0230393, 0.0631636), (-0.0282895, 1.0099416, 0.0210077), (0.0122982, -0.0204830, 1.3299098))
TO_RGB = ((3.2404542, -1.5371385, -0.4985314), (-0.9692660, 1.8760108, 0.0415560), (0.0556434, -0.2040259, 1.0572252))


def times(matrix, vector) -> list:
    return [sum(m * v for m, v in zip(line, vector)) for line in matrix]


def to_xyz(lab, white) -> list:
    y = (lab[0] + 16) / 116
    f = (y + lab[1] / 500, y, y - lab[2] / 200)
    return [w * (t**3 if t > 6 / 29 else (t - 4 / 29) * 3 * (6 / 29) ** 2) for t, w in zip(f, white)]


def to_lab(xyz, white) -> list:
    f = [t ** (1 / 3) if t > (6 / 29) ** 3 else t / (3 * (6 / 29) ** 2) + 4 / 29 for t in (v / w for v, w in zip(xyz, white))]
    return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])]


def convert(profile: Profile, cmyk) -> dict:
    xyz = times(BRADFORD, to_xyz(profile.lab(cmyk), D50))
    linear = times(TO_RGB, xyz)
    rgb = [round(255 * (12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055)) for v in (min(1, max(0, v)) for v in linear)]
    return {
        "lab": [round(v, 2) for v in to_lab(xyz, D65)],
        "hex": "#" + "".join(f"{v:02x}" for v in rgb),
        # Краска ярче, чем может показать экран: hex обрезан, lab — нет.
        "outOfScreen": min(linear) < -0.005 or max(linear) > 1.005,
        "cmyk": [round(v, 3) for v in cmyk],
    }


# ---------- Содержимое страницы ----------


def multiply(a, b) -> tuple:
    return (
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
    )  # fmt: skip


def draw(pdf: Pdf, page: dict) -> tuple:
    """Выполняет команды рисования. Возвращает залитые прямоугольники и куски текста с координатами."""
    resources = pdf.get(page["Resources"])
    spaces, fonts = pdf.get(resources.get("ColorSpace", {})), pdf.get(resources.get("Font", {}))
    contents = pdf.get(page["Contents"]) if isinstance(page["Contents"], list) else [page["Contents"]]
    parser = Parser(b"\n".join(pdf.stream(number) for number in contents))
    boxes, texts, unknown = [], [], {}
    state = {"ctm": (1, 0, 0, 1, 0, 0), "space": None, "fill": None, "font": None, "size": 0.0, "tc": 0.0, "tw": 0.0, "tz": 1.0, "tl": 0.0, "rise": 0.0}
    stack, path, args = [], [], []
    text = line = (1, 0, 0, 1, 0, 0)

    def color(values) -> tuple:
        space = pdf.get(spaces[state["space"]])
        if space[0] == "ICCBased" and len(values) == 4:
            return tuple(values)
        if space[0] == "Separation":  # плашка Pantone: доля краски между двумя смесями CMYK
            recipe = pdf.get(space[3])
            if recipe["FunctionType"] == 2:
                return tuple(a + values[0] ** recipe["N"] * (b - a) for a, b in zip(recipe["C0"], recipe["C1"]))
        raise ValueError(f"Незнакомое цветовое пространство {space[0]}")

    def show(raw: bytes) -> None:
        nonlocal text
        font = pdf.get(fonts[state["font"]])
        if font.get("Encoding") != "WinAnsiEncoding":
            raise ValueError(f"Шрифт {font['BaseFont']}: незнакомая кодировка")
        widths, first = pdf.get(font["Widths"]), int(font["FirstChar"])
        start = multiply(text, state["ctm"])
        for code in raw:
            width = widths[code - first] / 1000 * state["size"] + state["tc"] + (state["tw"] if code == 32 else 0)
            text = multiply((1, 0, 0, 1, width * state["tz"], 0), text)
        end = multiply(text, state["ctm"])
        texts.append({"text": raw.decode("cp1252"), "x": start[4], "y": start[5], "right": end[4], "size": state["size"] * abs(start[3]), "fill": state["fill"]})

    def paint() -> None:
        xs, ys = [x for x, _ in path], [y for _, y in path]
        if path:
            boxes.append({"x": min(xs), "y": min(ys), "w": max(xs) - min(xs), "h": max(ys) - min(ys), "fill": state["fill"]})

    def point(x: float, y: float) -> None:
        a, b, c, d, e, f = state["ctm"]
        path.append((a * x + c * y + e, b * x + d * y + f))

    while True:
        item = parser.next()
        if item is END:
            break
        if not isinstance(item, Operator):
            args.append(item)
            continue
        if item == "q":
            stack.append(dict(state))
        elif item == "Q":
            state = stack.pop()
        elif item == "cm":
            state["ctm"] = multiply(args, state["ctm"])
        elif item == "cs":
            state["space"] = args[0]
        elif item in ("scn", "sc"):
            state["fill"] = color(args)
        elif item == "k":
            state["fill"] = tuple(args)
        elif item in ("g", "rg"):
            raise ValueError("Встретилась заливка не в CMYK")
        elif item == "re":
            x, y, w, h = args
            for corner in ((x, y), (x + w, y), (x + w, y + h), (x, y + h)):
                point(*corner)
        elif item in ("m", "l"):
            point(*args)
        elif item in ("c", "v", "y"):
            for i in range(0, len(args), 2):
                point(args[i], args[i + 1])
        elif item in ("f", "F", "f*", "B", "B*", "b", "b*"):
            paint()
            path.clear()
        elif item in ("S", "s", "n"):
            path.clear()
        elif item == "BT":
            text = line = (1, 0, 0, 1, 0, 0)
        elif item == "Tf":
            state["font"], state["size"] = args
        elif item in ("Tc", "Tw", "TL", "Ts"):
            state[{"Tc": "tc", "Tw": "tw", "TL": "tl", "Ts": "rise"}[item]] = args[0]
        elif item == "Tz":
            state["tz"] = args[0] / 100
        elif item == "Tm":
            text = line = tuple(args)
        elif item in ("Td", "TD", "T*"):
            if item == "TD":
                state["tl"] = -args[1]
            dx, dy = args if item != "T*" else (0, -state["tl"])
            text = line = multiply((1, 0, 0, 1, dx, dy), line)
        elif item == "Tj":
            show(args[0])
        elif item == "TJ":
            for part in args[0]:
                if isinstance(part, bytes):
                    show(part)
                else:
                    text = multiply((1, 0, 0, 1, -part / 1000 * state["size"] * state["tz"], 0), text)
        elif item not in ("BDC", "BMC", "EMC", "ET", "gs", "w", "CS", "SCN", "K", "J", "j", "M", "d", "h", "W", "W*", "i", "ri"):
            unknown[str(item)] = unknown.get(str(item), 0) + 1
        args = []
    if unknown:
        raise ValueError(f"Незнакомые команды: {unknown}")
    return boxes, texts


# ---------- Строки таблицы ----------

# Высота квадрата всегда одна, а ширина в длинных рядах меньше.
HEIGHT, WIDTHS = 20.41, (12, 24)


def rows_of(boxes: list, texts: list, sheet: int, problems: list) -> list:
    """Строка: номер страницы слева, ряд квадратов со значком внутри, под ними пометки автора."""
    squares = [box for box in boxes if abs(box["h"] - HEIGHT) < 1 and WIDTHS[0] < box["w"] < WIDTHS[1]]
    for box in boxes:
        if box not in squares:
            problems.append(f"лист {sheet}: заливка другого размера {box['w']:.1f}×{box['h']:.1f} на {box['x']:.0f}, {box['y']:.0f}")
    numbers = sorted((t for t in texts if re.fullmatch(r"\d+", t["text"].strip()) and abs(t["size"] - 12) < 0.1 and t["x"] < 29), key=lambda t: -t["y"])
    rest = [t for t in texts if t not in numbers]
    rows = []
    for number in numbers:
        mine = sorted((s for s in squares if abs(s["y"] + 7 - number["y"]) < 12), key=lambda s: s["x"])
        row = {"page": int(number["text"]), "sheet": sheet, "landscape": False, "colors": []}
        for i, square in enumerate(mine):
            if i and square["x"] - mine[i - 1]["x"] < mine[i - 1]["w"] - 1:
                problems.append(f"стр. {row['page']}: квадраты {i} и {i + 1} перекрываются")
            inside = [t for t in rest if square["x"] - 1 <= (t["x"] + t["right"]) / 2 <= square["x"] + square["w"] + 1 and square["y"] - 1 <= t["y"] <= square["y"] + HEIGHT and t["text"].strip()]
            for t in inside:
                rest.remove(t)
            square["symbol"] = "".join(t["text"].strip() for t in inside)
            if len(square["symbol"]) != 1:
                problems.append(f"стр. {row['page']}: у квадрата {i + 1} значок «{square['symbol']}»")
            row["colors"].append({"symbol": square["symbol"], "fill": square["fill"], "middle": square["x"] + square["w"] / 2, "notes": []})
            squares.remove(square)
        rows.append((number["y"], row))
    # Строка занимает 49 пунктов: под номером до следующей строки — пометки.
    for t in rest:
        if not t["text"].strip():
            continue
        owner = next((row for y, row in rows if y - 34 < t["y"] < y + 15), None)
        if owner is None:
            problems.append(f"лист {sheet}: текст без строки «{t['text']}»")
        elif t["text"].strip() == "D" and t["x"] < 29:
            owner["landscape"] = True
        else:
            middle = (t["x"] + t["right"]) / 2
            nearest = min(owner["colors"], key=lambda color: abs(color["middle"] - middle))
            if abs(nearest["middle"] - middle) > 6:
                problems.append(f"стр. {owner['page']}: непонятно, к какому цвету пометка «{t['text']}»")
            nearest["notes"].append((-t["y"], t["text"].strip()))
    for square in squares:
        problems.append(f"лист {sheet}: квадрат без строки на {square['x']:.0f}, {square['y']:.0f}")
    return [row for _, row in rows]


def main() -> int:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else SOURCE
    pdf = Pdf(source.read_bytes())
    sheets, problems, rows, intro, profile = pdf.pages(), [], [], [], None
    for sheet, page in enumerate(sheets, 1):
        for space in pdf.get(pdf.get(page["Resources"])["ColorSpace"]).values():
            space = pdf.get(space)
            if space[0] == "ICCBased" and profile is None:
                profile = Profile(pdf.stream(space[1]))
        boxes, texts = draw(pdf, page)
        if boxes:
            rows += rows_of(boxes, texts, sheet, problems)
        else:
            intro = [t["text"] for t in texts]
    rows.sort(key=lambda row: row["page"])
    for row in rows:
        row["colors"] = [
            {"symbol": c["symbol"], **convert(profile, c["fill"]), **({"note": " ".join(text for _, text in sorted(c["notes"]))} if c["notes"] else {})}
            for c in row["colors"]
        ]
    TARGET.parent.mkdir(exist_ok=True)
    result = {"source": source.name, "colorSpace": f"CMYK, {profile.name}", "intro": intro, "pages": rows, "problems": problems}
    TARGET.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Профиль: {profile.name}. Страниц книги: {len(rows)}, цветов: {sum(len(row['colors']) for row in rows)}, замечаний: {len(problems)}")
    for problem in problems:
        print(" ", problem)
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
