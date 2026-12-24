"""Chess books: board diagrams become positions, and the book becomes a lesson on a live board.

A board on a page is a "figure" block that also has:
    "board":   what Claude saw, 8 strings of 8 characters, top row of the picture first
               (KQRBNP White, kqrbnp Black, "." empty)
    "flipped": true if the diagram is printed from Black's side
    "side":    "w" or "b" if the book says whose move it is
    "fen":     the position made from them (or typed in while proofreading)
    "check":   why a person should look at it, if they should

Reading a small diagram is where mistakes happen, so every board is read twice: once with the
whole page and once as an enlarged picture of its own. Boards are never redrawn by Claude: the
picture in the PDF and EPUB is drawn here from the position.

The Chess Books app (an app of its own) opens the .zip that write_book() makes: headings, paragraphs with
their bold parts, and diagrams with their positions and pictures, in reading order.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
import zipfile
from collections import Counter
from functools import lru_cache
from pathlib import Path

PIECE_ART = Path(__file__).with_name("pieces") / "cburnett.css"
PIECES = "KQRBNPkqrbnp"


# ------------------------------------------------------------------ positions

def rows_to_placement(rows, flipped: bool = False) -> str | None:
    """8 rows of 8 characters as printed -> the first field of a FEN, or None if it isn't a board."""
    if not isinstance(rows, list) or len(rows) != 8:
        return None
    clean = [re.sub(r"[\s|]", "", str(r)).replace("-", ".").replace("_", ".") for r in rows]
    if any(len(r) != 8 or re.search(rf"[^{PIECES}.]", r) for r in clean):
        return None
    if flipped:
        clean = [r[::-1] for r in reversed(clean)]
    return "/".join(re.sub(r"\.+", lambda m: str(len(m.group())), r) for r in clean)


def placement_to_rows(placement: str) -> list[str]:
    return [re.sub(r"\d", lambda m: "." * int(m.group()), r) for r in placement.split("/")]


def problem(placement: str | None) -> str | None:
    """Why this can't be a position from a game, or None if it can."""
    if not placement:
        return "the board could not be read"
    rows = placement_to_rows(placement)
    if len(rows) != 8 or any(len(r) != 8 or re.search(rf"[^{PIECES}.]", r) for r in rows):
        return "the board could not be read"
    all_ = "".join(rows)
    if all_.count("K") != 1 or all_.count("k") != 1:
        return "it needs one king on each side"
    if re.search("[pP]", rows[0] + rows[7]):
        return "there is a pawn on the first or last rank"
    if all_.count("P") > 8 or all_.count("p") > 8:
        return "one side has more than eight pawns"
    if sum(c.isupper() for c in all_) > 16 or sum(c.islower() for c in all_) > 16:
        return "one side has more than sixteen pieces"
    return None


def full_fen(placement: str, side: str | None = None) -> str:
    """A diagram doesn't say who may castle: allow it wherever king and rook stand at home."""
    r = placement_to_rows(placement)
    castling = "".join(c for c, ok in (
        ("K", r[7][4] == "K" and r[7][7] == "R"), ("Q", r[7][4] == "K" and r[7][0] == "R"),
        ("k", r[0][4] == "k" and r[0][7] == "r"), ("q", r[0][4] == "k" and r[0][0] == "r")) if ok)
    return f"{placement} {side if side in ('w', 'b') else 'w'} {castling or '-'} - 0 1"


def differences(a: str, b: str) -> list[str]:
    """Squares on which two placements differ, like ["e4", "f6"]."""
    ra, rb = placement_to_rows(a), placement_to_rows(b)
    return [f"{'abcdefgh'[x]}{8 - y}" for y in range(8) for x in range(8) if ra[y][x] != rb[y][x]]


def clean_figure(b: dict) -> None:
    """Tidy the board fields of one figure block, in place."""
    side = str(b.get("side") or "").lower()[:1]
    b.pop("side", None)
    if side in ("w", "b"):
        b["side"] = side
    if b.get("board"):
        placement = rows_to_placement(b["board"], bool(b.get("flipped")))
        b["is_board"] = True
        why = problem(placement)
        if why:
            b["check"] = why
        else:
            b["fen"] = full_fen(placement, b.get("side"))
    b.pop("board", None)


