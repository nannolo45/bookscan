"""Books that already are PDFs: every page becomes a page image, read like a photo of the page.

A PDF made from a typesetting program also has the printed characters in it. They go to Claude next to
the picture (page_text), because "f3" and "f5" are easier to tell apart as text than as a picture, and
the moves read are compared with them afterwards. The characters under a scanned page are left out: they
come from someone else's OCR, which is worse at chess notation than Claude is.

Where a page image comes from is remembered by the image's SHA-256 (source_pages), so pages can be
moved and removed like photos.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from .preprocess import PrepOptions

LONG_SIDE = 2600  # pixels: about 300 dpi for a paperback, so small diagrams stay sharp when enlarged
MAX_TEXT = 12000  # characters of one page


@dataclass(frozen=True)
class PdfPage:
    pdf: Path
    number: int  # from 1


@dataclass
class PageInfo:
    prep: PrepOptions
    lines: list[tuple[float, str]] = field(default_factory=list)  # (where its middle is, 0-1 from the left; text)

    def text(self, left: float = 0.0, right: float = 1.0) -> str:
        """The characters in this part of the page's width, with bold in **; "" if there are none worth using."""
        text = "\n".join(t for x, t in self.lines if left <= x < right or not t)
        text = re.sub(r"\n{3,}", "\n\n", text).strip()[:MAX_TEXT]
        return text if usable(text) else ""


def _open(pdf: Path):
    import pymupdf
    try:
        doc = pymupdf.open(str(pdf), filetype="pdf")
    except Exception as e:
        raise ValueError("This file could not be opened as a PDF.") from e
    if doc.needs_pass:
        doc.close()
        raise ValueError("This PDF is protected with a password. Save a copy without one and use that.")
    return doc


def page_count(pdf: Path) -> int:
    with _open(pdf) as doc:
        return doc.page_count


def parse_pages(text: str | None, count: int) -> list[int]:
    """"12-40, 55" -> page numbers of the PDF; nothing means all of them."""
    text = (text or "").strip()
    if not text:
        return list(range(1, count + 1))
    pages: list[int] = []
    for part in re.split(r"[,;]", text):
        if not part.strip():
            continue
        m = re.fullmatch(r"\s*(\d+)\s*(?:[-–]\s*(\d*)\s*)?", part)
        if not m:
            raise ValueError(f"“{part.strip()}” is not a page number. Write pages like 12-40, 55.")
        first = int(m.group(1))
        last = first if m.group(2) is None else int(m.group(2) or count)
        pages += [n for n in range(max(1, first), min(last, count) + 1) if n not in pages]
    if not pages:
        raise ValueError(f"This PDF has only {count} pages.")
    return pages


def sha256(path: Path) -> str:
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() if hasattr(hashlib, "file_digest") \
            else hashlib.sha256(f.read()).hexdigest()


# ------------------------------------------------------------------ pictures of the pages

def render_page(pdf: Path, number: int, target: Path) -> None:
    render_pages(pdf, [(number, target)])


def render_pages(pdf: Path, wanted: list[tuple[int, Path]], done=None) -> None:
    """Save pages (number, .jpg file) as pictures; done(i) is called after each."""
    import pymupdf
    with _open(pdf) as doc:
        for i, (number, target) in enumerate(wanted, 1):
            page = doc[number - 1]
            zoom = LONG_SIDE / max(page.rect.width, page.rect.height, 1)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csRGB, alpha=False)
            part = target.with_suffix(".part")
            part.write_bytes(pix.tobytes("jpg", jpg_quality=92))
            part.replace(target)
            if done:
                done(i)


# ------------------------------------------------------------------ what the PDF knows about a page

def usable(text: str) -> bool:
    """Real words and numbers, not the output of a font without a character table."""
    solid = re.sub(r"[\s*]", "", text)
    return len(solid) >= 40 and sum(c.isalnum() for c in solid) >= 0.5 * len(solid)


def _is_scan(page) -> bool:
    """Is the page a picture (perhaps with invisible OCR text), rather than typeset text?"""
    area = abs(page.rect.width * page.rect.height) or 1
    pictures = 0.0
    for im in page.get_image_info():
        x0, y0, x1, y1 = im["bbox"]
        pictures += max(0, x1 - x0) * max(0, y1 - y0)
    if pictures >= 0.8 * area:
        return True
    chars = {True: 0, False: 0}
    for span in page.get_texttrace():
        chars[span["type"] == 3] += len(span["chars"])  # 3: drawn invisibly
    return chars[True] > chars[False]


