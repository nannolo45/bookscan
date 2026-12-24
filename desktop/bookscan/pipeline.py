"""The whole job, start to finish: photos in, digitized book out."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from PIL import Image

from . import extract_basic, extract_docling, pdfpages
from .export import to_epub, to_html
from .preprocess import PrepOptions, link_or_copy, list_images, prepared_pages, prune_prepared, save_page
from .report import Report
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
    # photo -> clean-up options for that photo. Several: the first is used, unless Claude already read the page
    # made with one of the others.
    photo_prep: Callable[[Path], list[PrepOptions]] | None = None
    outputs: tuple[str, ...] = ("pdf", "md", "html", "epub")
    photos: list[Path] | None = None  # explicit page order; default: files in photos_dir by name
    pdf_pages: dict[str, pdfpages.PdfPage] = field(default_factory=dict)  # photos that are pages of a PDF, by file name
    reader: str = "ocr"           # "ocr" (free Tesseract), "claude" (API key) or "claude-code" (your Claude plan)
    api_key: str | None = None    # Anthropic API key for reader="claude"
    overrides: dict | None = None  # {page number: page spec} read in a Claude chat or proofread
    claude_cache: Path | None = None  # where Claude's page readings are kept (default ~/.bookscan/claude-cache)
    sheet_pages: int = 0          # the last pages are a separate sheet (a quick reference card): own PDF
    kind: str = "general"         # "chess": moves and diagrams are read as chess, and a .zip for the Chess Books app is made
    redraw: bool = True           # with a Claude reader: diagrams are redrawn as clean vector drawings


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

    report = Report()
    claude = job.reader in ("claude", "claude-code") and bool({"md", "html", "epub"} & set(job.outputs))
    claude_cache = Path(job.claude_cache or Path.home() / ".bookscan" / "claude-cache")
    page_cache = Path.home() / ".bookscan" / "page-cache"
    prune_prepared(page_cache)
    pdf_info = pdfpages.inspect_all({p.name: job.pdf_pages[p.name] for p in photos if p.name in job.pdf_pages}, log=log)

    def prep(photo):
        """The photo's cleaned pages, or why it could not be opened."""
        try:
            options = ([pdf_info[photo.name].prep] if photo.name in pdf_info
                       else job.photo_prep(photo) if job.photo_prep else [job.prep])
            made = [prepared_pages(photo, o, ext, page_cache) for o in options]
        except Exception as e:
            if getattr(e, "errno", None) or isinstance(e, MemoryError):
                raise  # the disk is full or the like: not this photo's fault
            return str(e) or type(e).__name__
        if claude and len(made) > 1:
            from .claude_reader import reading_file
            for files in made:
                if all(reading_file(claude_cache, f, job.kind).exists() for f in files):
                    return files
        return made[0]

    unopened: set[int] = set()  # page indexes
    pages: list[Path] = []
    texts: dict[int, str] = {}  # page index -> the characters the PDF has for that page
    with ThreadPoolExecutor(workers) as pool:
        for i, files in enumerate(pool.map(prep, photos), 1):
            log(f"  photo {i}/{len(photos)}: {photos[i - 1].name}")
            if isinstance(files, str):
                # An empty page takes its place, so the other pages keep their numbers.
                log(f"  {photos[i - 1].name} failed to open: {files}")
                report.add("photo", len(pages) + 1, f"{photos[i - 1].name}: {files}")
                unopened.add(len(pages))
                blank = pages_dir / f"page_{len(pages) + 1:04d}{ext}"
                save_page(np.full((1414, 1000, 3), 255, np.uint8), blank, job.prep.page_width_mm)
                pages.append(blank)
                continue
            if info := pdf_info.get(photos[i - 1].name):
                texts.update(page_texts(info, files, len(pages)))
            for f in files:
                p = pages_dir / f"page_{len(pages) + 1:04d}{ext}"
                link_or_copy(f, p)
                pages.append(p)
    if len(unopened) == len(photos):
        raise RuntimeError(f"None of the photos could be opened ({report.issues[0]['detail']})")
    log(f"  {len(pages)} pages ready")

    rows: list[list[dict]] = [None] * len(pages)  # type: ignore[list-item]
    ocr_cache = Path.home() / ".bookscan" / "ocr-cache"
    ocr_cache.mkdir(parents=True, exist_ok=True)

    def ocr(i):
        # Kept on disk, so a restarted job doesn't read every page again.
        if rows[i] is not None:
            return i
        key = hashlib.sha256(pages[i].read_bytes() + job.languages.encode()).hexdigest()
        cached = ocr_cache / f"{key}.json"
        if cached.exists():
            try:
                rows[i] = json.loads(cached.read_text(encoding="utf-8"))
                if not claude:
                    report.kept.append(i + 1)
                return i
            except ValueError:
                pass
        rows[i] = extract_basic.run_tesseract(pages[i], job.languages)
        tmp = cached.with_suffix(".part")
        tmp.write_text(json.dumps(rows[i]), encoding="utf-8")
        tmp.replace(cached)
        if not claude:
            report.read.append(i + 1)
        return i

    def ocr_all(step: str):
        log(step)
        with ThreadPoolExecutor(workers) as pool:
            for n, _ in enumerate(pool.map(ocr, range(len(pages))), 1):
                log(f"  reading page {n}/{len(pages)}")

    def searchable_pdf() -> Path:
        # The photos with hidden text, for when the page must look exactly like the scan.
        path = out / f"{safe_name(job.title)} (scanned pages).pdf"
        build_pdf(pages, rows, path, job.title)
        results["scan"] = path
        return path

    from . import ocr_layout
    text_dir = out / "digital"
    if claude:
        # Claude first: its readings are saved page by page, so nothing it has read is ever lost.
        # OCR comes after, only for the searchable scan PDF and for pages Claude couldn't read.
        from . import claude_reader
        failed: list[int] = []

        def fallback(i):
            failed.append(i)
            return {"blocks": [], "source": "OCR"}

        spec = claude_reader.read_book(pages, job.reader, job.api_key, log=log, fallback=fallback,
                                       cache_dir=claude_cache, kind=job.kind, report=report, skip=unopened,
                                       texts=texts)
        if job.kind == "chess":
            from . import chess
            for i, text in texts.items():
                if i not in failed and (why := chess.compare_moves(spec["pages"][i], text)):
                    report.add("moves", i + 1, why)
        for pg in spec["pages"]:
            pg.setdefault("source", "Claude")
        # No OCR of the whole book: Claude's reading is the text. Only pages Claude couldn't read get OCR.
        log(f"3/4 {'Reading the text of ' + str(len(failed)) + ' pages Claude could not read' if failed else 'Saving the scanned pages'}")
        for i in failed:
            ocr(i)
        rows = [r if r is not None else [] for r in rows]
        searchable = searchable_pdf()
        if failed:
            body_h = ocr_layout.body_height([rows[i] for i in failed])
            for i in failed:
                spec["pages"][i] = dict(ocr_layout.safe_page_spec(pages[i], rows[i], body_h, i + 1, log, report),
                                        page=i + 1, source="OCR")
    else:
        ocr_all("2/4 Reading the text (OCR) and building the searchable PDF")
        searchable = searchable_pdf()
        if not ({"md", "html", "epub"} & set(job.outputs)):
            results["pdf"] = searchable
            results["report"] = report.write(out, job.title, len(pages))
            log(f"Done in {time.time() - t0:.0f}s")
            return results
        log("3/4 Finding columns, headings, pictures and tables")
        spec = ocr_layout.book_spec(pages, rows, log=log, report=report)
        report.check_ocr(rows)
    if text_dir.exists():
        shutil.rmtree(text_dir)
    text_dir.mkdir(parents=True)
    if job.overrides:
        merge_pages(spec, job.overrides)
        report.settle(job.overrides)
    if job.kind != "general":
        spec["kind"] = job.kind

    log("4/4 Rebuilding the pages and writing PDF, HTML and EPUB")
    redraw = None
    if claude and job.kind == "chess":
        from . import chess, claude_reader

        def redraw(spec, base_dir):
            # Boards are drawn from the position read; Claude never redraws them.
            log("4/4 Claude is checking the chess diagrams")
            n = chess.read_boards(spec, pages, claude_reader.board_reader(job.reader, job.api_key), log=log,
                                  cache_dir=job.claude_cache, workers=4 if job.reader == "claude" else 2)
            log(f"4/4 {n['boards']} chess diagrams read, {n['check']} worth a look; writing PDF, HTML and EPUB")
    elif claude and job.redraw:
        from . import claude_reader

        def redraw(spec, base_dir):
            log("4/4 Claude is redrawing the diagrams (photos stay photos)")
            n = claude_reader.redraw_figures(spec, base_dir, job.reader, job.api_key, log=log,
                                             cache_dir=claude_cache, report=report)
            log(f"4/4 {n} diagrams redrawn; rebuilding the pages and writing PDF, HTML and EPUB")
    results.update(build_outputs(spec, pages, out, job.title, job.languages, job.outputs, log=log, redraw=redraw,
                                 sheet=job.sheet_pages, report=report))
    report.check_pages(spec)
    results["report"] = report.write(text_dir, job.title, len(pages))
    log(f"  {report.summary(len(pages))}; {len({i['page'] for i in report.issues})} pages with something to check")
    if job.engine == "docling" and choose_engine("docling") == "docling":
        # Optional: Docling's own Markdown (tables rebuilt as text) next to ours
        extract_docling.extract_book(searchable, out / "docling", job.languages, log=log)
    log(f"Done in {time.time() - t0:.0f}s")
    return results


