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
    opts.images_scale = 2.0             # figures saved at about 144 dpi x2
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})
    log("  running Docling layout analysis (first run downloads models)")
    result = converter.convert(searchable_pdf)
    doc = result.document

    out_dir.mkdir(parents=True, exist_ok=True)
    md = out_dir / "book.md"
    doc.save_as_markdown(md, artifacts_dir=Path("images"), image_mode=ImageRefMode.REFERENCED)
    return md