def settle(b: dict, second: dict | None) -> None:
    """Combine the reading made with the whole page and the one of the enlarged diagram."""
    first = (b.get("fen") or "").split(" ")[0] or None
    if second is None:  # no second look (Claude failed): keep what there is, but say so
        if first:
            b["check"] = "read only once"
        return
    if not second.get("board"):
        if not b.get("is_board"):
            return  # both agree it is an ordinary picture
        b["check"] = "Claude was not sure this is a chess diagram"
        return
    b["is_board"] = True
    if second.get("flipped"):
        b["flipped"] = True
    else:
        b.pop("flipped", None)
    side = second.get("side") if second.get("side") in ("w", "b") else b.get("side")
    if side:
        b["side"] = side
    placement = rows_to_placement(second.get("rows"), bool(second.get("flipped")))
    why = problem(placement)
    if why and first:
        b["check"] = "read only once"
    elif why:
        b["check"] = why
        b.pop("fen", None)
    else:
        b["fen"] = full_fen(placement, side)
        diff = differences(first, placement) if first else []
        if not first:
            b["check"] = "read only once"
        elif diff:
            b["check"] = "two readings differ on " + ", ".join(diff[:6]) + (" and more" if len(diff) > 6 else "")
        else:
            b.pop("check", None)


# ------------------------------------------------------------------ drawing

@lru_cache(maxsize=1)
def _piece_art() -> dict[str, str]:
    """The piece pictures (45 x 45 units), as SVG fragments."""
    css = PIECE_ART.read_text(encoding="utf-8")
    letters = {"pawn": "p", "knight": "n", "bishop": "b", "rook": "r", "queen": "q", "king": "k"}
    art = {}
    for name, colour, data in re.findall(r"piece\.(\w+)\.(\w+) \{\s*background-image: url\('data:image/svg\+xml;base64,([^']+)'", css):
        svg = base64.b64decode(data).decode("utf-8")
        inner = re.search(r"<svg[^>]*>(.*)</svg>", svg, re.S).group(1)
        attrs = " ".join(re.findall(r'(?:fill|stroke)[\w-]*="[^"]*"', re.match(r"<svg[^>]*>", svg).group()))
        letter = letters[name]
        art[letter.upper() if colour == "white" else letter] = f"<g {attrs}>{inner}</g>" if attrs else inner
    return art


def board_svg(fen: str, flipped: bool = False, side: str | None = None) -> str:
    """The position as a printed diagram; a small square beside it shows whose move it is, if known."""
    rows = placement_to_rows(fen.split(" ")[0])
    if flipped:
        rows = [r[::-1] for r in reversed(rows)]
    art, s, m = _piece_art(), 45, 3
    width = 8 * s + 2 * m + (22 if side else 0)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{8 * s + 2 * m}" '
           f'viewBox="0 0 {width} {8 * s + 2 * m}">',
           f'<rect x="1.5" y="1.5" width="{8 * s + 3}" height="{8 * s + 3}" fill="#f7f1e3" stroke="#333333" stroke-width="2"/>']
    for y in range(8):
        for x in range(8):
            if (x + y) % 2:
                out.append(f'<rect x="{m + x * s}" y="{m + y * s}" width="{s}" height="{s}" fill="#c9ad86"/>')
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c != ".":
                out.append(f'<g transform="translate({m + x * s},{m + y * s})">{art[c]}</g>')
    if side:
        near = (side == "w") != flipped  # the side to move sits at the bottom of the diagram
        y = m + 8 * s - 16 if near else m + 2
        out.append(f'<rect x="{8 * s + 2 * m + 5}" y="{y}" width="13" height="13" '
                   f'fill="{"#ffffff" if side == "w" else "#222222"}" stroke="#222222" stroke-width="1.5"/>')
    return "".join(out) + "</svg>"


