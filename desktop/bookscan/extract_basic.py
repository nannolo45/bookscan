"""Built-in extraction engine: needs only Tesseract and OpenCV.

For each clean page image it
  * reads the text with Tesseract, keeping blocks, paragraphs and lines,
  * finds pictures, maps and diagrams (ink that is not text) and saves each
    as its own image file,
  * writes Markdown in reading order: headings, paragraphs and images.

Tables come out as images in this engine; the "docling" engine rebuilds them
as real tables.
"""
from __future__ import annotations

import csv
import io
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np


@dataclass
class Line:
    text: str
    box: tuple[int, int, int, int]  # x0, y0, x1, y1
    height: float


@dataclass
class Block:
    kind: str                      # "text" or "figure"
    box: tuple[int, int, int, int]
    paragraphs: list[list[Line]] = field(default_factory=list)
    image: str | None = None
    table: list[list[str]] | None = None


def run_tesseract(image_path: Path, languages: str) -> list[dict]:
    from .tools import tesseract_cmd, tesseract_env
    flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}  # no console window
    out = subprocess.run(
        [tesseract_cmd(), str(image_path), "stdout", "-l", languages, "--psm", "3", "tsv"],
        check=True, capture_output=True, env=tesseract_env(), **flags,
    ).stdout.decode("utf-8", "replace")
    rows = list(csv.DictReader(io.StringIO(out), delimiter="\t", quoting=csv.QUOTE_NONE))
    for r in rows:
        for k in ("level", "block_num", "par_num", "line_num", "word_num", "left", "top", "width", "height"):
            r[k] = int(r[k])
        r["conf"] = float(r["conf"])
    return rows


