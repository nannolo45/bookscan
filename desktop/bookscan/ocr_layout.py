"""Page spec from the free OCR (Tesseract): the same clean, reflowed pages as Claude's
reading, with the words as Tesseract read them.

Works from Tesseract's lines rather than its blocks (on photos its blocks often cut a
column into pieces or mix two columns):
  1. running head and page number are taken off the top and bottom,
  2. lines that span the page (titles, epigraphs) split it into bands,
  3. within a band, lines are sorted into columns by where they start,
  4. lines are joined into paragraphs at the gaps between them,
  5. big lines become titles and headings; short lone lines become subheadings;
     columns of "words .... 12" lines become contents, "term 12, 34" lines an index.
"""
from __future__ import annotations

import multiprocessing
import os
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout
from concurrent.futures.process import BrokenProcessPool
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from .extract_basic import find_figures, find_table

TOC_LINE = re.compile(r"^(.*?[^\s.·…_])\s*[.·…_]{3,}\s*(\d{1,4})$")
INDEX_LINE = re.compile(r"^(\D.*?\S)\s+(\d{1,4}(?:\s*,\s*\d{1,4})*)$")
BULLET = re.compile(r"^\s*[•■▪●◦*·=-]\s+")
NUMS = re.compile(r"^\d{1,4}(?:\s*,\s*\d{1,4})*$")


@dataclass
class L:
    text: str
    x0: int
    y0: int
    x1: int
    y1: int
    h: float  # median word height

    @property
    def cx(self):
        return (self.x0 + self.x1) / 2


