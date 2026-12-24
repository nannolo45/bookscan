"""Rebuilt book from a page description ("page spec").

A page spec says what is on each page and roughly where, in coordinates from 0 to 1000
across and down the page photo:

    {"version": 2, "pages": [{"page": 7, "blocks": [
        {"type": "header",  "box": [60, 5, 330, 25], "text": "L'ART DE LA GUERRE", "align": "left"},
        {"type": "text",    "box": [300, 42, 800, 102], "items": [{"type": "title", "text": "Overview"}]},
        {"type": "rule",    "box": [60, 112, 960, 120]},
        {"type": "text",    "box": [55, 205, 485, 950], "next": "c2", "items": [
             {"type": "p", "text": "*L'Art de la Guerre* first appeared in 2008. ..."}]},
        {"type": "text",    "id": "c2", "box": [520, 205, 960, 790], "items": [...]},
        {"type": "figure",  "box": [610, 760, 960, 975]},
        {"type": "toc",     "box": [...], "entries": [[1, "OVERVIEW", "5"], [2, "Scales", "6"]]},
        {"type": "index",   "box": [...], "entries": [["Ambush", "77"]]},
        {"type": "table",   "box": [...], "header": [[...]], "rows": [[...]], "spans": [[0, 1, 2]]},
        {"type": "pagenum", "box": [420, 982, 520, 1000], "text": "5"}]}]}

Text items: title, heading, subheading, minor, p, quote, caption, li ("left\\tright"),
lines (kept line breaks), display (one big line). Inline *italic* and **bold**.

The spec can come from Claude reading the photos (claude_reader / the Claude app),
or from the free OCR (spec_from_ocr). Either way the page is typeset the same way:
real text that flows through its column boxes at one type size for the whole book,
headings and colours in the book's style, pictures cut out of the page photo.
"""
from __future__ import annotations

import html
import io
import json
import re
from pathlib import Path

import cv2
import numpy as np

FONT_DIR = Path(__file__).with_name("fonts")

THEME = {
    "body": "texgyrepagella", "display": "Cinzel-SemiBold.ttf",
    "accent": "#6e1d1d", "text": "#1a1a1a", "muted": "#555555",
    "rule": "#6e3a3a", "table_head": "#2c1b14", "table_band": "#dcb862",
}
A4 = (595.28, 841.89)


# ---------- inline markup ----------

def _inline(text: str, theme: dict) -> str:
    """*italic*, **bold** -> HTML; a bold web address takes the accent colour like in print."""
    out = html.escape(text, quote=False)
    out = re.sub(r"\*\*(.+?)\*\*", lambda m: (
        f'<b style="color:{theme["accent"]}">{m.group(1)}</b>' if re.match(r"(www\.|https?:)", m.group(1))
        else f"<b>{m.group(1)}</b>"), out)
    out = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", out)
    return out.replace("\n", "<br/>")


def plain(text: str) -> str:
    return re.sub(r"\*\*?(.+?)\*\*?", r"\1", text or "")


def _css(theme: dict, size: float) -> str:
    b = theme["body"]
    return f"""
@font-face {{font-family: Body; src: url({b}-regular.otf);}}
@font-face {{font-family: Body; src: url({b}-bold.otf); font-weight: bold;}}
@font-face {{font-family: Body; src: url({b}-italic.otf); font-style: italic;}}
@font-face {{font-family: Body; src: url({b}-bolditalic.otf); font-weight: bold; font-style: italic;}}
@font-face {{font-family: Display; src: url({theme["display"]});}}
* {{font-family: Body; font-size: {size:.2f}pt; color: {theme["text"]}; line-height: 1.22;}}
p {{margin: 0 0 1.0em 0; text-align: justify;}}
p.left {{text-align: left;}} p.center {{text-align: center;}} p.right {{text-align: right;}}
p.lines {{text-align: left;}}
p.quote {{text-align: center; font-size: {size * 0.92:.2f}pt;}}
p.caption {{text-align: right; font-size: {size * 0.92:.2f}pt; margin: 0;}}
h1 {{font-family: Display; font-weight: normal; color: {theme["accent"]}; text-align: center;}}
h2 {{font-variant: small-caps; font-weight: bold; color: {theme["accent"]}; font-size: {size * 1.65:.2f}pt;
     margin: 0.3em 0 0.4em 0;}}
h3 {{font-weight: bold; color: {theme["accent"]}; font-size: {size * 1.22:.2f}pt; margin: 0.3em 0 0.4em 0;}}
h4 {{font-weight: bold; font-size: {size:.2f}pt; margin: 0 0 0.5em 0;}}
table.li {{margin: 0 0 0.3em 0;}}
td.dot {{width: 1.4em;}}
"""


