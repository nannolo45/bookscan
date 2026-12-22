"""Build the searchable PDF: each page is the cleaned page image with Tesseract's
text placed invisibly on top, so it looks like the book but can be searched,
selected and copied. Made with PyMuPDF, so no Ghostscript or OCRmyPDF is needed."""
from __future__ import annotations

from pathlib import Path

import pymupdf
from PIL import Image


def _small_jpeg(path: Path, max_side: int = 1800, quality: int = 75) -> bytes:
    """The page photo at about 150-200 dpi: the full camera photos made 1 GB books."""
    import io
    with Image.open(path) as im:
        im = im.convert("RGB") if im.mode not in ("RGB", "L") else im
        im.thumbnail((max_side, max_side), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
        return buf.getvalue()


def build_pdf(pages: list[Path], ocr_rows: list[list[dict]], out_pdf: Path, title: str = "") -> None:
    doc = pymupdf.open()
    for img_path, rows in zip(pages, ocr_rows):
        with Image.open(img_path) as im:
            w_px, h_px = im.size
            dpi = im.info.get("dpi", (200, 200))[0] or 200
        scale = 72.0 / float(dpi)
        page = doc.new_page(width=w_px * scale, height=h_px * scale)
        page.insert_image(page.rect, stream=_small_jpeg(img_path))
        for r in rows:
            text = r["text"].strip()
            if r["level"] != 5 or not text or r["conf"] < 0:
                continue
            x, y, w, h = (v * scale for v in (r["left"], r["top"], r["width"], r["height"]))
            unit = pymupdf.get_text_length(text, fontname="helv", fontsize=1)
            if unit <= 0 or w <= 0:
                continue
            size = min(w / unit, h * 1.6)
            try:
                page.insert_text((x, y + h * 0.85), text, fontsize=size, fontname="helv", render_mode=3)
            except Exception:
                pass  # a character the built-in font cannot draw: skip that word
    doc.set_metadata({"title": title, "creator": "Bookscan"})
    doc.save(out_pdf, garbage=3, deflate=True)
    doc.close()
