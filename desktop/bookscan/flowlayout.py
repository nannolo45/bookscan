"""Typeset one book page by flowing its content, instead of pinning each block where it sat
on the photo.

Claude's reading gives every block with a box. Pinning text into those boxes overlapped
blocks whose boxes overlap and cut text that didn't fit. Here the page keeps its place in
the book (same page breaks, so the index stays right) but its content is laid out again:

  * running head and page number go in the top and bottom margins;
  * the rest, in reading order, is cut into bands: a wide block (a title, a picture or table
    across the page) is a band of its own; narrow blocks next to each other share a band and
    flow through its columns, balanced;
  * one type size for the page, the book's size if everything fits, smaller only if needed.
    Text is never cut and never overlaps.
"""
from __future__ import annotations

import html
import re
from pathlib import Path

from .pagespec import (A4, FONT_DIR, THEME, _chains, _css, _draw_header, _draw_pagenum, _Fonts, _inline,
                       _items_html, plain)

MARGIN_X, MARGIN_TOP, MARGIN_BOTTOM = 42.0, 48.0, 46.0
GAP = 9.0          # between bands
COL_GAP = 16.0     # between columns
WIDE = 600         # a block wider than this (in thousandths of the page) spans the columns


def _lum(hexs: str) -> float:
    h = hexs.lstrip("#")
    try:
        r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        return 1.0
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def _box_union(blocks):
    xs0, ys0, xs1, ys1 = zip(*(b["box"] for b in blocks))
    return min(xs0), min(ys0), max(xs1), max(ys1)


def _units(pg: dict) -> tuple[list[dict], list[dict]]:
    """(margin blocks, flow units in reading order). A unit is one block, or a chain of text
    blocks that Claude linked as one flowing story."""
    margin, units, seen = [], [], set()
    chains = {id(ch[0]): ch for ch in _chains(pg.get("blocks", []))}
    in_chain = {id(b) for ch in chains.values() for b in ch[1:]}
    for b in pg.get("blocks", []):
        t = b.get("type")
        if t in ("header", "pagenum"):
            margin.append(b)
            continue
        if id(b) in in_chain or id(b) in seen:
            continue
        blocks = chains.get(id(b), [b])
        seen.update(id(x) for x in blocks)
        x0, y0, x1, y1 = _box_union(blocks)
        widest = max(bb["box"][2] - bb["box"][0] for bb in blocks)
        units.append({"blocks": blocks, "type": t, "wide": widest > WIDE, "box": (x0, y0, x1, y1)})
    return margin, units


def _bands(units: list[dict]) -> list[dict]:
    bands: list[dict] = []
    for u in units:
        if u["wide"] or not bands or bands[-1]["wide"]:
            bands.append({"wide": u["wide"], "units": [u]})
        else:
            bands[-1]["units"].append(u)
    for bd in bands:
        if bd["wide"]:
            bd["cols"] = 1
        else:
            # columns = distinct left edges among the band's blocks (two for most pages, three for the index)
            starts = sorted(b["box"][0] for u in bd["units"] for b in u["blocks"])
            cols = 1
            for a, b in zip(starts, starts[1:]):
                if b - a > 180:
                    cols += 1
            bd["cols"] = max(2, min(3, cols)) if len(starts) > 1 or starts[0] > 300 or bd["units"][0]["box"][2] < 700 else 1
    return bands


def _figure_html(b: dict, base_dir: Path, width_pt: float, frame_h: float, page) -> str:
    src = b.get("svg") or b.get("src")
    if not src or not (base_dir / src).exists():
        return ""
    ratio = None
    try:
        if src.endswith(".svg"):
            m = re.search(r'viewBox="[\d.\s-]*?\s([\d.]+)\s+([\d.]+)"', (base_dir / src).read_text(encoding="utf-8")[:2000])
            if m:
                ratio = float(m.group(2)) / float(m.group(1))
        else:
            from PIL import Image
            with Image.open(base_dir / src) as im:
                ratio = im.height / im.width
    except Exception:
        ratio = None
    x0, y0, x1, y1 = b["box"]
    ratio = ratio or max(0.2, (y1 - y0) * page[1] / max(1, (x1 - x0) * page[0]))
    # as wide as it was on the page (at most the column), and never taller than it was
    w = min(width_pt, (x1 - x0) / 1000 * page[0] * 1.05)
    h = w * ratio
    max_h = max((y1 - y0) / 1000 * page[1] * 1.1, 60.0)
    if h > max_h:
        h, w = max_h, max_h / ratio
    return (f'<p class="fig"><img src="{html.escape(src)}" style="width:{w:.1f}pt;height:{h:.1f}pt"/></p>')