def _items_html(items: list[dict], theme: dict, breaks=frozenset(), base: int = 0) -> str:
    """breaks: numbers of headings that must start a new column (not left alone at the
    bottom of the one before)."""
    parts = []
    lis: list[str] = []

    def flush():
        if lis:
            parts.append('<table class="li">' + "".join(lis) + "</table><p></p>")
            lis.clear()

    for k, it in enumerate(items, base):
        t, text = it.get("type", "p"), it.get("text", "")
        hb = f' id="h{k}"' + (' style="page-break-before: always"' if k in breaks else "")
        if t == "li":
            left, _, right = text.partition("\t")
            lis.append(f'<tr><td class="dot">&#9642;</td><td>{_inline(left, theme)}</td>'
                       f'<td>&#160;&#160;&#160;{_inline(right, theme)}</td></tr>')
            continue
        flush()
        if t == "heading":
            parts.append(f"<h2{hb}>{_inline(text, theme)}</h2>")
        elif t == "subheading":
            parts.append(f"<h3{hb}>{_inline(text, theme)}</h3>")
        elif t == "minor":
            parts.append(f"<h4{hb}>{_inline(text, theme)}</h4>")
        elif t in ("quote", "caption", "lines"):
            parts.append(f'<p class="{t}">{_inline(text, theme)}</p>')
        else:
            cls = it.get("align", "")
            parts.append(f'<p class="{cls}">{_inline(text, theme)}</p>' if cls else f"<p>{_inline(text, theme)}</p>")
    flush()
    return "".join(parts)


# ---------- geometry ----------

class Geo:
    def __init__(self, page_w: float, page_h: float):
        self.w, self.h = page_w, page_h

    def rect(self, box):
        import pymupdf
        x0, y0, x1, y1 = box
        return pymupdf.Rect(x0 * self.w / 1000, y0 * self.h / 1000, x1 * self.w / 1000, y1 * self.h / 1000)


def _chains(blocks: list[dict]) -> list[list[dict]]:
    """Text blocks linked with "next" form one flow (a story running over several columns)."""
    by_id = {b["id"]: b for b in blocks if b.get("id")}
    targets = {b.get("next") for b in blocks if b.get("next")}
    chains = []
    for b in blocks:
        if b.get("type") != "text" or (b.get("id") in targets):
            continue
        chain = [b]
        while chain[-1].get("next") in by_id and len(chain) < 8:
            chain.append(by_id[chain[-1]["next"]])
        chains.append(chain)
    return chains


def _is_display(chain) -> bool:
    items = [it for b in chain for it in b.get("items", [])]
    return len(items) == 1 and items[0].get("type") in ("title", "display")


def _chain_html(chain, theme, breaks=frozenset()) -> str:
    out, base = [], 0
    for b in chain:
        items = b.get("items", [])
        out.append(_items_html(items, theme, breaks, base))
        base += len(items)
    return "".join(out)


def _run(chain, geo, size, theme, archive, device=None, breaks=frozenset()):
    """Flow the chain once. Returns (all text fitted, headings left alone at a column foot)."""
    import pymupdf
    if chain[0].get("size") == "small":
        size *= 0.88
    story = pymupdf.Story(_chain_html(chain, theme, breaks), user_css=_css(theme, size), archive=archive)
    more, orphans = True, set()
    for i, b in enumerate(chain):
        r = geo.rect(b["box"])
        pad = 2.5 if b.get("background") else 0
        r = pymupdf.Rect(r.x0 + pad, r.y0 + pad, r.x1 - pad, r.y1 - pad)
        more, filled = story.place(r)
        if more and i < len(chain) - 1:
            heads = []
            story.element_positions(lambda pos: heads.append(pos) if pos.heading and pos.open_close & 1 else None, {})
            for pos in heads:
                # a heading with less than two lines of its text under it in this column
                if pos.id and pos.rect[3] > filled[3] - 2.6 * size * 1.22:
                    orphans.add(int(pos.id[1:]))
        story.draw(device)  # also needed (with None) for the next box to continue the text
        if not more:
            break
    return not more, orphans


