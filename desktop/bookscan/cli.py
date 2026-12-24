"""Command line: bookscan PHOTOS_FOLDER_OR_PDF -o OUTPUT_FOLDER [options]"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from . import pdfpages
from .pipeline import Job, run
from .preprocess import PrepOptions


def version_main(argv) -> None:
    from .versions import VersionOptions, make_version
    ap = argparse.ArgumentParser(prog="bookscan version",
                                 description="Make another version of a book that is already digitized.")
    ap.add_argument("book", type=Path, help="the book's output folder (the one holding digital/book.md)")
    ap.add_argument("--no-images", action="store_true", help="leave out pictures, maps and diagrams")
    ap.add_argument("--tables", choices=["table", "image", "both"], default="both",
                    help="tables as real tables, as pictures, or both (default)")
    ap.add_argument("--formats", default="epub,html,md,pdf", help="comma list of epub, html, md, pdf")
    ap.add_argument("-t", "--title", default=None)
    ap.add_argument("-l", "--lang", default="en", help="language code for the EPUB (en, it, ...)")
    a = ap.parse_args(argv)
    opts = VersionOptions(images=not a.no_images, tables=a.tables, formats=tuple(a.formats.split(",")))
    digital = a.book / "digital" if (a.book / "digital" / "book.md").exists() else a.book
    out = a.book / "versions" / opts.slug()
    res = make_version(digital, out, a.title or a.book.name, a.lang, opts)
    print(f"Version: {opts.name()}")
    for kind, path in res.items():
        print(f"  {kind:5s} {path}")


def main(argv=None) -> None:
    import sys
    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] == "version":
        return version_main(argv[1:])
    ap = argparse.ArgumentParser(
        prog="bookscan",
        description="Turn photos of book pages into a searchable PDF, Markdown, HTML and EPUB.")
    ap.add_argument("photos", type=Path, help="folder with the page photos, in page order by file name; or a PDF of the book")
    ap.add_argument("--pages", default=None, help="with a PDF: only these of its pages, e.g. 12-40,55")
    ap.add_argument("-o", "--out", type=Path, help="output folder (default: <photos>_digital)")
    ap.add_argument("-t", "--title", default=None, help="book title (default: folder name)")
    ap.add_argument("-l", "--lang", default="eng",
                    help="Tesseract language(s), e.g. eng, ita or eng+ita (default: eng)")
    ap.add_argument("--engine", choices=["auto", "docling", "basic"], default="auto",
                    help="text+image extraction engine (auto = docling if installed)")
    ap.add_argument("--split", choices=["auto", "yes", "no"], default="auto",
                    help="split two-page spreads into separate pages (auto = landscape photos)")
    ap.add_argument("--enhance", choices=["color", "gray", "bw", "none"], default="color",
                    help="page clean-up style (default: color)")
    ap.add_argument("--no-crop", action="store_true", help="don't detect and crop the page edges")
    ap.add_argument("--rotate", type=int, choices=[0, 90, 180, 270], default=0,
                    help="rotate every photo first, if the camera got it wrong")
    ap.add_argument("--page-width-mm", type=float, default=210.0,
                    help="real width of one page in mm, sets the PDF page size (default 210 = A4)")
    ap.add_argument("--pdf-only", action="store_true", help="only make the searchable PDF")
    ap.add_argument("--reader", choices=["ocr", "claude", "claude-code"], default="ocr",
                    help="who reads the pages: free OCR (default), Claude with an API key, or Claude Code")
    ap.add_argument("--kind", choices=["general", "chess"], default="general",
                    help="chess: read moves and diagrams as chess and make a .zip for the Chess Books app")
    a = ap.parse_args(argv)

    name = a.photos.stem if a.photos.is_file() else a.photos.name
    out = a.out or a.photos.with_name(name + "_digital")
    photos_dir, pdf_pages = a.photos, {}
    if a.photos.is_file():
        try:
            numbers = pdfpages.parse_pages(a.pages, pdfpages.page_count(a.photos))
        except ValueError as e:
            ap.error(str(e))
        photos_dir = out / "pages from the PDF"
        shutil.rmtree(photos_dir, ignore_errors=True)
        photos_dir.mkdir(parents=True)
        files = [(n, photos_dir / f"{n:05d}.jpg") for n in numbers]
        print(f"Opening {len(files)} pages of the PDF")
        pdfpages.render_pages(a.photos, files)
        pdf_pages = {f.name: pdfpages.PdfPage(a.photos, n) for n, f in files}
    job = Job(
        photos_dir=photos_dir, pdf_pages=pdf_pages, out_dir=out, title=a.title or name, languages=a.lang,
        engine=a.engine, reader=a.reader, kind=a.kind,
        prep=PrepOptions(crop=not a.no_crop, split=a.split, enhance=a.enhance,
                         page_width_mm=a.page_width_mm, rotate=a.rotate),
        outputs=("pdf",) if a.pdf_only else ("pdf", "md", "html", "epub"),
    )
    results = run(job)
    if report := results.pop("report", None):
        print("\n" + report.with_suffix(".txt").read_text(encoding="utf-8"))
    print("\nYour files:")
    for kind, path in results.items():
        print(f"  {kind:5s} {path}")