def draw_boards(spec: dict, base_dir: Path) -> int:
    """Every figure with a position gets a clean drawing (an .svg next to its photo crop)."""
    n = 0
    for pg in spec["pages"]:
        for b in pg.get("blocks", []):
            if b.get("type") != "figure" or not b.get("fen") or not b.get("src"):
                continue
            parts = b["fen"].split()
            if why := problem(parts[0] if parts else None):  # typed in by hand and not a position
                b.pop("svg", None)
                b.pop("fen")
                b["check"] = why
                continue
            if len(parts) < 6:
                b["fen"] = full_fen(parts[0], parts[1] if len(parts) > 1 else b.get("side"))
            path = (Path(base_dir) / b["src"]).with_suffix(".svg")
            path.write_text(board_svg(b["fen"], bool(b.get("flipped")), b.get("side")), encoding="utf-8")
            b["svg"] = path.relative_to(base_dir).as_posix()
            n += 1
    return n


def alt_text(b: dict) -> str:
    """The EPUB picture's description carries the FEN, so any program can set up the board."""
    if not b.get("fen"):
        return ""
    move = {"w": ", White to move", "b": ", Black to move"}.get(b.get("side", ""), "")
    return f"Chess diagram{move}. FEN: {b['fen']}"


# ------------------------------------------------------------------ the second reading

def read_boards(spec: dict, pages: list[Path], ask, log=print, cache_dir: Path | None = None, workers: int = 2) -> dict:
    """Look at every picture again, enlarged. ask(image path) -> {"board", "rows", "flipped", "side"}.
    Answers are cached by picture. Returns how many boards there are and how many need a look."""
    import tempfile
    from concurrent.futures import ThreadPoolExecutor

    import cv2
    import numpy as np
    cache = Path(cache_dir or Path.home() / ".bookscan" / "claude-cache") / "boards"
    cache.mkdir(parents=True, exist_ok=True)
    todo = [(int(pg["page"]), b) for pg in spec["pages"] for b in pg.get("blocks", [])
            if b.get("type") == "figure" and not b.get("full") and b.get("fen_by") != "you"
            and int(pg["page"]) <= len(pages)]
    done = [0]

    def one(item):
        n, b = item
        img = cv2.imdecode(np.fromfile(str(pages[n - 1]), np.uint8), cv2.IMREAD_COLOR)
        h, w = img.shape[:2]
        x0, y0, x1, y1 = b["box"]
        # a margin around it: the box is approximate and must not cut off a file or rank
        mx, my = 0.06 * (x1 - x0), 0.06 * (y1 - y0)
        crop = img[int(max(0, y0 - my) * h / 1000):int(min(1000, y1 + my) * h / 1000),
                   int(max(0, x0 - mx) * w / 1000):int(min(1000, x1 + mx) * w / 1000)]
        answer = None
        try:
            side = max(crop.shape[:2])
            if side < 900:
                crop = cv2.resize(crop, None, fx=900 / side, fy=900 / side, interpolation=cv2.INTER_CUBIC)
            data = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 90])[1].tobytes()
            cached = cache / f"{hashlib.sha256(data).hexdigest()}.json"
            if cached.exists():
                answer = json.loads(cached.read_text(encoding="utf-8"))
            else:
                with tempfile.TemporaryDirectory(prefix="bookscan-board-") as tmp:
                    path = Path(tmp) / "diagram.jpg"
                    path.write_bytes(data)
                    answer = ask(path)
                part = cached.with_suffix(".part")
                part.write_text(json.dumps(answer), encoding="utf-8")
                part.replace(cached)
        except Exception as e:
            log(f"  diagram on page {n}: no second look ({str(e)[:120]})")
        settle(b, answer)
        done[0] += 1
        log(f"  Claude checking diagram {done[0]}/{len(todo)}")

    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(one, todo))
    boards = [b for _, b in todo if b.get("is_board")]
    return {"boards": len(boards), "check": sum(1 for b in boards if b.get("check"))}


# ------------------------------------------------------------------ against the text of a PDF

def _squares(text: str) -> Counter:
    """The squares moved to. Only those are compared: a PDF often has its piece symbols as odd characters."""
    return Counter(re.findall(r"[a-h][1-8](?!\d)", text))