def _place(chain, geo, size, theme, archive, device=None) -> bool:
    """Flow a chain of boxes at a type size, moving a heading that would be left alone at
    the foot of a column to the top of the next. Returns True when all the text fitted."""
    breaks: set = set()
    for _ in range(4):
        ok, orphans = _run(chain, geo, size, theme, archive, None, frozenset(breaks))
        if not orphans - breaks:
            break
        breaks |= orphans
    if device is not None:
        ok, _ = _run(chain, geo, size, theme, archive, device, frozenset(breaks))
    return ok


def _fit_size(chain, geo, theme, archive, lo=6.0, hi=14.0) -> float:
    if _place(chain, geo, hi, theme, archive):
        return hi
    for _ in range(9):
        mid = (lo + hi) / 2
        if _place(chain, geo, mid, theme, archive):
            lo = mid
        else:
            hi = mid
    return lo


def _chars(chain) -> int:
    return sum(len(it.get("text", "")) for b in chain for it in b.get("items", []))


def book_size(spec: dict, theme=None, page=A4) -> float:
    """One body size for the whole book: the size at which the typical column is full."""
    import pymupdf
    theme = theme or THEME
    archive = pymupdf.Archive(str(FONT_DIR))
    geo = Geo(*page)
    fits = []
    for pg in spec["pages"]:
        for ch in _chains(pg.get("blocks", [])):
            if not _is_display(ch) and _chars(ch) > 350:
                fits.append(_fit_size(ch, geo, theme, archive))
    # a touch under the typical "column full" size, so most columns keep a little air
    return round(float(np.median(fits)) * 0.95, 2) if fits else 10.0


# ---------- drawing ----------

def _color(hexs: str):
    hexs = hexs.lstrip("#")
    return [int(hexs[i:i + 2], 16) / 255 for i in (0, 2, 4)]


class _Fonts:
    def __init__(self, theme):
        import pymupdf
        b = theme["body"]
        self.files = {"r": f"{b}-regular.otf", "b": f"{b}-bold.otf", "i": f"{b}-italic.otf",
                      "bi": f"{b}-bolditalic.otf", "d": theme["display"]}
        self.font = {k: pymupdf.Font(fontfile=str(FONT_DIR / f)) for k, f in self.files.items()}

        self.done: set = set()

    def use(self, page, key):
        name = "f" + key
        if (page.xref, key) not in self.done:
            page.insert_font(fontname=name, fontbuffer=self.font[key].buffer)
            self.done.add((page.xref, key))
        return name, self.font[key]


def _text_line(page, fonts, key, text, x, y, size, color, align="left", width=None, small_caps=False):
    name, font = fonts.use(page, key)
    w = font.text_length(text, fontsize=size)
    if align == "right" and width:
        x = x + width - w
    elif align == "center" and width:
        x = x + (width - w) / 2
    page.insert_text((x, y), text, fontname=name, fontsize=size, color=color)
    return w


def _draw_display(page, fonts, b, geo, theme, body):
    it = b["items"][0]
    r = geo.rect(b["box"])
    text = plain(it["text"])
    if it["type"] == "title":
        key, text, color = "d", text.upper(), _color(theme["accent"])
        cap = 0.70
    else:
        key = "r" if it.get("weight") == "regular" else "b"
        color, cap = _color(theme["accent"]), 0.68
    font = fonts.font[key]
    size = r.height * 0.82 / (cap + 0.22)
    w = font.text_length(text, fontsize=size)
    if w > r.width:
        size *= r.width / w
    base = r.y0 + (r.height + cap * size) / 2
    _text_line(page, fonts, key, text, r.x0, base, size, color, "center", r.width)


def _draw_header(page, fonts, b, geo, theme, body):
    r = geo.rect(b["box"])
    size = min(body * 0.85, r.height * 0.8)
    _text_line(page, fonts, "r", b.get("text", ""), r.x0, r.y1 - (r.height - size * 0.7) / 2, size,
               _color(theme["muted"]), b.get("align", "left"), r.width)