def _table_html(b: dict, theme: dict) -> str:
    rows = []
    for row in b.get("header", []):
        rows.append('<tr class="h">' + "".join(f"<td>{_inline(c, theme)}</td>" for c in row) + "</tr>")
    for ri, row in enumerate(b.get("rows", [])):
        cls = "a" if (ri % 2 and b.get("style") == "banded") else "n"
        rows.append(f'<tr class="{cls}">' + "".join(
            f'<td class="{"first" if ci == 0 else "c"}">{_inline(str(c), theme).replace(chr(10), "<br/>")}</td>' for ci, c in enumerate(row)) + "</tr>")
    return '<table class="t">' + "".join(rows) + "</table>"


def _toc_html(b: dict, theme: dict) -> str:
    rows = []
    for lvl, title, pg in b.get("entries", []):
        cls = "t1" if str(lvl) == "1" else "t2"
        rows.append(f'<tr class="{cls}"><td class="tt">{_inline(str(title), theme)}</td><td class="tp">{html.escape(str(pg))}</td></tr>')
    return '<table class="toc">' + "".join(rows) + "</table>"


def _index_html(b: dict, theme: dict) -> str:
    rows = [f'<tr><td class="it">{_inline(str(t), theme)}</td><td class="ip">{html.escape(str(p))}</td></tr>'
            for t, p in b.get("entries", [])]
    return '<table class="idx">' + "".join(rows) + "</table>"


def _unit_html(u: dict, base_dir: Path, width_pt: float, frame_h: float, theme: dict, page) -> str:
    out = []
    for b in u["blocks"]:
        t = b.get("type")
        if t == "text":
            items = b.get("items", [])
            body = _items_html([it for it in items if it.get("type") not in ("title", "display")], theme)
            disp = "".join(
                f'<h1 class="{it["type"]}">{_inline(plain(it.get("text", "")), theme)}</h1>'
                for it in items if it.get("type") in ("title", "display"))
            content = disp + body
            bg = b.get("background")
            if bg:
                dark = _lum(bg) < 0.45
                cls = "box dark" if dark else "box"
                border = b.get("border", bg)
                content = (f'<div class="{cls}" style="background-color:{bg};border:0.8pt solid {border}">'
                           f"{content}</div>")
            out.append(content)
        elif t == "figure":
            out.append(_figure_html(b, base_dir, width_pt, frame_h, page))
        elif t == "table":
            if b.get("rows") or b.get("header"):
                out.append(_table_html(b, theme))
            elif b.get("src"):
                out.append(_figure_html(b, base_dir, width_pt, frame_h, page))
        elif t == "toc":
            out.append(_toc_html(b, theme))
        elif t == "index":
            out.append(_index_html(b, theme))
        elif t == "rule":
            out.append('<div class="rule"></div>')
    return "".join(out)


def _flow_css(theme: dict, size: float) -> str:
    return _css(theme, size) + f"""
h1 {{font-size: {size * 2.3:.2f}pt; margin: 0 0 0.25em 0;}}
h1.display {{font-family: Body; font-weight: bold; font-size: {size * 1.6:.2f}pt;}}
p.fig {{text-align: center; margin: 0.2em 0 0.6em 0;}}
div.box {{padding: 5pt 6pt 1pt 6pt; margin: 0.2em 0 0.8em 0;}}
div.box p {{margin-bottom: 0.5em;}}
div.dark * {{color: #ffffff;}}
div.dark h2, div.dark h3, div.dark h4 {{color: #f3d48a;}}
div.rule {{border-bottom: 1.2pt solid {theme["rule"]}; margin: 0.1em 8% 0.7em 8%;}}
table.t {{border-collapse: collapse; width: 100%; margin: 0.2em 0 0.8em 0;}}
table.t td {{padding: 1.5pt 3pt; text-align: center; font-size: {size * 0.92:.2f}pt;}}
table.t td.first {{text-align: left;}}
table.t tr.h td {{background-color: {theme["table_head"]}; color: #ffffff; font-weight: bold;}}
table.t tr.a td {{background-color: {theme["table_band"]};}}
table.toc, table.idx {{width: 100%; border-collapse: collapse;}}
td.tt {{padding: 1.2pt 0;}} td.tp {{text-align: right; padding-left: 6pt;}}
tr.t1 td {{font-weight: bold; color: {theme["accent"]}; padding-top: 4pt;}}
tr.t2 td.tt {{padding-left: 10pt;}}
td.it, td.ip {{font-size: {size * 0.88:.2f}pt; padding: 0.4pt 0;}}
td.ip {{text-align: right; padding-left: 4pt;}}
"""


