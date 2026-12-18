"""Optional high-quality extraction engine using Docling (IBM, open source).

Docling runs AI layout models on the searchable PDF: it finds headings,
paragraphs, captions, sidebars, figures and tables, puts them in reading order,
and rebuilds tables as real tables. Install with: pip install docling
The first run downloads its models (a few hundred MB).
"""
from __future__ import annotations

from pathlib import Path


def available() -> bool:
    try:
        import docling  # noqa: F401
        return True
    except ImportError:
        return False


def extract_book(searchable_pdf: Path, out_dir: Path, languages: str, log=print) -> Path:
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption
    from docling_core.types.doc import ImageRefMode

    opts = PdfPipelineOptions()
    opts.do_ocr = False                 # the PDF already has Tesseract's text layer
    opts.do_table_structure = True
    opts.table_structure_options.do_cell_matching = True
    opts.generate_picture_images = True
    opts.generate_table_images = True    # keep a picture of every table too
    opts.images_scale = 4.0             # pictures and tables saved at about 300 dpi
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})
    log("  running Docling layout analysis (first run downloads models)")
    result = converter.convert(searchable_pdf)
    doc = result.document

    out_dir.mkdir(parents=True, exist_ok=True)
    md = out_dir / "book.md"
    doc.save_as_markdown(md, artifacts_dir=Path("images"), image_mode=ImageRefMode.REFERENCED)
    _mark_tables(md, doc, out_dir)
    return md


def _mark_tables(md: Path, doc, out_dir: Path) -> None:
    """Wrap each table in <!-- table --> markers with a picture of it, so versions can
    show tables as text, as pictures, or both (see versions.py)."""
    import re
    text = md.read_text(encoding="utf-8")
    blocks = list(re.finditer(r"(?:^\|.*\|[ \t]*\n?)+", text, re.M))
    tables = list(getattr(doc, "tables", []))
    (out_dir / "images").mkdir(exist_ok=True)
    out, last = [], 0
    for i, m in enumerate(blocks):
        img_md = ""
        if i < len(tables):
            try:
                im = tables[i].get_image(doc)
                if im is not None:
                    name = f"table_{i + 1:03d}.png"
                    im.save(out_dir / "images" / name)
                    img_md = f"![Table](images/{name})\n\n"
            except Exception:
                pass
        out.append(text[last:m.start()])
        out.append(f"<!-- table -->\n\n{img_md}{m.group(0).rstrip()}\n\n<!-- /table -->\n")
        last = m.end()
    out.append(text[last:])
    md.write_text("".join(out), encoding="utf-8")