def _draw_pagenum(page, fonts, b, geo, theme, body):
    r = geo.rect(b["box"])
    _text_line(page, fonts, "r", b.get("text", ""), r.x0, r.y1 - 2, body, _color(theme["text"]),
               b.get("align", "center"), r.width)


def _draw_rule(page, b, geo, theme):
    import pymupdf
    r = geo.rect(b["box"])
    y = (r.y0 + r.y1) / 2
    # a tapered swash like the printed one: thick in the middle, thin at the ends
    for k, wdt in ((0.0, 0.5), (0.12, 0.9), (0.3, 1.4)):
        page.draw_line(pymupdf.Point(r.x0 + k * r.width, y), pymupdf.Point(r.x1 - k * r.width, y),
                       color=_color(theme["rule"]), width=wdt)


def _leader(page, fonts, key, x0, x1, y, size, color):
    name, font = fonts.use(page, key)
    dot = font.text_length(".", fontsize=size)
    n = int((x1 - x0) / (dot * 1.6))
    if n > 1:
        start = x1 - n * dot * 1.6
        for i in range(n):
            page.insert_text((start + i * dot * 1.6, y), ".", fontname=name, fontsize=size, color=color)


def _draw_toc(page, fonts, b, geo, theme, body):
    r = geo.rect(b["box"])
    entries = b.get("entries", [])
    if not entries:
        return
    weights = [1.55 if int(e[0]) == 1 and i else 1.0 for i, e in enumerate(entries)]
    unit = r.height / (sum(weights) + 0.3)
    size = min(body * 1.05, unit * 0.78)
    y = r.y0
    for (lvl, title, pg), wgt in zip(entries, weights):
        y += unit * wgt
        lvl = int(lvl)
        key = "b" if lvl == 1 else "r"
        s = size * (1.06 if lvl == 1 else 0.95)
        col = _color(theme["accent"] if lvl == 1 else theme["text"])
        x = r.x0 + (0 if lvl == 1 else size * 1.1)
        w = _text_line(page, fonts, key, plain(title), x, y, s, col)
        name, font = fonts.use(page, key)
        pw = font.text_length(str(pg), fontsize=s)
        _leader(page, fonts, key, x + w + s * 0.3, r.x1 - pw - s * 0.2, y, s, col)
        _text_line(page, fonts, key, str(pg), r.x1 - pw, y, s, col)


def _draw_index(page, fonts, b, geo, theme, body):
    r = geo.rect(b["box"])
    entries = b.get("entries", [])
    if not entries:
        return
    pitch = r.height / (len(entries) + 0.3)
    size = min(body, pitch * 0.82)
    fr, font = fonts.use(page, "r")
    term_w = max(font.text_length(plain(t), fontsize=size) for t, _ in entries)
    num_x = r.x0 + min(term_w + size * 1.2, r.width * 0.72)
    col = _color(theme["text"])
    for i, (term, pages) in enumerate(entries):
        y = r.y0 + pitch * (i + 1)
        _text_line(page, fonts, "r", plain(term), r.x0, y, size, col)
        _text_line(page, fonts, "r", str(pages), num_x, y, size, col)


def _draw_table(page, b, geo, theme, body, archive):
    r = geo.rect(b["box"])
    spans = {(s[0], s[1]): s[2] for s in b.get("spans", [])}
    if "spans" not in b:  # a heading followed by empty cells spans them
        for ri, row in enumerate(b.get("header", [])):
            ci = 0
            while ci < len(row):
                n = 1
                while row[ci] and ci + n < len(row) and not row[ci + n]:
                    n += 1
                if n > 1:
                    spans[(ri, ci)] = n
                ci += n
    rows_html = []
    head = b.get("header", [])
    for ri, row in enumerate(head):
        cells, skip = [], 0
        for ci, c in enumerate(row):
            if skip:
                skip -= 1
                continue
            sp = spans.get((ri, ci), 1)
            skip = sp - 1
            cells.append(f'<td colspan="{sp}" class="h">{_inline(c, theme)}</td>')
        rows_html.append(f'<tr class="h">{"".join(cells)}</tr>')
    for ri, row in enumerate(b.get("rows", [])):
        cls = "a" if (ri % 2 and b.get("style") == "banded") else "n"
        cells = "".join(f'<td class="{"first" if ci == 0 else "c"}">{_inline(c, theme)}</td>' for ci, c in enumerate(row))
        rows_html.append(f'<tr class="{cls}">{cells}</tr>')
    css = _css(theme, body) + f"""
table {{border-collapse: collapse; width: 100%;}}
td {{padding: 1.5pt 3pt; text-align: center;}}
td.first {{text-align: left;}}
tr.h td {{background-color: {theme["table_head"]}; color: #ffffff; font-weight: bold;}}
tr.a td {{background-color: {theme["table_band"]};}}
"""
    page.insert_htmlbox(r, "<table>" + "".join(rows_html) + "</table>", css=css, archive=archive, scale_low=0.6)