class _Layout:
    def __init__(self, pg: dict, base_dir: Path, page, theme: dict, archive):
        self.pg, self.base_dir, self.page, self.theme, self.archive = pg, base_dir, page, theme, archive
        self.margin, units = _units(pg)
        self.bands = _bands(units)
        self.frame = (MARGIN_X, MARGIN_TOP, page[0] - MARGIN_X, page[1] - MARGIN_BOTTOM)

    def _cols(self, n: int, y0: float, h: float):
        import pymupdf
        x0, _, x1, _ = self.frame
        w = (x1 - x0 - COL_GAP * (n - 1)) / n
        return [pymupdf.Rect(x0 + i * (w + COL_GAP), y0, x0 + i * (w + COL_GAP) + w, y0 + h) for i in range(n)], w

    def _story(self, band, size, width):
        import pymupdf
        frame_h = self.frame[3] - self.frame[1]
        content = "".join(_unit_html(u, self.base_dir, width, frame_h, self.theme, self.page) for u in band["units"])
        return pymupdf.Story(content, user_css=_flow_css(self.theme, size), archive=self.archive)

    def _fits(self, band, size, y0, h) -> tuple[bool, float]:
        """Does the band fit in height h at this size? Returns (fits, height used)."""
        rects, w = self._cols(band["cols"], y0, h)
        story = self._story(band, size, w)
        used = 0.0
        more = True
        for r in rects:
            more, filled = story.place(r)
            used = max(used, filled[3] - y0)
            story.draw(None)
            if not more:
                break
        return not more, used

    def _height(self, band, size, limit) -> float | None:
        """Smallest band height that holds everything (balanced columns), or None."""
        y0 = self.frame[1]
        ok, used = self._fits(band, size, y0, limit)
        if not ok:
            return None
        if band["cols"] == 1:
            return used
        lo, hi = used / band["cols"] * 0.9, used
        for _ in range(9):
            mid = (lo + hi) / 2
            if self._fits(band, size, y0, mid)[0]:
                hi = mid
            else:
                lo = mid
        return hi + 1

    def plan(self, size: float):
        """Heights of all bands at this size, or None when the page doesn't fit."""
        total = self.frame[3] - self.frame[1]
        heights, left = [], total
        for band in self.bands:
            h = self._height(band, size, left)
            if h is None:
                return None
            heights.append(h)
            left -= h + GAP
            if left < -GAP:
                return None
        return heights

    def draw(self, device, size, heights):
        y = self.frame[1]
        for band, h in zip(self.bands, heights):
            rects, w = self._cols(band["cols"], y, h)
            story = self._story(band, size, w)
            for r in rects:
                more, _ = story.place(r)
                story.draw(device)
                if not more:
                    break
            y += h + GAP


def render_page(pg: dict, base_dir: str, page, theme: dict, body: float) -> bytes:
    """One page as a one-page PDF."""
    import pymupdf
    base_dir = Path(base_dir)
    theme = {**THEME, **(theme or {})}
    archive = pymupdf.Archive(str(FONT_DIR))
    archive.add(str(base_dir))
    lay = _Layout(pg, base_dir, page, theme, archive)

    full = [b for b in pg.get("blocks", []) if b.get("type") == "figure" and (b.get("full") or (
        b["box"][2] - b["box"][0] > 950 and b["box"][3] - b["box"][1] > 950))]
    doc = pymupdf.open()
    if full and (full[0].get("svg") or full[0].get("src")):  # a cover or a full-page picture
        p = doc.new_page(width=page[0], height=page[1])
        src = base_dir / (full[0].get("svg") or full[0]["src"])
        if src.exists():
            p.insert_image(p.rect, filename=str(src), keep_proportion=False)
        return _finish(doc)

    # the largest size up to the book's that fits the page
    size, heights = body, lay.plan(body)
    if heights is None:
        lo, hi = body * 0.45, body
        for _ in range(7):
            mid = (lo + hi) / 2
            if lay.plan(mid) is not None:
                lo = mid
            else:
                hi = mid
        size = lo
        heights = lay.plan(size)
        if heights is None:  # still too much: keep everything, let the last band run long
            heights = [lay.frame[3] - lay.frame[1]] * len(lay.bands)
    buf = __import__("io").BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    dev = writer.begin_page(pymupdf.Rect(0, 0, *page))
    lay.draw(dev, size, heights)
    writer.end_page()
    writer.close()
    flow = pymupdf.open("pdf", buf.getvalue())
    p = doc.new_page(width=page[0], height=page[1])
    p.show_pdf_page(p.rect, flow, 0)
    fonts = _Fonts(theme)

    class _G:  # margin blocks keep their own spot on the page
        def __init__(s):
            s.w, s.h = page

        def rect(s, box):
            x0, y0, x1, y1 = box
            return pymupdf.Rect(x0 * s.w / 1000, y0 * s.h / 1000, x1 * s.w / 1000, y1 * s.h / 1000)
    g = _G()
    for b in lay.margin:
        bb = dict(b)
        x0, y0, x1, y1 = bb["box"]
        if bb["type"] == "header":
            bb["box"] = [max(x0, MARGIN_X / page[0] * 1000), 22, min(x1, 1000 - MARGIN_X / page[0] * 1000), 44]
            _draw_header(p, fonts, bb, g, theme, body)
        else:
            bb["box"] = [x0, 960, x1, 980]
            _draw_pagenum(p, fonts, bb, g, theme, body)
    return _finish(doc)


def _finish(doc) -> bytes:
    # fonts are kept whole here: the book is put together from the pages and then each font
    # is stored once, cut down to the letters the whole book uses (render_pdf)
    return doc.tobytes(garbage=3, deflate=True)