def find_figures(img: np.ndarray, words: list[dict]) -> list[tuple[int, int, int, int]]:
    """Regions with ink that is not ordinary text: photos, maps, diagrams, tables."""
    h, w = img.shape[:2]
    gray = img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    ink = (gray < 200).astype(np.uint8)
    if img.ndim == 3:
        sat = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)[:, :, 1]
        ink |= (sat > 60).astype(np.uint8)
    # Remove confidently read words: what is left is graphics.
    for r in words:
        if r["conf"] > 60 and r["text"].strip():
            x, y, ww, hh = r["left"], r["top"], r["width"], r["height"]
            pad = max(2, hh // 5)
            ink[max(0, y - pad):y + hh + pad, max(0, x - pad):x + ww + pad] = 0
    k = max(5, w // 120)
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    merged = cv2.dilate(ink, np.ones((k, k), np.uint8), iterations=2)
    n, _, stats, _ = cv2.connectedComponentsWithStats(merged)
    boxes = []
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if bw * bh < 0.008 * w * h or min(bw, bh) < 0.04 * min(w, h):
            continue
        # Need a real amount of ink, not just a stray rule line.
        if ink[y:y + bh, x:x + bw].mean() < 0.02:
            continue
        boxes.append((x, y, x + bw, y + bh))
    return [b for b in _merge_boxes(boxes, gap=k * 2) if not _junk_figure(img, gray, b, words)]


def _junk_figure(img, gray, box, words) -> bool:
    """Things that look like pictures but are not: the table or the next page showing at an
    edge, a finger holding the book flat, or a patch of text the OCR found hard to read."""
    h, w = gray.shape
    x0, y0, x1, y1 = box
    bw, bh = x1 - x0, y1 - y0
    m = max(4, min(w, h) // 100)
    at_edge = x0 <= m or y0 <= m or x1 >= w - m or y1 >= h - m
    if at_edge and (bw * bh < 0.06 * w * h or max(bw / bh, bh / bw) > 6):
        return True
    # Mostly plain dark text on paper, all inside recognised words: it is text, not a picture.
    region = gray[y0:y1, x0:x1]
    dark = region < 140
    if img.ndim == 3:
        sat = cv2.cvtColor(img[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)[:, :, 1]
        if (sat > 60).mean() > 0.15:
            return False
    if dark.mean() > 0.35:
        return False  # solid artwork or photo
    covered = np.zeros_like(dark)
    for r in words:
        if r["conf"] >= 0 and r["text"].strip():
            wx, wy, ww, wh = r["left"] - x0, r["top"] - y0, r["width"], r["height"]
            covered[max(0, wy):max(0, wy + wh), max(0, wx):max(0, wx + ww)] = True
    return dark.sum() > 0 and (dark & covered).sum() / dark.sum() > 0.7


def _merge_boxes(boxes, gap):
    boxes = list(boxes)
    changed = True
    while changed:
        changed = False
        out = []
        while boxes:
            a = boxes.pop()
            for i, b in enumerate(boxes):
                if not (a[2] + gap < b[0] or b[2] + gap < a[0] or a[3] + gap < b[1] or b[3] + gap < a[1]):
                    boxes[i] = (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))
                    changed = True
                    break
            else:
                out.append(a)
        boxes = out
    return sorted(boxes, key=lambda b: (b[1], b[0]))


def _line_positions(mask: np.ndarray, axis: int, min_frac: float) -> list[int]:
    """Centres of long straight lines in a binary mask (axis 1 = horizontal lines)."""
    length = mask.shape[axis]
    prof = (mask > 0).sum(axis=axis)
    hits = np.where(prof >= min_frac * length)[0]
    groups: list[list[int]] = []
    for i in hits:
        if groups and i - groups[-1][-1] <= 3:
            groups[-1].append(int(i))
        else:
            groups.append([int(i)])
    return [int(sum(g) / len(g)) for g in groups]


def find_table(img: np.ndarray, region, words: list[dict]) -> list[list[str]] | None:
    """If the region is a ruled table (a grid of lines), read it into rows of cell texts."""
    x0, y0, x1, y1 = region
    crop = img[y0:y1, x0:x1]
    if crop.size == 0:
        return None
    gray = crop if crop.ndim == 2 else cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 25, 12)
    h, w = ink.shape
    horiz = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(20, w // 3), 1)))
    vert = cv2.morphologyEx(ink, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(15, h // 4))))
    ys = _line_positions(horiz, 1, 0.5)
    xs = _line_positions(vert, 0, 0.5)
    if len(ys) < 3 or len(xs) < 2:
        return None
    if len(xs) == 2 or xs[0] > 0.1 * w:  # outer frame only or no left border: still need column splits
        if len(xs) < 3:
            return None
    cells: dict[tuple[int, int], list[dict]] = {}
    for r in words:
        if not r["text"].strip() or r["conf"] < 0:
            continue
        cx = r["left"] + r["width"] / 2 - x0
        cy = r["top"] + r["height"] / 2 - y0
        ri = next((i for i in range(len(ys) - 1) if ys[i] <= cy < ys[i + 1]), None)
        ci = next((i for i in range(len(xs) - 1) if xs[i] <= cx < xs[i + 1]), None)
        if ri is not None and ci is not None:
            cells.setdefault((ri, ci), []).append(r)
    rows = []
    for ri in range(len(ys) - 1):
        row = []
        for ci in range(len(xs) - 1):
            ws = sorted(cells.get((ri, ci), []), key=lambda r: (r["top"] // 10, r["left"]))
            row.append(" ".join(r["text"] for r in ws))
        if any(row):
            rows.append(row)
    if len(rows) < 2 or sum(1 for row in rows for c in row if c) < 3:
        return None
    return rows


def table_markdown(rows: list[list[str]]) -> str:
    def cell(t):
        return t.replace("|", "\\|").strip() or " "
    lines = ["| " + " | ".join(cell(c) for c in rows[0]) + " |",
             "|" + "|".join("---" for _ in rows[0]) + "|"]
    lines += ["| " + " | ".join(cell(c) for c in r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def _inside(box, region, frac=0.6) -> bool:
    x0, y0, x1, y1 = box
    ix = max(0, min(x1, region[2]) - max(x0, region[0]))
    iy = max(0, min(y1, region[3]) - max(y0, region[1]))
    area = max(1, (x1 - x0) * (y1 - y0))
    return ix * iy / area >= frac


def page_blocks(img: np.ndarray, rows: list[dict], figures) -> list[Block]:
    """Group Tesseract words into blocks/paragraphs/lines, dropping words that
    sit inside a figure (labels on a map, numbers on a counter...)."""
    words = [r for r in rows if r["level"] == 5 and r["text"].strip() and r["conf"] > 0]
    by_line: dict[tuple, list[dict]] = {}
    for r in words:
        b = (r["left"], r["top"], r["left"] + r["width"], r["top"] + r["height"])
        if any(_inside(b, f) for f in figures):
            continue
        by_line.setdefault((r["block_num"], r["par_num"], r["line_num"]), []).append(r)

    blocks: dict[int, Block] = {}
    paras: dict[tuple, list[Line]] = {}
    for key in sorted(by_line):
        ws = sorted(by_line[key], key=lambda r: r["left"])
        x0 = min(r["left"] for r in ws); y0 = min(r["top"] for r in ws)
        x1 = max(r["left"] + r["width"] for r in ws); y1 = max(r["top"] + r["height"] for r in ws)
        hts = sorted(r["height"] for r in ws)
        # A corrected reading of the whole line (claude_reader) wins over the OCR words.
        text = next((r["line_text"] for r in ws if r.get("line_text") is not None), None)
        line = Line(text if text is not None else " ".join(r["text"] for r in ws), (x0, y0, x1, y1), hts[len(hts) // 2])
        paras.setdefault(key[:2], []).append(line)
    for (bn, pn), lines in paras.items():
        blk = blocks.setdefault(bn, Block("text", lines[0].box))
        blk.paragraphs.append(lines)
        for ln in lines:
            b = blk.box
            blk.box = (min(b[0], ln.box[0]), min(b[1], ln.box[1]), max(b[2], ln.box[2]), max(b[3], ln.box[3]))
    ordered = [blocks[k] for k in sorted(blocks)]

    # Put each figure just before the first text block below it in the same column.
    for f in figures:
        fig = Block("figure", f)
        pos = len(ordered)
        for i, b in enumerate(ordered):
            overlap_x = min(b.box[2], f[2]) - max(b.box[0], f[0]) > 0
            if overlap_x and b.box[1] >= f[1]:
                pos = i
                break
        ordered.insert(pos, fig)
    return ordered


def _join_lines(lines: list[Line]) -> str:
    text = ""
    for ln in lines:
        t = ln.text.strip()
        if text.endswith("-") and t[:1].islower():
            text = text[:-1] + t
        else:
            text = (text + " " + t).strip()
    return re.sub(r"\s+", " ", text)


def blocks_to_markdown(blocks: list[Block], body_height: float) -> str:
    out: list[str] = []
    for b in blocks:
        if b.kind == "figure":
            if b.table:
                # Tables are kept both ways; versions can show either or both.
                out.append(f"<!-- table -->\n\n![Table]({b.image})\n\n{table_markdown(b.table)}\n\n<!-- /table -->")
            else:
                out.append(f"![]({b.image})")
            continue
        for lines in b.paragraphs:
            text = _join_lines(lines)
            if not text:
                continue
            h = float(np.median([ln.height for ln in lines]))
            prev = out[-1] if out else ""
            if (text[:1].islower() and prev and not prev.startswith(("#", "!", "<", "|"))
                    and not re.search(r"[.!?:;]\W*$", prev)):
                # A sentence carried over to the next column or block: one paragraph.
                out[-1] = prev[:-1] + text if prev.endswith("-") else prev + " " + text
                continue
            heading_like = len(lines) <= 2 and len(text) < 120 and (text[:1].isupper() or text[:1].isdigit())
            if heading_like and h > 1.6 * body_height:
                out.append("## " + text)
            elif heading_like and h > 1.25 * body_height:
                out.append("### " + text)
            elif re.fullmatch(r"[\divxlcIVXLC]{1,4}", text):
                continue  # lone page number
            else:
                out.append(text)
    return "\n\n".join(out)


def extract_page(page_img: Path, languages: str, images_dir: Path, page_no: int, rows: list[dict] | None = None,
                 book_body: float | None = None) -> str:
    img = cv2.imdecode(np.fromfile(str(page_img), np.uint8), cv2.IMREAD_UNCHANGED)  # works with non-ASCII paths
    if img.ndim == 3 and img.shape[2] == 4:
        img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
    if rows is None:
        rows = run_tesseract(page_img, languages)
    words = [r for r in rows if r["level"] == 5]
    figures = find_figures(img, words)
    blocks = page_blocks(img, rows, figures)
    n = 0
    for b in blocks:
        if b.kind == "figure":
            n += 1
            b.table = find_table(img, b.box, words)
            x0, y0, x1, y1 = b.box
            pad = 6
            crop = img[max(0, y0 - pad):y1 + pad, max(0, x0 - pad):x1 + pad]
            name = f"p{page_no:03d}_{'table' if b.table else 'fig'}{n}.png"
            cv2.imencode(".png", crop)[1].tofile(str(images_dir / name))
            b.image = f"images/{name}"
    heights = [ln.height for b in blocks if b.kind == "text" for p in b.paragraphs for ln in p]
    body = float(np.median(heights)) if heights else 20.0
    if book_body:
        # Compare with the whole book's body text, so a page of small print (an index)
        # doesn't turn its slightly larger lines into headings.
        body = max(body, book_body)
    return blocks_to_markdown(blocks, body)


def extract_book(pages: list[Path], out_dir: Path, languages: str, log=print, ocr_rows=None) -> Path:
    images_dir = out_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    parts = []
    book_body = None
    if ocr_rows:
        hs = [r["height"] for rows in ocr_rows for r in rows
              if r["level"] == 5 and r["conf"] > 60 and len(r["text"].strip()) > 2]
        book_body = float(np.median(hs)) if hs else None
    for i, p in enumerate(pages, 1):
        log(f"  laying out page {i}/{len(pages)}")
        rows = ocr_rows[i - 1] if ocr_rows else None
        parts.append(f"<!-- page {i} -->\n\n" + extract_page(p, languages, images_dir, i, rows, book_body))
    md = out_dir / "book.md"
    md.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
    return md
