"""Rebuilt pages: a real digital copy that looks like the printed book.

Instead of the page photo with hidden text, every page is redrawn on clean paper:
  * each line of text is typeset as real text, at its place, size and colour,
    bold where the print is bold,
  * pictures, maps and tables are cut out of the cleaned page and placed where they were,
  * coloured boxes behind text (sidebars, callouts) are redrawn as flat colour.

The layout is kept in digital/layout.json (one entry per page) so misread words can be
corrected and the PDF rebuilt without reading the photos again.
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np

from .extract_basic import Line, find_figures, page_blocks

FONT_DIR = Path(__file__).with_name("fonts")
# Open fonts (SIL OFL) close to a classic printed rulebook: EB Garamond for text,
# Cinzel (Roman capitals, lowercase as small capitals) for display headings.
FONTS = {
    "body": "EBGaramond-Regular.ttf", "body-b": "EBGaramond-Bold.ttf",
    "body-i": "EBGaramond-Italic.ttf", "body-bi": "EBGaramond-BoldItalic.ttf",
    "display": "Cinzel-SemiBold.ttf",
}


def _line_style(img: np.ndarray, gray: np.ndarray, box) -> dict:
    """Colour and weight of the ink in one line of text."""
    x0, y0, x1, y1 = box
    g = gray[y0:y1, x0:x1]
    if g.size == 0:
        return {"color": [0, 0, 0], "bold": False, "stroke": 0.0, "ink": 0.0, "baseline": int(y1), "xheight": 0, "italic": False}
    thr = min(150, int(np.percentile(g, 20)) + 40)
    ink = g < thr
    if ink.sum() < 5:
        return {"color": [0, 0, 0], "bold": False, "stroke": 0.0, "ink": 0.0, "baseline": int(y1), "xheight": 0, "italic": False}
    px = img[y0:y1, x0:x1][ink] if img.ndim == 3 else np.repeat(g[ink][:, None], 3, 1)
    b, gg, r = np.median(px, axis=0)
    # Print colours come out lighter in photos: darken towards the real ink.
    col = np.array([r, gg, b], np.float32)
    col = np.clip((col - col.min() * 0.6) * 1.0, 0, 255) if col.max() - col.min() > 40 else np.zeros(3)
    # Stroke thickness relative to the line height says bold or not.
    dist = cv2.distanceTransform(ink.astype(np.uint8), cv2.DIST_L2, 3)
    stroke = float(np.percentile(dist[ink], 90)) * 2 / max(1, y1 - y0)
    # Baseline: the lowest row where most letters still have ink (descenders are few).
    prof = ink.sum(1).astype(np.float32)
    rows_ok = np.nonzero(prof >= 0.35 * prof.max())[0]
    baseline = y0 + int(rows_ok.max()) + 1 if rows_ok.size else y1
    xheight_top = y0 + int(rows_ok.min()) if rows_ok.size else y0
    return {"color": [int(c) for c in col], "bold": False, "stroke": stroke, "ink": float(ink.mean()),
            "baseline": int(baseline), "xheight": int(baseline - xheight_top), "italic": _is_italic(ink)}


def _is_italic(ink: np.ndarray) -> bool:
    """Slanted letters: shearing them upright makes the vertical strokes line up."""
    h, w = ink.shape
    if h < 8 or w < 4 * h:
        return False
    m = ink.astype(np.float32)

    def sharp(k: float) -> float:
        M = np.float32([[1, k, -k * h / 2], [0, 1, 0]])
        sh = cv2.warpAffine(m, M, (w, h))
        col = sh.sum(0)
        return float((col ** 2).sum())

    upright, slanted = sharp(0.0), max(sharp(0.2), sharp(0.27))
    return slanted > upright * 1.12


def _line_conf(words: list[dict], box) -> float:
    """How sure the reading is: the lowest word confidence in the line (0-100)."""
    cs = [r["conf"] for r in words if r["text"].strip()
          and box[0] <= r["left"] + r["width"] / 2 <= box[2] and box[1] <= r["top"] + r["height"] / 2 <= box[3]]
    return float(min(cs)) if cs else 0.0


def _panels(img: np.ndarray, figures) -> list[dict]:
    """Large flat coloured areas behind text (a yellow rules box...)."""
    if img.ndim != 3:
        return []
    h, w = img.shape[:2]
    s = 400 / w
    small = cv2.resize(img, (400, int(h * s)), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    col = ((hsv[:, :, 1] > 45) & (hsv[:, :, 2] > 150)).astype(np.uint8)
    col = cv2.morphologyEx(col, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(col)
    out = []
    for i in range(1, n):
        x, y, bw, bh, area = st[i]
        if area < 0.01 * col.size or area < 0.6 * bw * bh:
            continue  # small, or not a filled rectangle
        box = [int(x / s), int(y / s), int((x + bw) / s), int((y + bh) / s)]
        if any(_overlap(box, f) > 0.5 for f in figures):
            continue
        b, g, r = np.median(small[lab == i], axis=0)
        out.append({"box": box, "color": [int(r), int(g), int(b)]})
    return out


def _overlap(a, b) -> float:
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    area = max(1, (a[2] - a[0]) * (a[3] - a[1]))
    return ix * iy / area


def page_layout(img: np.ndarray, rows: list[dict], images_dir: Path, page_no: int) -> dict:
    """Everything needed to redraw one page."""
    h, w = img.shape[:2]
    gray = img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    words = [r for r in rows if r["level"] == 5]
    figures = find_figures(img, words)
    blocks = page_blocks(img, rows, figures)
    lines: list[dict] = []
    pid = 0
    for b in blocks:
        for para in b.paragraphs:
            pid += 1
            for ln in para:
                ln: Line
                st = _line_style(img, gray, ln.box)
                lines.append({"text": ln.text, "box": list(map(int, ln.box)), "height": float(ln.height),
                              "para": pid, "conf": _line_conf(words, ln.box), **st})
    if lines:
        strokes = [ln["stroke"] for ln in lines if ln["text"].strip() and ln["stroke"] > 0]
        normal = float(np.median(strokes)) if strokes else 0.1
        for ln in lines:
            ln["bold"] = ln.pop("stroke") > normal * 1.45
        # One type size per paragraph from the x-height (stable whatever letters a line has),
        # then snap similar sizes on the page together so body text is even.
        xs = sorted(ln["xheight"] for ln in lines if ln["xheight"] > 2)
        body_x = float(np.median(xs)) if xs else 10.0
        for ln in lines:
            letters = [c for c in ln["text"] if c.isalpha()]
            ln["caps"] = bool(letters) and all(c.isupper() for c in letters)
            # EB Garamond: x-height ~0.42 em, capitals ~0.65 em
            ln["size"] = max(ln["xheight"], 3) / (0.65 if ln["caps"] else 0.42)
        # A paragraph is set in one size: a short or odd line takes the paragraph's.
        by_para: dict[int, list[float]] = {}
        for ln in lines:
            by_para.setdefault(ln["para"], []).append(ln["size"])
        for ln in lines:
            ln["size"] = float(np.median(by_para[ln["para"]]))
        body_size = float(np.median([ln["size"] for ln in lines]))
        # Cross-check with the height of the words: an odd line (few letters, a stray mark)
        # can fool the x-height, never both measures at once.
        med_h = float(np.median([ln["height"] for ln in lines]))
        for ln in lines:
            r = ln["height"] / med_h
            if r < 1.25 and ln["size"] > body_size * 1.3 and not ln["caps"]:
                ln["size"] = body_size
        for ln in lines:
            if abs(ln["size"] / body_size - 1) < 0.2 and not ln["caps"]:
                ln["size"] = body_size
        sizes = sorted({round(ln["size"], 1) for ln in lines})
        groups: list[list[float]] = []
        for v in sizes:
            if groups and v <= groups[-1][0] * 1.12:
                groups[-1].append(v)
            else:
                groups.append([v])
        snap = {v: float(np.median(g)) for g in groups for v in g}
        for ln in lines:
            ln["size"] = snap[round(ln["size"], 1)]
            ln["display"] = ln["caps"] and len(ln["text"].strip()) >= 4 and ln["xheight"] > 1.15 * body_x
    _align_paragraphs(lines, w)
    images = []
    for i, f in enumerate(figures, 1):
        x0, y0, x1, y1 = f
        name = f"page{page_no:03d}_{i}.jpg"
        cv2.imencode(".jpg", img[y0:y1, x0:x1], [cv2.IMWRITE_JPEG_QUALITY, 88])[1].tofile(str(images_dir / name))
        images.append({"box": list(map(int, f)), "src": f"replica/{name}"})
    return {"page": page_no, "size": [w, h], "panels": _panels(img, figures), "images": images, "lines": lines}


def _align_paragraphs(lines: list[dict], page_w: int) -> None:
    """Line up the left and right edges of each paragraph (a photo leaves them ragged
    and drifting); a first-line indent and a short last line are kept."""
    tol = 0.035 * page_w
    paras: dict[int, list[dict]] = {}
    for ln in lines:
        paras.setdefault(ln["para"], []).append(ln)
    for ls in paras.values():
        if len(ls) < 2:
            continue
        rest = ls[1:]
        left = float(np.median([ln["box"][0] for ln in rest]))
        right = float(np.median([ln["box"][2] for ln in ls[:-1]]))
        first_indent = ls[0]["box"][0] - ls[1]["box"][0]
        for i, ln in enumerate(ls):
            x0, y0, x1, y1 = ln["box"]
            target_l = left + (first_indent if i == 0 and first_indent > 0.25 * tol else 0)
            if abs(x0 - target_l) < tol:
                x0 = target_l
            if i < len(ls) - 1 and abs(x1 - right) < tol:
                x1 = right
            ln["box"] = [int(x0), y0, int(x1), y1]


def build_layout(pages: list[Path], ocr_rows: list[list[dict]], digital_dir: Path, log=print) -> Path:
    images_dir = digital_dir / "replica"
    images_dir.mkdir(parents=True, exist_ok=True)
    layout = []
    for i, (p, rows) in enumerate(zip(pages, ocr_rows), 1):
        log(f"  rebuilding page {i}/{len(pages)}")
        img = cv2.imdecode(np.fromfile(str(p), np.uint8), cv2.IMREAD_COLOR)
        layout.append(page_layout(img, rows, images_dir, i))
    out = digital_dir / "layout.json"
    out.write_text(json.dumps({"version": 1, "pages": layout}), encoding="utf-8")
    return out


def apply_corrections(digital_dir: Path, edits: list[dict]) -> int:
    """Proofreading: put corrected line texts into layout.json and book.md.
    edits: [{"page": 1, "line": 12, "text": "..."}]. Returns the number changed."""
    lj = digital_dir / "layout.json"
    data = json.loads(lj.read_text(encoding="utf-8"))
    md_path = digital_dir / "book.md"
    md = md_path.read_text(encoding="utf-8") if md_path.exists() else ""
    n = 0
    for e in edits:
        pg = data["pages"][int(e["page"]) - 1]
        ln = pg["lines"][int(e["line"])]
        new = str(e["text"]).strip()
        old = ln["text"].strip()
        if new == old:
            continue
        ln["text"], ln["conf"], ln["checked"] = new, 100.0, True
        if old and old in md:
            md = md.replace(old, new, 1)
        n += 1
    lj.write_text(json.dumps(data), encoding="utf-8")
    if md_path.exists():
        md_path.write_text(md, encoding="utf-8")
    return n


def render_pdf(layout_json: Path, out_pdf: Path, title: str, page_width_mm: float = 210.0) -> Path:
    """Typeset the rebuilt pages into a PDF with real text."""
    import pymupdf
    data = json.loads(layout_json.read_text(encoding="utf-8"))
    base = layout_json.parent
    doc = pymupdf.open()
    pw = page_width_mm / 25.4 * 72
    fonts: dict = {}
    for pg in data["pages"]:
        w, h = pg["size"]
        s = pw / w
        page = doc.new_page(width=pw, height=h * s)
        for p in pg.get("panels", []):
            x0, y0, x1, y1 = p["box"]
            page.draw_rect(pymupdf.Rect(x0 * s, y0 * s, x1 * s, y1 * s), color=None,
                           fill=[c / 255 for c in p["color"]], overlay=False)
        for im in pg.get("images", []):
            x0, y0, x1, y1 = im["box"]
            page.insert_image(pymupdf.Rect(x0 * s, y0 * s, x1 * s, y1 * s), filename=str(base / im["src"]))
        for ln in pg.get("lines", []):
            text = ln["text"].strip()
            if not text:
                continue
            x0, y0, x1, y1 = ln["box"]
            if ln.get("display"):
                key = "display"
            else:
                key = "body" + ("-" if ln.get("bold") or ln.get("italic") else "") + \
                      ("b" if ln.get("bold") else "") + ("i" if ln.get("italic") else "")
            font = fonts.setdefault(key, pymupdf.Font(fontfile=str(FONT_DIR / FONTS[key])))
            name = page.insert_font(fontname=key.replace("-", ""), fontbuffer=font.buffer) and key.replace("-", "")
            size = ln.get("size", (y1 - y0) / 1.15) * s
            if key == "display":
                size = (ln.get("xheight", y1 - y0) / 0.7) * s   # capitals: cap height ~0.7 em
            natural = font.text_length(text, fontsize=size)
            target = (x1 - x0) * s
            sx = target / natural if natural > 0 else 1.0
            sx = min(max(sx, 0.8), 1.25)  # far off (a misread word): keep the size, accept the gap
            baseline = pymupdf.Point(x0 * s, ln.get("baseline", y1) * s)
            page.insert_text(baseline, text, fontname=name, fontsize=size,
                             color=[c / 255 for c in ln.get("color", [0, 0, 0])],
                             morph=(baseline, pymupdf.Matrix(sx, 1)))
    doc.set_metadata({"title": title, "producer": "Bookscan", "creator": "Bookscan"})
    try:
        doc.subset_fonts()  # only the letters used: keeps the file small
    except Exception:
        pass
    doc.save(out_pdf, garbage=3, deflate=True)
    return out_pdf
