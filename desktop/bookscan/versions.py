"""Other versions of a book that is already digitized, made from its saved Markdown
and images, without reading the photos again.

The master copy (digital/book.md) keeps every table twice, between markers:

    <!-- table -->
    ![Table](images/p001_table2.png)
    | Terrain | Cost | ... |
    <!-- /table -->

so a version can show tables as real tables, as pictures, or both, and can leave
pictures out entirely.
"""
from __future__ import annotations

import re
import shutil
from dataclasses import dataclass
from pathlib import Path

from .export import CSS, to_epub, to_html

TABLE_BLOCK = re.compile(r"<!--\s*table\s*-->(.*?)<!--\s*/table\s*-->", re.S)
IMAGE_LINE = re.compile(r"^\s*!\[[^\]]*\]\([^)]*\)\s*$", re.M)


@dataclass
class VersionOptions:
    images: bool = True          # keep pictures, maps and diagrams
    tables: str = "both"         # "table" (real tables), "image" (pictures of them) or "both"
    formats: tuple[str, ...] = ("epub", "html", "md", "pdf")

    def name(self) -> str:
        parts = ["with pictures" if self.images else "text only"]
        parts.append({"table": "tables as text", "image": "tables as pictures", "both": "tables as text and pictures"}[self.tables])
        return ", ".join(parts)

    def slug(self) -> str:
        return f"{'pictures' if self.images else 'text-only'}_tables-{self.tables}"


def transform(md: str, opts: VersionOptions) -> str:
    """Apply the options to the master Markdown."""
    tables: list[str] = []

    def keep_table(m):
        body = m.group(1)
        img = "\n".join(IMAGE_LINE.findall(body)).strip()
        text = IMAGE_LINE.sub("", body).strip()
        if opts.tables == "table":
            out = text or img  # a table read only as a picture stays a picture
        elif opts.tables == "image":
            out = img
        else:
            out = f"{img}\n\n{text}"
        tables.append(out.strip())
        return f"\n\n@@TABLE{len(tables) - 1}@@\n\n"

    md = TABLE_BLOCK.sub(keep_table, md)
    if not opts.images:
        md = IMAGE_LINE.sub("", md)
    for i, t in enumerate(tables):
        md = md.replace(f"@@TABLE{i}@@", t)
    return re.sub(r"\n{3,}", "\n\n", md)


def make_version(digital_dir: Path, out_dir: Path, title: str, lang: str, opts: VersionOptions) -> dict[str, Path]:
    """Write one version (EPUB, HTML, Markdown, PDF as asked) into out_dir."""
    master = digital_dir / "book.md"
    text = transform(master.read_text(encoding="utf-8"), opts)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    used = set(re.findall(r"\]\((images/[^)]+)\)", text))
    if used:
        (out_dir / "images").mkdir()
        for rel in used:
            src = digital_dir / rel
            if src.exists():
                shutil.copy2(src, out_dir / rel)
    md = out_dir / "book.md"
    md.write_text(text, encoding="utf-8")
    res: dict[str, Path] = {"md": md}
    full_title = f"{title} ({opts.name()})"
    if "html" in opts.formats or "pdf" in opts.formats:
        res["html"] = to_html(md, title)
    if "epub" in opts.formats:
        res["epub"] = to_epub(md, out_dir / f"{_safe(title)} - {opts.name()}.epub", full_title, lang)
    if "pdf" in opts.formats:
        res["pdf"] = to_pdf(res["html"], out_dir / f"{_safe(title)} - {opts.name()}.pdf")
    if "html" not in opts.formats:
        res.pop("html").unlink()
    if "md" not in opts.formats:
        res.pop("md")
    return res


def to_pdf(html_file: Path, pdf: Path) -> Path:
    """A clean reflowed PDF (A4) of the text version, made with PyMuPDF."""
    import pymupdf
    html = html_file.read_text(encoding="utf-8")
    body = re.search(r"<body>(.*)</body>", html, re.S)
    body_html = body.group(1) if body else html
    css = CSS.split("@media")[0] + "body{font-family:serif;font-size:11pt} img{max-width:100%}"
    story = pymupdf.Story(html=body_html, user_css=css, archive=pymupdf.Archive(str(html_file.parent)))
    writer = pymupdf.DocumentWriter(str(pdf))
    page = pymupdf.paper_rect("a4")
    where = page + (50, 50, -50, -50)
    more = True
    while more:
        dev = writer.begin_page(page)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
    writer.close()
    return pdf


def _safe(title: str) -> str:
    return re.sub(r"[^\w\- ]", "", title).strip() or "Book"
