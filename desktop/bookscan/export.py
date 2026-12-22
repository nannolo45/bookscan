"""HTML and EPUB from the book's Markdown, written in Python (no Pandoc needed)."""
from __future__ import annotations

import html
import re
import uuid
import zipfile
from pathlib import Path

import markdown

CSS = """body{max-width:46em;margin:2em auto;padding:0 1em;font:17px/1.55 Georgia,serif;color:#222}
img{max-width:100%;height:auto;display:block;margin:1em auto}
table{border-collapse:collapse;margin:1em 0}th,td{border:1px solid #999;padding:.3em .6em}
h1,h2,h3{font-family:system-ui,sans-serif;line-height:1.2}
@media (prefers-color-scheme: dark){body{background:#16181c;color:#e6e4de}th,td{border-color:#555}}
"""

PAGE_MARK = re.compile(r"<!--\s*page\s+(\d+)\s*-->")


def _body(md_text: str) -> str:
    md_text = re.sub(r"\A---\n.*?\n---\n", "", md_text, flags=re.S)  # front matter
    return markdown.markdown(md_text, extensions=["tables", "fenced_code", "attr_list"], output_format="xhtml")


def to_html(md: Path, title: str) -> Path:
    out = md.with_suffix(".html")
    (md.parent / "style.css").write_text(CSS, encoding="utf-8")
    out.write_text(
        f"<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        f"<title>{html.escape(title)}</title><link rel=\"stylesheet\" href=\"style.css\"></head><body>\n"
        f"<h1>{html.escape(title)}</h1>\n{_body(md.read_text(encoding='utf-8'))}\n</body></html>\n",
        encoding="utf-8")
    return out


def to_epub(md: Path, epub: Path, title: str, lang: str = "en") -> Path:
    text = re.sub(r"\A---\n.*?\n---\n", "", md.read_text(encoding="utf-8"), flags=re.S)
    parts = [p for p in PAGE_MARK.split(text)]
    # split() gives [before, n1, text1, n2, text2, ...]; keep one chapter per page
    chapters = []
    if len(parts) > 1:
        if parts[0].strip():
            chapters.append(parts[0])
        chapters += [parts[i + 1] for i in range(1, len(parts), 2)]
    else:
        chapters = [text]
    images = sorted((md.parent / "images").glob("*")) if (md.parent / "images").exists() else []
    images = [p for p in images if f"images/{p.name}" in text]  # only the pictures the book shows
    media = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml"}

    toc, files = [], []
    for i, ch in enumerate(chapters, 1):
        body = _body(ch)
        name = f"c{i:04d}.xhtml"
        n = 0

        def anchor(m):
            nonlocal n
            n += 1
            toc.append((name, f"h{n}", re.sub(r"<[^>]+>", "", m.group(2))))
            return f'<h{m.group(1)} id="h{n}">{m.group(2)}</h{m.group(1)}>'

        body = re.sub(r"<h([1-3])>(.*?)</h\1>", anchor, body)
        files.append((name, _xhtml(f"Page {i}", body, lang)))
    if not toc:
        toc = [(name, "", f"Page {i}") for i, (name, _) in enumerate(files, 1)]
    nav = "<nav epub:type=\"toc\" id=\"toc\"><h1>Contents</h1><ol>" + "".join(
        f'<li><a href="{f}{"#" + a if a else ""}">{html.escape(t)}</a></li>' for f, a, t in toc) + "</ol></nav>"

    manifest = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
                '<item id="css" href="style.css" media-type="text/css"/>']
    manifest += [f'<item id="c{i}" href="{n}" media-type="application/xhtml+xml"/>' for i, (n, _) in enumerate(files)]
    manifest += [f'<item id="img{i}" href="images/{p.name}" media-type="{media.get(p.suffix.lower(), "image/png")}"/>'
                 for i, p in enumerate(images)]
    spine = "".join(f'<itemref idref="c{i}"/>' for i in range(len(files)))
    opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, title)}</dc:identifier>
<dc:title>{html.escape(title)}</dc:title><dc:language>{lang}</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest>{''.join(manifest)}</manifest><spine>{spine}</spine></package>"""

    with zipfile.ZipFile(epub, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/nav.xhtml", _xhtml("Contents", nav, lang), compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/style.css", CSS, compress_type=zipfile.ZIP_DEFLATED)
        for name, content in files:
            z.writestr(f"OEBPS/{name}", content, compress_type=zipfile.ZIP_DEFLATED)
        for p in images:
            z.write(p, f"OEBPS/images/{p.name}", compress_type=zipfile.ZIP_DEFLATED)
    return epub


def _xhtml(title: str, body: str, lang: str) -> str:
    return (f'<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" '
            f'xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}" xml:lang="{lang}"><head><meta charset="utf-8"/>'
            f'<title>{html.escape(title)}</title><link rel="stylesheet" href="style.css"/></head><body>\n{body}\n</body></html>')