def page_texts(info: pdfpages.PageInfo, files: list[Path], first: int) -> dict[int, str]:
    """The PDF's characters for each picture made from one PDF page (two when it was a spread)."""
    widths = []
    for f in files:
        with Image.open(f) as im:
            widths.append(im.width)
    out, left = {}, 0
    for k, w in enumerate(widths):
        # the outer edges are open: a line may stick out of the page a little
        text = info.text(left / sum(widths) if k else float("-inf"),
                         (left + w) / sum(widths) if k + 1 < len(widths) else float("inf"))
        if text:
            out[first + k] = text
        left += w
    return out


def merge_pages(spec: dict, pages: dict) -> None:
    """Put pages read elsewhere (a Claude chat, proofreading) over the pages of the spec."""
    for k, pg in pages.items():
        n = int(k)
        if 1 <= n <= len(spec["pages"]):
            spec["pages"][n - 1] = dict(pg, page=n)


def build_outputs(spec: dict, pages: list[Path], out: Path, title: str, languages: str = "eng",
                  outputs=("pdf", "md", "html", "epub"), log=print, redraw=None, sheet: int = 0,
                  report: Report | None = None) -> dict[str, Path]:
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
    if redraw:
        redraw(spec, text_dir)
    is_chess = spec.get("kind") == "chess"
    if is_chess:
        from . import chess
        chess.draw_boards(spec, text_dir)
    pagespec.save(spec, text_dir / "pages.json")
    res: dict[str, Path] = {}
    sheet = sheet if 0 < sheet < len(spec["pages"]) else 0
    book_part = dict(spec, pages=spec["pages"][:len(spec["pages"]) - sheet])
    res["pdf"] = pagespec.render_pdf(book_part, text_dir, out / f"{safe_name(title)}.pdf", title, log=log, report=report)
    if sheet:  # same type size as the book, so it looks like it belongs with it
        sheet_part = dict(spec, pages=spec["pages"][-sheet:], body_size=book_part.get("body_size"))
        res["sheet"] = pagespec.render_pdf(sheet_part, text_dir, out / f"{safe_name(title)} (reference sheet).pdf",
                                           f"{title}: reference sheet", log=log, report=report)
    md = text_dir / "book.md"
    md.write_text(pagespec.to_markdown(spec), encoding="utf-8")
    res["md"] = md
    for old in out.glob("* (Chess Books).zip"):  # of an earlier title or kind
        old.unlink()
    if is_chess:
        res["chess"] = chess.write_book(spec, title, text_dir, out / f"{safe_name(title)} (Chess Books).zip")
    # book.md is the master (tables kept as text and picture); the main HTML/EPUB
    # are made from a clean copy of it. Other versions: see versions.py.
    view = text_dir / "book.view.md"
    view.write_text(transform(md.read_text(encoding="utf-8"), VersionOptions(tables="table")), encoding="utf-8")
    if "html" in outputs:
        res["html"] = to_html(view, title).replace(text_dir / "book.html")
    if "epub" in outputs:
        lang = LANG_CODES.get(languages.split("+")[0], "en")
        res["epub"] = to_epub(view, out / f"{safe_name(title)}.epub", title, lang)
    view.unlink()
    return res