def compare_moves(page: dict, text: str) -> str | None:
    """What is different between the moves read on a page and the characters in the PDF, if anything."""
    parts = []
    for b in page.get("blocks", []):
        parts += [b.get("text", "")] + [it.get("text", "") for it in b.get("items", [])]
        parts += [str(c) for row in b.get("header", []) + b.get("rows", []) + b.get("entries", []) for c in row]
    read, printed = _squares("\n".join(parts)), _squares(text)
    extra, missed = read - printed, printed - read
    if extra.total() > 0.3 * read.total():
        return None  # the PDF's characters are not what is printed: nothing to compare with
    names = lambda c: ", ".join(f"{sq} (x{n})" if n > 1 else sq for sq, n in sorted(c.items())[:6]) + (" and more" if len(c) > 6 else "")
    if extra:
        return f"read a move to {names(extra)}, which the PDF's own text does not have" + \
            (f"; it has {names(missed)} instead" if missed else "")
    if missed.total() > max(5, 0.1 * printed.total()):  # a few can be labels inside a diagram
        return f"{missed.total()} moves in the PDF's own text were not read: to {names(missed)}"
    return None


# ------------------------------------------------------------------ the book for Chess Books

def segments(text: str) -> list[dict]:
    """Inline *italic* and **bold** -> [{"text", "bold"}]: bold is how books mark the main line."""
    segs = []
    for i, part in enumerate(re.split(r"\*\*(.+?)\*\*", text, flags=re.S)):
        part = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"\1", part, flags=re.S)
        if part:
            segs.append({"text": part, "bold": bool(i % 2)})
    return segs


_MOVE = r"(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN♔-♟]\s?[a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8])(?:=[QRBN])?[+#]?[!?]*"


def continues(before: str, after: str) -> bool:
    """Is `after` the rest of a paragraph cut by the end of a column or page? True for a sentence
    that runs on, and for a move cut off from its number ("14.Nf3" / "Nc6 15.Bb5")."""
    a, b = re.sub(r"\*+", "", before).rstrip(), re.sub(r"\*+", "", after).lstrip()
    if not a or not b:
        return False
    if re.match(_MOVE + r"(?!\w)", b):
        # only Black's answer to a numbered move, or the move of a bare number: "Rd1 was better"
        # after a finished "14.Nf3 Nc6" is a new paragraph
        return bool(re.search(rf"\d\.\s?(?:{_MOVE})?$|\d\s?(?:\.\.\.|…)$", a))
    return a[-1] not in ".!?:;)\"”’" and b[0].islower()


