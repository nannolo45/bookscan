"""The whole job, start to finish: photos in, digitized book out."""
from __future__ import annotations

import hashlib
import json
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
    reader: str = "ocr"           # "ocr" (free Tesseract), "claude" (API key) or "claude-code" (your Claude plan)
    api_key: str | None = None    # Anthropic API key for reader="claude"
    overrides: dict | None = None  # {page number: page spec} read in a Claude chat or proofread
    claude_cache: Path | None = None  # where Claude's page readings are kept (default ~/.bookscan/claude-cache)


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

    ocr_cache = Path.home() / ".bookscan" / "ocr-cache"
    ocr_cache.mkdir(parents=True, exist_ok=True)

    def ocr(i):
        # Kept on disk, so a restarted job doesn't read every page again.
        key = hashlib.sha256(pages[i].read_bytes() + job.languages.encode()).hexdigest()
        cached = ocr_cache / f"{key}.json"
        if cached.exists():
            try:
                rows[i] = json.loads(cached.read_text(encoding="utf-8"))
                return i
            except ValueError:
                pass
        rows[i] = extract_basic.run_tesseract(pages[i], job.languages)
        tmp = cached.with_suffix(".part")
        tmp.write_text(json.dumps(rows[i]), encoding="utf-8")
        tmp.replace(cached)
        return i

    with ThreadPoolExecutor(workers) as pool:
        for n, _ in enumerate(pool.map(ocr, range(len(pages))), 1):
            log(f"  reading page {n}/{len(pages)}")
    # The photos with hidden text, for when the page must look exactly like the scan.
    searchable = out / f"{safe_name(job.title)} (scanned pages).pdf"
    build_pdf(pages, rows, searchable, job.title)
    results["scan"] = searchable

    if not ({"md", "html", "epub"} & set(job.outputs)):
        results["pdf"] = searchable
        log(f"Done in {time.time() - t0:.0f}s")
        return results

    log("3/4 Finding columns, headings, pictures and tables")
    from . import ocr_layout
    text_dir = out / "digital"
    if text_dir.exists():
        shutil.rmtree(text_dir)
    text_dir.mkdir(parents=True)
    if job.reader in ("claude", "claude-code"):
        from . import claude_reader
        log("  Claude is reading the pages")
        # The OCR layout is only needed for pages Claude can't read: made then, page by page.
        body_h = ocr_layout.body_height(rows)

        def fallback(i):
            return dict(ocr_layout.safe_page_spec(pages[i], rows[i], body_h, i + 1, log), source="OCR")

        spec = claude_reader.read_book(pages, job.reader, job.api_key, log=log, fallback=fallback,
                                       cache_dir=job.claude_cache or Path.home() / ".bookscan" / "claude-cache")
        for i, pg in enumerate(spec["pages"]):
            pg.setdefault("source", "Claude")
    else:
        spec = ocr_layout.book_spec(pages, rows, log=log)
    if job.overrides:
        merge_pages(spec, job.overrides)

    log("4/4 Rebuilding the pages and writing PDF, HTML and EPUB")
    results.update(build_outputs(spec, pages, out, job.title, job.languages, job.outputs))
    if job.engine == "docling" and choose_engine("docling") == "docling":
        # Optional: Docling's own Markdown (tables rebuilt as text) next to ours
        extract_docling.extract_book(searchable, out / "docling", job.languages, log=log)
    log(f"Done in {time.time() - t0:.0f}s")
    return results


def merge_pages(spec: dict, pages: dict) -> None:
    """Put pages read elsewhere (a Claude chat, proofreading) over the pages of the spec."""
    for k, pg in pages.items():
        n = int(k)
        if 1 <= n <= len(spec["pages"]):
            spec["pages"][n - 1] = dict(pg, page=n)


def build_outputs(spec: dict, pages: list[Path], out: Path, title: str, languages: str = "eng",
                  outputs=("pdf", "md", "html", "epub")) -> dict[str, Path]:
    """Typeset the book from its page spec: rebuilt PDF, Markdown master, HTML and EPUB."""
    from . import pagespec
    from .versions import VersionOptions, transform
    text_dir = out / "digital"
    text_dir.mkdir(parents=True, exist_ok=True)
    images = text_dir / "images"
    if images.exists():
        shutil.rmtree(images)
    for pg in spec["pages"]:  # boxes Claude read are approximate: tighten them to the pictures
        pg["snap"] = pg.get("source", spec.get("source")) != "OCR"
    pagespec.crop_figures(spec, pages, images)
    pagespec.save(spec, text_dir / "pages.json")
    res: dict[str, Path] = {}
    res["pdf"] = pagespec.render_pdf(spec, text_dir, out / f"{safe_name(title)}.pdf", title)
    md = text_dir / "book.md"
    md.write_text(pagespec.to_markdown(spec), encoding="utf-8")
    res["md"] = md
    # book.md is the master (tables kept as text and picture); the main HTML/EPUB
    # are made from a clean copy of it. Other versions: see versions.py.
    view = text_dir / "book.view.md"
    view.write_text(transform(md.read_text(encoding="utf-8"), VersionOptions()), encoding="utf-8")
    if "html" in outputs:
        res["html"] = to_html(view, title).replace(text_dir / "book.html")
    if "epub" in outputs:
        lang = LANG_CODES.get(languages.split("+")[0], "en")
        res["epub"] = to_epub(view, out / f"{safe_name(title)}.epub", title, lang)
    view.unlink()
    return res