def _lines(page) -> list[tuple[float, float, float, str]]:
    """(left, middle, right, text) of each line, in the PDF's own order; an empty text ends a paragraph."""
    width = page.rect.width or 1
    out = []
    for block in page.get_text("dict").get("blocks", []):
        for line in block.get("lines", []):
            runs: list[list] = []  # [bold, text]
            for s in line["spans"]:
                bold = bool(s["flags"] & 16) or bool(re.search(r"bold|black|heavy", s["font"], re.I))
                if runs and (runs[-1][0] == bold or not s["text"].strip()):
                    runs[-1][1] += s["text"]
                else:
                    runs.append([bold, s["text"]])
            text = "".join(re.sub(r"^(\s*)(.*?)(\s*)$", r"\1**\2**\3", t, flags=re.S) if b and t.strip() else t
                           for b, t in runs).strip()
            if text:
                box = _on_page(line["bbox"], page)
                out.append((box[0] / width, (box[0] + box[2]) / 2 / width, box[2] / width, text))
        if out and out[-1][3]:
            out.append((0, 0, 0, ""))
    return out


def _on_page(bbox, page):
    import pymupdf
    return pymupdf.Rect(bbox) * page.rotation_matrix  # as the page is shown


def _is_spread(page, lines) -> bool:
    """Two book pages side by side on one PDF page: wide, and no line of text runs across the middle."""
    if page.rect.width <= 1.15 * page.rect.height:
        return False
    lines = [l for l in lines if l[3]]
    if not lines:
        return True
    return not any(l < 0.47 and r > 0.53 for l, _, r, _ in lines) \
        and any(r <= 0.53 for _, _, r, _ in lines) and any(l >= 0.47 for l, _, _, _ in lines)


def inspect(pdf: Path, numbers: list[int]) -> dict[int, PageInfo]:
    """For each page: how its picture should be cleaned, and its text if it was typeset."""
    out = {}
    with _open(pdf) as doc:
        for n in numbers:
            page = doc[n - 1]
            scan, lines = _is_scan(page), _lines(page)
            # Never crop: the page fills the picture. Only a scan can have grey paper to clean.
            prep = PrepOptions(crop=False, dewarp=False, split="auto" if _is_spread(page, lines) else "no",
                               enhance="color" if scan else "none")
            out[n] = PageInfo(prep, [] if scan else [(m, t) for _, m, _, t in lines])
    return out


def inspect_all(pages: dict[str, PdfPage], log=print) -> dict[str, PageInfo]:
    """The same for the pages of a book: photo name -> PageInfo. A page MuPDF fails on is treated as a scan."""
    from .isolate import Isolated
    helper, out = Isolated(120), {}
    by_pdf: dict[Path, dict[int, list[str]]] = {}
    for name, p in pages.items():
        by_pdf.setdefault(p.pdf, {}).setdefault(p.number, []).append(name)
    for pdf, numbers in by_pdf.items():
        order = sorted(numbers)
        for k in range(0, len(order), 25):
            chunk = order[k:k + 25]
            ok, infos = helper.run(inspect, pdf, chunk)
            if not ok:  # find the page that did it
                infos = {}
                for n in chunk:
                    ok, one = helper.run(inspect, pdf, [n])
                    if ok:
                        infos.update(one)
                    else:
                        log(f"  PDF page {n}: its text could not be read ({one})")
                        infos[n] = PageInfo(PrepOptions(crop=False, dewarp=False, split="no"))
            for n, info in infos.items():
                out.update({name: info for name in numbers[n]})
    helper.close()
    return out


# ------------------------------------------------------------------ a book's folder (desktop app)

def add_pdf(book: Path, upload: Path, pages: str | None = None, start: int = 0) -> int:
    """Add the pages of a PDF to a book folder, as photos/NNNNN.jpg after the first `start`. Returns how many."""
    numbers = parse_pages(pages, page_count(upload))
    sha = sha256(upload)
    pdf = book / "pdfs" / f"{sha}.pdf"
    pdf.parent.mkdir(exist_ok=True)
    photos = book / "photos"
    made = [(n, photos / f"{start + i:05d}.jpg") for i, n in enumerate(numbers, 1)]
    try:
        render_pages(upload, made)
    except Exception:
        for _, f in made:
            f.unlink(missing_ok=True)
            f.with_suffix(".part").unlink(missing_ok=True)
        raise
    upload.replace(pdf)
    index = book / "pdf_pages.json"
    known = json.loads(index.read_text(encoding="utf-8")) if index.exists() else {}
    known.update({sha256(f): [sha, n] for n, f in made})
    index.write_text(json.dumps(known), encoding="utf-8")
    return len(made)


def source_pages(book: Path, photos: list[Path]) -> dict[str, PdfPage]:
    """Which of these page images came out of a PDF: file name -> its PDF page."""
    index = book / "pdf_pages.json"
    if not index.exists():
        return {}
    known = json.loads(index.read_text(encoding="utf-8"))
    out = {}
    for f in photos:
        src = known.get(sha256(f))
        if src and (pdf := book / "pdfs" / f"{src[0]}.pdf").exists():
            out[f.name] = PdfPage(pdf, int(src[1]))
    return out