def _lines(rows: list[dict], figures) -> list[L]:
    by: dict[tuple, list[dict]] = {}
    for r in rows:
        if r["level"] == 5 and r["text"].strip() and r["conf"] > 0:
            cx, cy = r["left"] + r["width"] / 2, r["top"] + r["height"] / 2
            if any(f[0] <= cx <= f[2] and f[1] <= cy <= f[3] for f in figures):
                continue
            by.setdefault((r["block_num"], r["par_num"], r["line_num"]), []).append(r)
    out = []
    for ws in by.values():
        ws.sort(key=lambda r: r["left"])
        text = next((r["line_text"] for r in ws if r.get("line_text") is not None), None)
        text = text if text is not None else " ".join(r["text"] for r in ws)
        hs = sorted(r["height"] for r in ws)
        out.append(L(text.strip(), min(r["left"] for r in ws), min(r["top"] for r in ws),
                     max(r["left"] + r["width"] for r in ws), max(r["top"] + r["height"] for r in ws), hs[len(hs) // 2]))
    return [ln for ln in out if ln.text]


def _attach_numbers(lines: list[L], w: int = 0) -> list[L]:
    """Pieces of a line that Tesseract read as lines of their own (the page numbers of an
    index or contents, the second column of a small list) go back onto their line."""
    w = w or max((ln.x1 for ln in lines), default=1000)

    def starts_column(ln: L) -> bool:
        return sum(1 for o in lines if abs(o.x0 - ln.x0) < 0.02 * w) >= 4

    def fragment(ln: L) -> bool:
        return bool(NUMS.match(ln.text)) or (ln.x1 - ln.x0 < 0.18 * w and not starts_column(ln))

    frags = [ln for ln in lines if fragment(ln)]
    rest = [ln for ln in lines if not fragment(ln)]
    for n in sorted(frags, key=lambda ln: ln.x0):
        cands = [ln for ln in rest if ln.x1 < n.x0 + 5 and abs((ln.y0 + ln.y1) / 2 - (n.y0 + n.y1) / 2) < 0.6 * n.h
                 and n.x0 - ln.x1 < 0.3 * w]
        if cands:
            ln = max(cands, key=lambda c: c.x1)
            sep = " " if NUMS.match(n.text) else "\t"
            ln.text, ln.x1, ln.y0, ln.y1 = f"{ln.text}{sep}{n.text}", max(ln.x1, n.x1), min(ln.y0, n.y0), max(ln.y1, n.y1)
        else:
            rest.append(n)
    return rest


def _caps(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    return len(letters) >= 3 and all(c.isupper() for c in letters)


def _join(lines: list[L]) -> str:
    text = ""
    for ln in lines:
        t = ln.text.strip()
        if text.endswith("-") and t[:1].islower():
            text = text[:-1] + t
        else:
            text = (text + " " + t).strip()
    return re.sub(r"\s+", " ", text)


def _columns(lines: list[L], w: int) -> list[list[L]]:
    """Sort lines into columns: column left edges are where many full lines start; each
    line belongs to the column it starts in."""
    starts: list[list[int]] = []
    for x in sorted(ln.x0 for ln in lines if ln.x1 - ln.x0 > 0.22 * w):
        if starts and x - starts[-1][-1] < 0.05 * w:
            starts[-1].append(x)
        else:
            starts.append([x])
    edges = [min(g) for g in starts if len(g) >= 3] or [min(ln.x0 for ln in lines)]
    cols: list[list[L]] = [[] for _ in edges]
    for ln in lines:
        k = max([i for i, e in enumerate(edges) if e <= ln.x0 + 0.03 * w] or [0])
        cols[k].append(ln)
    return [sorted(c, key=lambda ln: ln.y0) for c in cols if c]


def _paragraphs(col: list[L], body_h: float) -> list[list[L]]:
    paras: list[list[L]] = []
    for ln in col:
        if paras:
            prev = paras[-1][-1]
            gap = ln.y0 - prev.y1
            same_size = abs(ln.h - prev.h) < 0.25 * max(ln.h, prev.h)
            if gap < 0.75 * max(body_h, prev.h) and same_size:
                paras[-1].append(ln)
                continue
        paras.append([ln])
    return paras


def _items(paras: list[list[L]], body_h: float) -> list[dict]:
    items = []
    for i, para in enumerate(paras):
        if all(BULLET.match(ln.text) for ln in para):
            items += [{"type": "li", "text": BULLET.sub("", ln.text)} for ln in para]
            continue
        t = _join(para).replace("\t", " ")
        ph = float(np.median([ln.h for ln in para]))
        short = len(para) <= 2 and len(t) < 70
        if short and ph > 1.45 * body_h:
            items.append({"type": "heading", "text": t.capitalize() if _caps(t) else t})
        elif short and not re.search(r"[.,;:]$", t) and (ph > 1.15 * body_h or (len(para) == 1 and len(t) < 40 and not re.search(r"[.,;:]$", t)
                                               and i + 1 < len(paras) and len(paras[i + 1]) > 1)):
            items.append({"type": "subheading", "text": t})
        else:
            items.append({"type": "p", "text": t})
    # A paragraph that Tesseract split mid-sentence continues in the next one.
    merged: list[dict] = []
    for it in items:
        if merged and it["type"] == "p" and merged[-1]["type"] == "p" and it["text"][:1].islower() \
                and not re.search(r"[.!?:]\W*$", merged[-1]["text"]):
            merged[-1]["text"] += " " + it["text"]
        else:
            merged.append(it)
    return merged


def _special(lines: list[L]) -> dict | None:
    texts = [ln.text.strip() for ln in lines]
    if len(texts) < 4:
        return None
    toc = [TOC_LINE.match(t) for t in texts]
    if sum(1 for m in toc if m) >= 0.6 * len(texts):
        body = np.median([ln.h for ln in lines])
        return {"type": "toc", "entries": [[1 if (_caps(m.group(1)) and ln.h >= 0.95 * body) else 2,
                                            m.group(1).strip(" ."), m.group(2)] for m, ln in zip(toc, lines) if m]}
    idx = [INDEX_LINE.match(t) for t in texts]
    if sum(1 for m in idx if m) >= 0.7 * len(texts) and np.median([len(t) for t in texts]) < 45:
        return {"type": "index", "entries": [[m.group(1), m.group(2)] for m in idx if m]}
    return None


def _norm(box, w, h):
    x0, y0, x1, y1 = box
    return [round(x0 * 1000 / w), round(y0 * 1000 / h), round(x1 * 1000 / w), round(y1 * 1000 / h)]


def _box(lines: list[L]):
    return (min(ln.x0 for ln in lines), min(ln.y0 for ln in lines), max(ln.x1 for ln in lines), max(ln.y1 for ln in lines))


def page_spec(img: np.ndarray, rows: list[dict], body_h: float, page_no: int) -> dict:
    h, w = img.shape[:2]
    words = [r for r in rows if r["level"] == 5]
    figures = find_figures(img, words)
    out: list[dict] = []
    for f in figures:
        table = find_table(img, f, words)
        if table:
            out.append({"type": "table", "box": _norm(f, w, h), "header": [table[0]], "rows": table[1:], "style": "plain"})
        else:
            out.append({"type": "figure", "box": _norm(f, w, h)})

    lines = _attach_numbers(_lines(rows, figures), w)
    if not lines:
        return {"page": page_no, "blocks": out}
    # running head and page number
    top = min(ln.y0 for ln in lines)
    keep = []
    for ln in lines:
        if ln.y1 < 0.075 * h and ln.y0 <= top + 5 and ln.h < 1.3 * body_h and len(ln.text) < 60:
            out.append({"type": "header", "box": _norm((ln.x0, ln.y0, ln.x1, ln.y1), w, h), "text": ln.text,
                        "align": "right" if ln.x0 > 0.45 * w else "left"})
        elif ln.y0 > 0.9 * h and re.fullmatch(r"[\divxlcIVXLC]{1,4}", ln.text):
            out.append({"type": "pagenum", "box": _norm((ln.x0, ln.y0, ln.x1, ln.y1), w, h), "text": ln.text})
        else:
            keep.append(ln)
    lines = keep

    # Captions: a short lone line just above or below a picture
    caps, rest = [], []
    for ln in lines:
        near = [f for f in figures if f[0] - 0.02 * w < ln.cx < f[2] + 0.02 * w and
                (0 <= f[1] - ln.y1 < 2.5 * body_h or 0 <= ln.y0 - f[3] < 2.5 * body_h)]
        alone = not any(o is not ln and abs(o.y0 - ln.y0) < 3 * body_h and o.x1 > ln.x0 - 0.05 * w and o.x0 < ln.x1 + 0.05 * w
                        for o in lines)
        (caps if near and alone and len(ln.text) < 60 else rest).append(ln)
    for ln in caps:
        out.append({"type": "text", "box": _norm((ln.x0, ln.y0, ln.x1, ln.y1), w, h),
                    "items": [{"type": "caption", "text": ln.text}]})
    lines = rest

    # Bands: spanning lines (wide or centred titles) cut the page; columns live inside a band.
    def spanning(ln: L) -> bool:
        wide = ln.x1 - ln.x0 > 0.62 * w
        centred_big = ln.h > 1.8 * body_h and abs(ln.cx - w / 2) < 0.12 * w
        centred = abs(ln.cx - w / 2) < 0.06 * w and ln.x0 > 0.15 * w and ln.x1 < 0.85 * w and ln.x1 - ln.x0 > 0.25 * w
        return wide or centred_big or centred

    lines.sort(key=lambda ln: ln.y0)
    bands: list[tuple[str, list[L]]] = []
    for ln in lines:
        kind = "span" if spanning(ln) else "cols"
        if bands and bands[-1][0] == kind and (kind == "cols" or ln.y0 - bands[-1][1][-1].y1 < 0.8 * body_h):
            bands[-1][1].append(ln)
        else:
            bands.append((kind, [ln]))

    n = 0
    for kind, bl in bands:
        if kind == "span":
            for para in _paragraphs(bl, body_h):
                t = _join(para)
                ph = float(np.median([ln.h for ln in para]))
                it = "title" if ph > 2.0 * body_h else ("heading" if ph > 1.45 * body_h else
                                                        ("quote" if ph < 1.0 * body_h and abs(_box(para)[0] + _box(para)[2] - w) < 0.15 * w else "p"))
                if it == "title" and _caps(t):
                    t = t.title()
                out.append({"type": "text", "box": _norm(_box(para), w, h), "items": [{"type": it, "text": t}]})
            continue
        chain_ids = []
        for col in _columns(bl, w):
            # a picture inside the column splits it into pieces
            pieces: list[list[L]] = [[]]
            for ln in col:
                if pieces[-1] and any(f[1] > pieces[-1][-1].y1 - 5 and f[3] < ln.y0 + 5 and
                                      min(f[2], ln.x1) - max(f[0], ln.x0) > 0.5 * (ln.x1 - ln.x0) for f in figures):
                    pieces.append([])
                pieces[-1].append(ln)
            for piece in pieces:
                if not piece:
                    continue
                special = _special(piece)
                if special:
                    special["box"] = _norm(_box(piece), w, h)
                    out.append(special)
                    continue
                items = _items(_paragraphs(piece, body_h), body_h)
                if not items:
                    continue
                n += 1
                blk = {"type": "text", "id": f"c{n}", "box": _norm(_box(piece), w, h), "items": items}
                out.append(blk)
                if len(piece) >= 3:
                    chain_ids.append(blk)
        # columns side by side in a band are one story, left to right
        for a, b in zip(chain_ids, chain_ids[1:]):
            a["next"] = b["id"]
    return {"page": page_no, "blocks": out}


def _spec_from_file(path: str, rows: list[dict], body_h: float, page_no: int) -> dict:
    img = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return {"page": page_no, "blocks": []}
    return page_spec(img, rows, body_h, page_no)


def _isolate() -> bool:
    """On the Linux server each page is laid out in a helper process, so one page that crashes
    the layout or eats all the memory costs only that page, not the whole server."""
    return sys.platform.startswith("linux") and bool(os.environ.get("BOOKSCAN_DATA")) \
        and os.environ.get("BOOKSCAN_ISOLATE", "1") != "0"


class _Isolated:
    def __init__(self):
        self.ex = None

    def run(self, path: Path, rows, body_h: float, page_no: int, log=print, timeout: int = 180, report=None) -> dict:
        if not _isolate():
            return _spec_from_file(str(path), rows, body_h, page_no)
        if self.ex is None:
            self.ex = ProcessPoolExecutor(1, mp_context=multiprocessing.get_context("fork"))
        try:
            return self.ex.submit(_spec_from_file, str(path), rows, body_h, page_no).result(timeout=timeout)
        except (BrokenProcessPool, FuturesTimeout, MemoryError) as e:
            log(f"  page {page_no}: layout failed ({type(e).__name__}); this page keeps plain text only")
            if report:
                report.add("layout", page_no, type(e).__name__)
            self.close(kill=True)
            return plain_page(rows, page_no)

    def close(self, kill: bool = False):
        if self.ex is not None:
            if kill:
                for p in list(getattr(self.ex, "_processes", {}).values()):
                    p.kill()
            self.ex.shutdown(wait=False, cancel_futures=True)
            self.ex = None


def plain_page(rows: list[dict], page_no: int) -> dict:
    """Just the words, paragraph by paragraph: for a page whose layout could not be worked out."""
    paras: dict[tuple, list[str]] = {}
    for r in rows:
        if r["level"] == 5 and r["text"].strip():
            paras.setdefault((r["block_num"], r["par_num"]), []).append(r["text"].strip())
    items = [{"type": "p", "text": " ".join(ws)} for ws in paras.values()]
    blocks = [{"type": "text", "box": [80, 80, 920, 920], "items": items}] if items else []
    return {"page": page_no, "blocks": blocks}


def body_height(ocr_rows: list[list[dict]]) -> float:
    hs = [r["height"] for rows in ocr_rows for r in rows
          if r["level"] == 5 and r["conf"] > 60 and len(r["text"].strip()) > 3]
    return float(np.median(hs)) if hs else 30.0


def safe_page_spec(path: Path, rows: list[dict], body_h: float, page_no: int, log=print, report=None) -> dict:
    iso = _Isolated()
    try:
        return iso.run(path, rows, body_h, page_no, log, report=report)
    finally:
        iso.close()


def book_spec(pages: list[Path], ocr_rows: list[list[dict]], log=print, report=None) -> dict:
    body_h = body_height(ocr_rows)
    out = []
    iso = _Isolated()
    try:
        for i, (p, rows) in enumerate(zip(pages, ocr_rows), 1):
            log(f"  laying out page {i}/{len(pages)}")
            out.append(iso.run(p, rows, body_h, i, log, report=report))
    finally:
        iso.close()
    return {"version": 2, "source": "OCR", "pages": out}