def _paper_white(crop: np.ndarray) -> np.ndarray:
    """Make the page paper in a picture crop pure white, so it sits on the new page cleanly."""
    if crop.size == 0:
        return crop
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
    paper = float(np.percentile(gray, 97))
    if paper < 170:
        return crop
    k = 255.0 / max(paper, 1)
    return np.clip(crop.astype(np.float32) * k, 0, 255).astype(np.uint8)


def crop_figures(spec: dict, page_images: list[Path], out_dir: Path, snap=True) -> None:
    """Cut every figure out of its page photo; the file name goes into the spec ("src")."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for pg in spec["pages"]:
        n = int(pg["page"])
        if n - 1 >= len(page_images):
            continue
        img = cv2.imdecode(np.fromfile(str(page_images[n - 1]), np.uint8), cv2.IMREAD_COLOR)
        h, w = img.shape[:2]
        detected = None
        k = 0
        for b in pg.get("blocks", []):
            if b.get("type") not in ("figure", "table"):
                continue
            k += 1
            x0, y0, x1, y1 = (int(b["box"][0] * w / 1000), int(b["box"][1] * h / 1000),
                              int(b["box"][2] * w / 1000), int(b["box"][3] * h / 1000))
            if pg.get("snap", snap) and b["type"] == "figure" and not b.get("full"):
                if detected is None:
                    from .extract_basic import find_figures
                    detected = find_figures(img, [])
                # the box read from the photo is approximate: take the picture found there
                best = max(detected, key=lambda f: _iou((x0, y0, x1, y1), f), default=None)
                if best is not None and _iou((x0, y0, x1, y1), best) > 0.5:
                    # tighten to the picture, but never past the box read from the photo
                    # (next to it is the caption or the text)
                    m = 0.015 * max(w, h)
                    x0, y0 = max(best[0], x0 - m), max(best[1], y0 - m)
                    x1, y1 = min(best[2], x1 + m), min(best[3], y1 + m)
                    x0, y0, x1, y1 = int(x0), int(y0), int(x1), int(y1)
                    b["box"] = [round(x0 * 1000 / w), round(y0 * 1000 / h), round(x1 * 1000 / w), round(y1 * 1000 / h)]
            crop = img[max(0, y0):min(h, y1), max(0, x0):min(w, x1)]
            if not b.get("full"):
                crop = _paper_white(crop)
            name = f"page{n:03d}_{k}.jpg"
            # about 200 dpi at full page width is plenty for print and keeps the book small.
            # A table Claude read as text is only kept as a picture for reference: smaller still.
            backup = b["type"] == "table" and (b.get("rows") or b.get("header"))
            cap, quality = (1100, 70) if backup else (1400, 80)
            ch, cw = crop.shape[:2]
            scale = min(1.0, cap / max(ch, cw, 1))
            if scale < 1:
                crop = cv2.resize(crop, (int(cw * scale), int(ch * scale)), interpolation=cv2.INTER_AREA)
            cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, quality, cv2.IMWRITE_JPEG_PROGRESSIVE, 1])[1].tofile(str(out_dir / name))
            b["src"] = f"{out_dir.name}/{name}"


def _iou(a, b) -> float:
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def _render_page(pg: dict, base_dir: str, page, theme: dict, body: float) -> bytes:
    """One typeset page as a one-page PDF."""
    import pymupdf
    base_dir = Path(base_dir)
    archive = pymupdf.Archive(str(FONT_DIR))
    geo = Geo(*page)
    fonts = _Fonts(theme)
    # Pass 1: the flowing text, drawn with Story onto a page of its own.
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    dev = writer.begin_page(pymupdf.Rect(0, 0, *page))
    for ch in _chains(pg.get("blocks", [])):
        if _is_display(ch):
            continue
        size = min(body, _fit_size(ch, geo, theme, archive, hi=body))
        _place(ch, geo, size, theme, archive, device=dev)
    writer.end_page()
    writer.close()
    text_layer = pymupdf.open("pdf", buf.getvalue())
    # Pass 2: pictures, coloured boxes, rules, contents and index, then the text on top.
    doc = pymupdf.open()
    p = doc.new_page(width=page[0], height=page[1])
    for b in pg.get("blocks", []):
        t = b.get("type")
        if t == "text" and b.get("background"):
            p.draw_rect(geo.rect(b["box"]), color=_color(b.get("border", b["background"])),
                        fill=_color(b["background"]), width=0.8)
        elif t == "figure" and b.get("src"):
            r = p.rect if b.get("full") else geo.rect(b["box"])
            p.insert_image(r, filename=str(base_dir / b["src"]), keep_proportion=not b.get("full"))
        elif t == "rule":
            _draw_rule(p, b, geo, theme)
        elif t == "toc":
            _draw_toc(p, fonts, b, geo, theme, body)
        elif t == "index":
            _draw_index(p, fonts, b, geo, theme, body)
        elif t == "table":
            _draw_table(p, b, geo, theme, body, archive)
        elif t == "header":
            _draw_header(p, fonts, b, geo, theme, body)
        elif t == "pagenum":
            _draw_pagenum(p, fonts, b, geo, theme, body)
    for ch in _chains(pg.get("blocks", [])):
        if _is_display(ch):
            _draw_display(p, fonts, ch[0], geo, theme, body)
    p.show_pdf_page(p.rect, text_layer, 0)
    try:
        doc.subset_fonts()  # only the letters this page uses, not whole fonts on every page
    except Exception:
        pass
    return doc.tobytes(garbage=3, deflate=True)


def _plain_page(pg: dict, base_dir: str, page, body: float) -> bytes:
    """A page that could not be typeset: its pictures and its words in plain boxes."""
    import pymupdf
    geo = Geo(*page)
    doc = pymupdf.open()
    p = doc.new_page(width=page[0], height=page[1])
    for b in pg.get("blocks", []):
        r = geo.rect(b["box"])
        try:
            if b.get("type") == "figure" and b.get("src"):
                p.insert_image(r, filename=str(Path(base_dir) / b["src"]))
            else:
                text = b.get("text") or "\n".join(it.get("text", "") for it in b.get("items", []))
                text = re.sub(r"<[^>]+>|[*_]", "", text)
                if text.strip():
                    for size in (body, body * 0.85, body * 0.7, body * 0.55):
                        if p.insert_textbox(r, text, fontsize=size, fontname="tiro") >= 0:
                            break
        except Exception:
            continue
    return doc.tobytes()


def render_one(pg: dict, base_dir: str, page, theme: dict, body: float) -> bytes:
    """One page: its content flowed through columns (flowlayout); the older pinned-box
    layout only for a page the flow can't make."""
    from . import flowlayout
    try:
        return flowlayout.render_page(pg, base_dir, page, theme, body)
    except Exception:
        return _render_page(pg, base_dir, page, theme, body)


