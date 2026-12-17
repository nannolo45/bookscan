package app.bookscan

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.pdf.PdfDocument
import java.io.File
import java.util.UUID
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class Exporters(private val book: Book, private val out: File) {

    private val safeTitle = book.title.replace(Regex("[^\\w\\- ]"), "").trim().ifEmpty { "Book" }

    /**
     * Searchable PDF: each page is the cleaned photo, with the recognized text drawn
     * underneath it. The text is hidden by the picture but can be searched, selected and copied.
     */
    fun pdf(pages: List<PageResult>): File {
        val file = File(out, "$safeTitle.pdf")
        val doc = PdfDocument()
        val textPaint = Paint().apply { color = Color.BLACK; isAntiAlias = true }
        pages.forEachIndexed { i, p ->
            val pageW = 595 // A4 width in points
            val pageH = (pageW.toFloat() * p.height / p.width).toInt()
            val page = doc.startPage(PdfDocument.PageInfo.Builder(pageW, pageH, i + 1).create())
            val c = page.canvas
            val s = pageW.toFloat() / p.width
            for (line in p.lines) {
                val box = RectF(line.box.left * s, line.box.top * s, line.box.right * s, line.box.bottom * s)
                textPaint.textSize = box.height() * 0.85f
                textPaint.textScaleX = 1f
                val natural = textPaint.measureText(line.text)
                if (natural > 0) textPaint.textScaleX = box.width() / natural
                c.drawText(line.text, box.left, box.bottom - box.height() * 0.2f, textPaint)
            }
            val bmp = BitmapFactory.decodeFile(p.image.path)
            c.drawBitmap(bmp, null, Rect(0, 0, pageW, pageH), null)
            bmp.recycle()
            doc.finishPage(page)
        }
        file.outputStream().use { doc.writeTo(it) }
        doc.close()
        return file
    }

    /** Markdown and a stand-alone HTML page, zipped with their images. */
    fun htmlZip(pages: List<PageResult>): File {
        val md = StringBuilder("# ${book.title}\n\n")
        pages.forEachIndexed { i, p ->
            md.append("<!-- page ${i + 1} -->\n\n")
            for (item in p.items) md.append(
                when (item) {
                    is Item.Heading -> "#".repeat(item.level) + " " + item.text
                    is Item.Paragraph -> item.text
                    is Item.Figure -> "![](images/${item.file.name})"
                }
            ).append("\n\n")
        }
        File(out, "book.md").writeText(md.toString())
        File(out, "book.html").writeText(
            """<!DOCTYPE html><html lang="${book.language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(book.title)}</title>
<style>$CSS</style></head><body>
<h1>${esc(book.title)}</h1>
${bodyHtml(pages, "images/")}
</body></html>"""
        )
        val zip = File(out, "$safeTitle (text and images).zip")
        ZipOutputStream(zip.outputStream()).use { z ->
            z.put("book.html", File(out, "book.html").readBytes())
            z.put("book.md", File(out, "book.md").readBytes())
            File(out, "images").listFiles()?.sortedBy { it.name }?.forEach { z.put("images/${it.name}", it.readBytes()) }
        }
        return zip
    }

    /** EPUB 3 e-book: one chapter per page, headings in the table of contents. */
    fun epub(pages: List<PageResult>): File {
        val file = File(out, "$safeTitle.epub")
        val images = File(out, "images").listFiles()?.sortedBy { it.name } ?: emptyList()
        val chapters = pages.indices.map { "page_%04d.xhtml".format(it + 1) }
        val toc = StringBuilder()
        pages.forEachIndexed { i, p ->
            p.items.filterIsInstance<Item.Heading>().forEachIndexed { n, h ->
                toc.append("<li><a href=\"${chapters[i]}#h$n\">${esc(h.text)}</a></li>\n")
            }
        }
        if (toc.isEmpty()) chapters.forEachIndexed { i, c -> toc.append("<li><a href=\"$c\">Page ${i + 1}</a></li>\n") }

        ZipOutputStream(file.outputStream()).use { z ->
            // The mimetype entry must come first and be stored uncompressed.
            val mime = "application/epub+zip".toByteArray()
            z.putNextEntry(ZipEntry("mimetype").apply {
                method = ZipEntry.STORED; size = mime.size.toLong(); compressedSize = size
                crc = CRC32().apply { update(mime) }.value
            })
            z.write(mime); z.closeEntry()
            z.put("META-INF/container.xml", """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>""".toByteArray())
            z.put("OEBPS/style.css", CSS.toByteArray())
            pages.forEachIndexed { i, p ->
                z.put("OEBPS/${chapters[i]}", xhtml("Page ${i + 1}", bodyHtml(listOf(p), "images/", anchors = true)).toByteArray())
            }
            z.put("OEBPS/nav.xhtml", xhtml("Contents", "<nav epub:type=\"toc\" id=\"toc\"><h1>Contents</h1><ol>\n$toc</ol></nav>").toByteArray())
            images.forEach { z.put("OEBPS/images/${it.name}", it.readBytes()) }
            val manifest = StringBuilder()
            manifest.append("<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n")
            manifest.append("<item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>\n")
            chapters.forEachIndexed { i, c -> manifest.append("<item id=\"c$i\" href=\"$c\" media-type=\"application/xhtml+xml\"/>\n") }
            images.forEachIndexed { i, f -> manifest.append("<item id=\"img$i\" href=\"images/${f.name}\" media-type=\"image/jpeg\"/>\n") }
            val spine = chapters.indices.joinToString("\n") { "<itemref idref=\"c$it\"/>" }
            z.put("OEBPS/content.opf", """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:${UUID.nameUUIDFromBytes(book.id.toByteArray())}</dc:identifier>
<dc:title>${esc(book.title)}</dc:title><dc:language>${book.language}</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
</metadata>
<manifest>
$manifest</manifest>
<spine>
$spine
</spine>
</package>""".toByteArray())
        }
        return file
    }

    private fun bodyHtml(pages: List<PageResult>, imgPrefix: String, anchors: Boolean = false): String {
        val sb = StringBuilder()
        for (p in pages) {
            var h = 0
            for (item in p.items) sb.append(
                when (item) {
                    is Item.Heading -> {
                        val id = if (anchors) " id=\"h${h++}\"" else ""
                        "<h${item.level}$id>${esc(item.text)}</h${item.level}>"
                    }
                    is Item.Paragraph -> "<p>${esc(item.text)}</p>"
                    is Item.Figure -> "<figure><img src=\"$imgPrefix${item.file.name}\" alt=\"\" width=\"${item.width}\" height=\"${item.height}\"/></figure>"
                }
            ).append('\n')
        }
        return sb.toString()
    }

    private fun xhtml(title: String, body: String) = """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${book.language}" xml:lang="${book.language}">
<head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" href="style.css"/></head>
<body>
$body
</body></html>"""

    private fun ZipOutputStream.put(name: String, bytes: ByteArray) {
        putNextEntry(ZipEntry(name)); write(bytes); closeEntry()
    }

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    companion object {
        const val CSS = "body{max-width:46em;margin:1.5em auto;padding:0 1em;font:1.05em/1.55 Georgia,serif;color:#222}" +
            "img{max-width:100%;height:auto;display:block;margin:1em auto}figure{margin:1em 0}" +
            "h1,h2,h3{font-family:sans-serif;line-height:1.2}"
    }
}
