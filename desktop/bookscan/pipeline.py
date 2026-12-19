"""The whole job, start to finish: photos in, digitized book out."""
from __future__ import annotations

import os
import re
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from . import extract_basic, extract_docling
from .export import to_epub, to_html
from .preprocess import PrepOptions, list_images, prepare_photo, save_page
from .searchable import build_pdf

LANG_CODES = {"eng": "en", "ita": "it", "fra": "fr", "deu": "de", "spa": "es"}


@dataclass
class Job:
    photos_dir: Path
    out_dir: Path
    title: str = "Book"
    languages: str = "eng"
    engine: str = "auto"          # "auto", "docling" or "basic"
    prep: PrepOptions = field(default_factory=PrepOptions)
    outputs: tuple[str, ...] = ("pdf", "md", "html", "epub")
    photos: list[Path] | None = None  # explicit page order; default: files in photos_dir by name
    reader: str = "ocr"           # "ocr" (free Tesseract) or "claude" (Claude reads the words)
    api_key: str | None = None    # Anthropic API key for reader="claude"


def safe_name(title: str) -> str:
    return re.sub(r"[^\w\- ]", "", title).strip() or "Book"


def choose_engine(requested: str = "auto") -> str:
    """The built-in engine is the default: on photographed pages it reads columns in the
    right order and keeps the text that Docling's layout model drops or mangles.
    Docling is used only when asked for (BOOKSCAN_ENGINE=docling) and installed."""
    if requested == "docling" and extract_docling.available():
        return "docling"
    return "basic"


def run(job: Job, log=print) -> dict[str, Path]:
    t0 = time.time()
    out = Path(job.out_dir)
    pages_dir = out / "pages"
    if pages_dir.exists():
        shutil.rmtree(pages_dir)
    pages_dir.mkdir(parents=True)
    results: dict[str, Path] = {}
    workers = max(1, min(4, (os.cpu_count() or 2) - 1))

    photos = job.photos or list_images(Path(job.photos_dir))
    if not photos:
        raise RuntimeError(f"No photos found in {job.photos_dir}")

    log(f"1/4 Cleaning up {len(photos)} photos (crop, flatten, straighten)")
    ext = ".png" if job.prep.enhance == "bw" else ".jpg"

    def prep(photo):
        return prepare_photo(photo, job.prep)

    pages: list[Path] = []
    with ThreadPoolExecutor(workers) as pool:
        for i, imgs in enumerate(pool.map(prep, photos), 1):
            log(f"  photo {i}/{len(photos)}: {photos[i - 1].name}")
            for img in imgs:
                p = pages_dir / f"page_{len(pages) + 1:04d}{ext}"
                save_page(img, p, job.prep.page_width_mm)
                pages.append(p)
    log(f"  {len(pages)} pages ready")

    log("2/4 Reading the text (OCR) and building the searchable PDF")
    rows: list[list[dict]] = [None] * len(pages)  # type: ignore[list-item]

    def ocr(i):
        rows[i] = extract_basic.run_tesseract(pages[i], job.languages)
        return i

    with ThreadPoolExecutor(workers) as pool:
        for n, _ in enumerate(pool.map(ocr, range(len(pages))), 1):
            log(f"  reading page {n}/{len(pages)}")
    if job.reader == "claude":
        from . import claude_reader
        log("  Claude is reading the words of each page")
        claude_reader.read_book(pages, rows, job.api_key, log=log)
    # The photos with hidden text, for when the page must look exactly like the scan.
    searchable = out / f"{safe_name(job.title)} (scanned pages).pdf"
    build_pdf(pages, rows, searchable, job.title)
    results["scan"] = searchable

    if not ({"md", "html", "epub"} & set(job.outputs)):
        results["pdf"] = searchable
        log(f"Done in {time.time() - t0:.0f}s")
        return results

    engine = choose_engine(job.engine)
    log(f"3/4 Finding headings, pictures and tables ({engine} engine)")
    text_dir = out / "digital"
    if text_dir.exists():
        shutil.rmtree(text_dir)
    if engine == "docling":
        md = extract_docling.extract_book(searchable, text_dir, job.languages, log=log)
    else:
        md = extract_basic.extract_book(pages, text_dir, job.languages, log=log, ocr_rows=rows)
    results["md"] = md

    log("4/4 Rebuilding the pages and writing PDF, HTML and EPUB")
    from . import replica
    layout = replica.build_layout(pages, rows, text_dir, log=log)
    results["pdf"] = replica.render_pdf(layout, out / f"{safe_name(job.title)}.pdf", job.title, job.prep.page_width_mm)
    # book.md is the master (tables kept as text and picture); the main HTML/EPUB
    # are made from a clean copy of it. Other versions: see versions.py.
    from .versions import VersionOptions, transform
    view = text_dir / "book.view.md"
    view.write_text(transform(md.read_text(encoding="utf-8"), VersionOptions()), encoding="utf-8")
    if "html" in job.outputs:
        results["html"] = to_html(view, job.title).rename(text_dir / "book.html")
    if "epub" in job.outputs:
        lang = LANG_CODES.get(job.languages.split("+")[0], "en")
        results["epub"] = to_epub(view, out / f"{safe_name(job.title)}.epub", job.title, lang)
    view.unlink()
    log(f"Done in {time.time() - t0:.0f}s")
    return results