def render_pdf(spec: dict, base_dir: Path, out_pdf: Path, title: str, page=A4, theme=None, log=print, report=None) -> Path:
    """Typeset the whole book. base_dir holds the figure crops named in the spec.
    On the server each page is made in a helper process: a page that crashes the PDF library
    is made again in a plain style instead of taking the server down."""
    import pymupdf
    from .isolate import Isolated
    theme = {**THEME, **(theme or spec.get("theme") or {})}
    iso = Isolated()
    body = spec.get("body_size")
    if not body:
        ok, body = iso.run(book_size, spec, theme, page)
        body = body if ok else 10.0
    body = spec["body_size"] = float(body)
    doc = pymupdf.open()
    try:
        for i, pg in enumerate(spec["pages"], 1):
            ok, data = iso.run(render_one, pg, str(base_dir), page, theme, body)
            if not ok:
                log(f"  page {i}: could not be typeset ({data}); made in a plain style")
                if report:
                    report.add("typeset", int(pg.get("page", i)), data)
                data = _plain_page(pg, str(base_dir), page, body)
            with pymupdf.open("pdf", data) as one:
                doc.insert_pdf(one)
    finally:
        iso.close()
    doc.set_metadata({"title": title, "producer": "Bookscan", "creator": "Bookscan"})
    try:
        doc.subset_fonts()
    except Exception:
        pass
    doc.save(out_pdf, garbage=4, deflate=True)
    return out_pdf