def lesson(spec: dict, title: str) -> dict:
    """The book as a flat list of headings, paragraphs and diagrams."""
    blocks: list[dict] = []
    heads = {"title": "h1", "display": "h1", "heading": "h2", "subheading": "h3", "minor": "h3"}
    raw: list[str] = []         # the marked-up text of each block, for joining paragraphs
    last_p = None               # the paragraph the next text block may carry on

    def add(t, text, page, key):
        nonlocal last_p
        blocks.append({"t": t, "page": page, "key": key})
        raw.append(text)
        last_p = len(blocks) - 1 if t == "p" else None

    for pg in spec["pages"]:
        page = int(pg["page"])
        for bi, b in enumerate(pg.get("blocks", [])):
            t = b.get("type")
            key = f"{page}-{bi}"
            if t == "text":
                for k, it in enumerate(b.get("items", [])):
                    kind, text = it.get("type", "p"), str(it.get("text", "")).strip()
                    if not text:
                        continue
                    if k == 0 and kind == "p" and last_p is not None and continues(raw[last_p], text):
                        hyphen = re.search(r"[a-z]-$", raw[last_p])
                        raw[last_p] = raw[last_p][:-1] + text if hyphen else f"{raw[last_p]} {text}"
                        continue
                    add(heads.get(kind, "p"), text, page, f"{key}-{k}")
                    if kind != "p":
                        last_p = None
            elif t == "figure" and not b.get("full") and b.get("src"):
                # a diagram between two halves of a paragraph doesn't end the paragraph
                fig = {"t": "diagram" if b.get("fen") else "img", "page": page, "key": key, "src": b["src"]}
                if b.get("fen"):
                    fig["fen"] = b["fen"]
                for f in ("flipped", "check"):
                    if b.get(f):
                        fig[f] = b[f]
                blocks.append(fig)
                raw.append("Diagram" if b.get("fen") else "")
            elif t == "table":
                for k, row in enumerate(b.get("header", []) + b.get("rows", [])):
                    add("p", "   ".join(str(c) for c in row if str(c).strip()), page, f"{key}-{k}")
                last_p = None
    for b, text in zip(blocks, raw):
        segs = segments(text)
        if b["t"][0] == "h":  # headings such as "A) 7.Be3" are printed bold
            segs = [{"text": "".join(s["text"] for s in segs), "bold": True}]
        b["segs"] = segs
    blocks = [b for b in blocks if b["segs"] or b.get("src")]
    version = hashlib.sha256(json.dumps(blocks, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]
    return {"version": version, "title": title, "blocks": blocks}


FIGURINES = str.maketrans({**dict(zip("♔♕♖♗♘♙♚♛♜♝♞♟", "KQRBN\0KQRBN\0")), "…": "...", "×": "x",
                           **dict.fromkeys("\u00a0\u2009\u202f\u2002\u2003", " "), **dict.fromkeys("–−‐‑", "-"),
                           **dict.fromkeys("\u00ad\u200b\ufeff", "\0")})


def normalize(text: str) -> str:
    """Moves written the way Chess Books looks for them (the same as normalize() in its parser.js)."""
    text = re.sub(r"\s+", " ", text).translate(FIGURINES).replace("\0", "")
    text = re.sub(r"(^|[\s(.\d])([KQRBN]) (?=x?[a-h][1-8])", r"\1\2", text)
    return re.sub(r"\b0-0\b", "O-O", re.sub(r"\b0-0-0\b", "O-O-O", text))


def styled(segs: list[dict]) -> tuple[str, list[list[int]]]:
    """[{"text", "bold"}] -> the text and its bold ranges. They count as JavaScript does, in UTF-16 units."""
    size = lambda s: len(s.encode("utf-16-le")) // 2
    text, bold = "", []
    for s in segs:
        part = normalize(s["text"])
        if s["bold"] and part.strip():
            start = size(text)
            end = start + size(part)
            if bold and bold[-1][1] >= size(text.rstrip()):
                start = bold.pop()[0]  # only a space between two bold parts: one range
            bold.append([start, end])
        text += part
    lead, text = size(text) - size(text.lstrip()), text.strip()
    bold = [[max(0, a - lead), min(size(text), b - lead)] for a, b in bold]
    return text, [r for r in bold if r[1] > r[0]]


def write_book(spec: dict, title: str, base_dir: Path, path: Path) -> Path:
    """The .zip that Chess Books opens: its own library format (js/library.js there), with this one book.

    manifest.json              the book's title and where its parts are
    books/<id>/blocks.json     text, bold ranges and positions
    books/<id>/img/...         the diagrams and pictures, as photographed

    The id comes from the title, so a book that is digitized again replaces the earlier copy in Chess Books
    and keeps its training record."""
    book = lesson(spec, title)
    name = title.strip().casefold()
    if name in ("", "book", "new book"):  # not a name of its own: two such books must not replace each other
        name = book["version"]
    bid = "scan-" + hashlib.sha256(name.encode("utf-8")).hexdigest()[:16]
    folder, blocks = f"books/{bid}/", []
    part = path.with_suffix(".part")
    with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
        for b in book["blocks"]:
            out = {"t": b["t"], "text": "", "bold": [], "page": b["page"], "key": b["key"]}
            if b.get("src"):
                out.update({k: b[k] for k in ("fen", "flipped", "check") if b.get(k)}, scanned=True,
                           text="Diagram" if b.get("fen") else "")
                picture = Path(base_dir) / b["src"]
                if picture.exists():
                    out["img"] = f"{folder}img/{len(blocks) + 1}{picture.suffix.lower()}"
                    z.write(picture, out["img"], zipfile.ZIP_STORED)
            else:
                out["text"], out["bold"] = styled(b["segs"])
                if not out["text"]:
                    continue
            blocks.append(out)
        z.writestr(folder + "blocks.json", json.dumps(blocks, ensure_ascii=False))
        z.writestr("manifest.json", json.dumps({
            "format": "chess-book-lessons-library", "version": 2, "shelf": None, "repertoires": [], "training": [],
            "books": [{"id": bid, "title": title, "author": "", "kind": "scan", "version": book["version"],
                       "settings": {"lang": "", "custom": {}, "overrides": {}}, "added": int(time.time() * 1000),
                       "blockCount": len(blocks), "files": {"blocks": folder + "blocks.json"}}]}, ensure_ascii=False))
    part.replace(path)
    return path