# ---------- Markdown (for EPUB, HTML and the other versions) ----------

def _md_table(b: dict) -> str:
    head = b.get("header", [])
    rows = b.get("rows", [])
    width = max([len(r) for r in head + rows] or [0])
    if not width:
        return ""
    if len(head) > 1:  # two header rows (groups over sub-columns): merge them into one
        top, sub = head[0], head[1]
        last = ""
        names = []
        for c in range(width):
            t = top[c] if c < len(top) else ""
            last = t or last
            s = sub[c] if c < len(sub) else ""
            names.append(f"{last} {s}".strip() if s else (t or last))
    else:
        names = head[0] if head else [""] * width

    def cell(t):
        # a cell with several lines (two troop types in one cell) must stay on one table row
        lines = [ln.strip() for ln in plain(str(t)).replace("|", "\\|").splitlines() if ln.strip()]
        return "<br/>".join(lines) or " "
    lines = ["| " + " | ".join(cell(c) for c in names) + " |", "|" + "|".join("---" for _ in names) + "|"]
    lines += ["| " + " | ".join(cell(c) for c in r) + " |" for r in rows]
    return "\n".join(lines)


def to_markdown(spec: dict) -> str:
    from . import chess
    out = []
    for pg in spec["pages"]:
        out.append(f"<!-- page {pg['page']} -->")
        for b in pg.get("blocks", []):
            t = b.get("type")
            if t == "figure" and b.get("src") and not b.get("full"):
                out.append(f"![{chess.alt_text(b)}]({b.get('svg') or b['src']})")
            elif t == "figure" and b.get("full") and b.get("src"):
                out.append(f"![Cover]({b['src']})")
            elif t == "text":
                for it in b.get("items", []):
                    it_t, text = it.get("type", "p"), it.get("text", "").strip()
                    if not text:
                        continue
                    if it_t in ("title", "display"):
                        out.append("# " + plain(text) if it_t == "title" else "**" + plain(text) + "**")
                    elif it_t == "heading":
                        out.append("## " + plain(text))
                    elif it_t == "subheading":
                        out.append("### " + plain(text))
                    elif it_t == "minor":
                        out.append("**" + plain(text) + "**")
                    elif it_t == "li":
                        out.append("- " + text.replace("\t", " — "))
                    elif it_t == "lines":
                        out.append("  \n".join(text.split("\n")))
                    elif it_t == "caption":
                        out.append(text)
                    else:
                        out.append(text.replace("\n", " "))
            elif t == "toc":
                out.append("\n".join(f"- **{plain(tt)}** … {p}" if int(lv) == 1 else f"  - {plain(tt)} … {p}"
                                     for lv, tt, p in b.get("entries", [])))
            elif t == "index":
                out.append("\n".join(f"- {plain(tt)}: {p}" for tt, p in b.get("entries", [])))
            elif t == "table":
                md = _md_table(b)
                pic = f"![Table]({b['src']})\n\n" if b.get("src") else ""
                if md:
                    out.append(f"<!-- table -->\n\n{pic}{md}\n\n<!-- /table -->")
    text = "\n\n".join(out)
    # a paragraph split over two columns or two pages is one paragraph in the reflowable book
    if spec.get("kind") == "chess":
        # "12. Nf3" at the start of a paragraph is a move, not item 12 of a list
        text = re.sub(r"(?m)^(\**\d+\.) +(?=\S)", "\\1\u00a0", text)
    text = re.sub(r"([a-z,;])\n\n(<!-- page \d+ -->\n\n)?(?![#!<|-])([a-z])", r"\1 \3", text)
    return text + "\n"


def load(path: Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save(spec: dict, path: Path) -> Path:
    Path(path).write_text(json.dumps(spec, ensure_ascii=False, indent=1), encoding="utf-8")
    return path
