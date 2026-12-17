package app.bookscan

import java.io.File
import java.util.UUID
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Other versions of a book that is already digitized (for example text only, or tables
 * shown another way), made from its saved book.md and images without reading the photos again.
 *
 * Books processed on the server keep each table twice, between markers:
 *     <!-- table -->  ![Table](images/...png)  | a | b |  <!-- /table -->
 * The same format and rules as the desktop app's versions.py.
 */
data class VersionOptions(
    val images: Boolean = true,
    val tables: String = "both",                      // "table", "image" or "both"
    val formats: Set<String> = setOf("epub", "html"), // "epub", "html" (zip with images), "md"
) {
    fun name(): String = listOf(
        if (images) "with pictures" else "text only",
        when (tables) { "table" -> "tables as text"; "image" -> "tables as pictures"; else -> "tables as text and pictures" },
    ).joinToString(", ")

    fun slug() = "${if (images) "pictures" else "text-only"}_tables-$tables"
}

data class BookVersion(val name: String, val dir: File, val files: List<File>)

object Versions {
    private val TABLE_BLOCK = Regex("<!--\\s*table\\s*-->(.*?)<!--\\s*/table\\s*-->", RegexOption.DOT_MATCHES_ALL)
    private val IMAGE_LINE = Regex("^\\s*!\\[[^\\]]*\\]\\([^)]*\\)\\s*$", RegexOption.MULTILINE)
    private val IMAGE = Regex("^!\\[([^\\]]*)\\]\\(([^)]*)\\)$")
    private val PAGE = Regex("^<!--\\s*page\\s+(\\d+)\\s*-->$")

    fun hasMaster(book: Book) = File(book.outDir, "book.md").exists()

    fun transform(md: String, opts: VersionOptions): String {
        val tables = mutableListOf<String>()
        var text = TABLE_BLOCK.replace(md) { m ->
            val body = m.groupValues[1]
            val img = IMAGE_LINE.findAll(body).joinToString("\n") { it.value.trim() }
            val txt = IMAGE_LINE.replace(body, "").trim()
            tables += when (opts.tables) { "table" -> txt; "image" -> img; else -> "$img\n\n$txt" }.trim()
            "\n\n@@TABLE${tables.size - 1}@@\n\n"
        }
        if (!opts.images) text = IMAGE_LINE.replace(text, "")
        tables.forEachIndexed { i, t -> text = text.replace("@@TABLE$i@@", t) }
        return text.replace(Regex("\n{3,}"), "\n\n")
    }

    /** Existing versions of a book, newest settings first. */
    fun list(book: Book): List<BookVersion> =
        File(book.outDir, "versions").listFiles()?.filter { File(it, "name.txt").exists() }?.sortedBy { it.name }?.map { dir ->
            BookVersion(File(dir, "name.txt").readText(), dir,
                dir.listFiles()?.filter { it.extension in setOf("epub", "zip", "md") }?.sortedBy { it.extension }.orEmpty())
        }.orEmpty()

    fun make(book: Book, opts: VersionOptions): BookVersion {
        val src = book.outDir
        val md = transform(File(src, "book.md").readText(), opts)
        val dir = File(src, "versions/${opts.slug()}")
        dir.deleteRecursively(); dir.mkdirs()
        val used = Regex("\\]\\((images/[^)]+)\\)").findAll(md).map { it.groupValues[1] }.toSortedSet()
        used.forEach { rel -> File(src, rel).takeIf { it.exists() }?.copyTo(File(dir, rel), overwrite = true) }

        val safe = book.title.replace(Regex("[^\\w\\- ]"), "").trim().ifEmpty { "Book" }
        val base = "$safe - ${opts.name()}"
        val chapters = chapters(md)
        val files = mutableListOf<File>()
        if ("md" in opts.formats) files += File(dir, "$base.md").apply { writeText(md) }
        if ("html" in opts.formats) {
            val html = """<!DOCTYPE html><html lang="${book.language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(book.title)}</title>
<style>${Exporters.CSS}</style></head><body>
${chapters.joinToString("\n") { it.html }}
</body></html>"""
            val zip = File(dir, "$base (html).zip")
            ZipOutputStream(zip.outputStream()).use { z ->
                z.put("book.html", html.toByteArray())
                z.put("book.md", md.toByteArray())
                used.forEach { rel -> File(dir, rel).takeIf { it.exists() }?.let { z.put(rel, it.readBytes()) } }
            }
            files += zip
        }
        if ("epub" in opts.formats) files += epub(book, File(dir, "$base.epub"), "${book.title} (${opts.name()})", chapters, used.map { File(dir, it) }.filter { it.exists() })
        File(dir, "name.txt").writeText(opts.name())
        return BookVersion(opts.name(), dir, files)
    }

    // ------------------------------------------------------------ Markdown to XHTML

    private class Chapter(val title: String, val html: String, val headings: List<String>)

    /** Splits on the page markers and turns each page's Markdown into XHTML. */
    private fun chapters(md: String): List<Chapter> {
        val pages = mutableListOf<Pair<String, MutableList<String>>>("" to mutableListOf())
        for (block in md.split(Regex("\n\\s*\n"))) {
            val b = block.trim()
            if (b.isEmpty()) continue
            val page = PAGE.find(b)
            if (page != null) pages += "Page ${page.groupValues[1]}" to mutableListOf() else pages.last().second.add(b)
        }
        return pages.filter { it.second.isNotEmpty() }.mapIndexed { i, (title, blocks) ->
            val heads = mutableListOf<String>()
            val html = blocks.joinToString("\n") { b -> block(b, heads) }
            Chapter(title.ifEmpty { "Page ${i + 1}" }, html, heads)
        }
    }

    private fun block(b: String, heads: MutableList<String>): String {
        if (b.startsWith("<!--")) return ""
        Regex("^(#{1,6})\\s+(.*)$").find(b)?.takeIf { !b.contains('\n') }?.let {
            val level = it.groupValues[1].length
            heads += it.groupValues[2]
            return "<h$level id=\"h${heads.size - 1}\">${inline(it.groupValues[2])}</h$level>"
        }
        val lines = b.lines()
        if (lines.all { IMAGE.matches(it.trim()) }) return lines.joinToString("\n") {
            val m = IMAGE.find(it.trim())!!
            "<figure><img src=\"${esc(m.groupValues[2])}\" alt=\"${esc(m.groupValues[1])}\"/></figure>"
        }
        if (lines.size >= 2 && lines.all { it.trim().startsWith("|") } && Regex("^\\|?\\s*:?-{3,}").containsMatchIn(lines[1].trim())) {
            fun cells(l: String) = l.trim().removePrefix("|").removeSuffix("|").split(Regex("(?<!\\\\)\\|")).map { it.trim().replace("\\|", "|") }
            val head = cells(lines[0]).joinToString("") { "<th>${inline(it)}</th>" }
            val rows = lines.drop(2).joinToString("\n") { r -> "<tr>" + cells(r).joinToString("") { "<td>${inline(it)}</td>" } + "</tr>" }
            return "<table><thead><tr>$head</tr></thead><tbody>\n$rows\n</tbody></table>"
        }
        return "<p>${inline(lines.joinToString(" ") { it.trim() })}</p>"
    }

    private fun inline(s: String) = esc(s)
        .replace(Regex("\\*\\*(.+?)\\*\\*"), "<strong>$1</strong>")
        .replace(Regex("(?<![\\w*])\\*(?!\\s)(.+?)(?<!\\s)\\*(?![\\w*])"), "<em>$1</em>")

    // ------------------------------------------------------------ EPUB

    private fun epub(book: Book, file: File, title: String, chapters: List<Chapter>, images: List<File>): File {
        val names = chapters.indices.map { "c%04d.xhtml".format(it + 1) }
        val toc = StringBuilder()
        chapters.forEachIndexed { i, c -> c.headings.forEachIndexed { n, h -> toc.append("<li><a href=\"${names[i]}#h$n\">${inline(h)}</a></li>\n") } }
        if (toc.isEmpty()) chapters.forEachIndexed { i, c -> toc.append("<li><a href=\"${names[i]}\">${esc(c.title)}</a></li>\n") }
        val lang = book.language
        fun xhtml(t: String, body: String) = """<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="$lang" xml:lang="$lang">
<head><meta charset="utf-8"/><title>${esc(t)}</title><link rel="stylesheet" href="style.css"/></head>
<body>
$body
</body></html>"""
        ZipOutputStream(file.outputStream()).use { z ->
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
            z.put("OEBPS/style.css", (Exporters.CSS + "table{border-collapse:collapse;margin:1em 0}th,td{border:1px solid #999;padding:.3em .5em}").toByteArray())
            chapters.forEachIndexed { i, c -> z.put("OEBPS/${names[i]}", xhtml(c.title, c.html).toByteArray()) }
            z.put("OEBPS/nav.xhtml", xhtml("Contents", "<nav epub:type=\"toc\" id=\"toc\"><h1>Contents</h1><ol>\n$toc</ol></nav>").toByteArray())
            images.forEach { z.put("OEBPS/images/${it.name}", it.readBytes()) }
            val manifest = StringBuilder()
            manifest.append("<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n")
            manifest.append("<item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>\n")
            names.forEachIndexed { i, c -> manifest.append("<item id=\"c$i\" href=\"$c\" media-type=\"application/xhtml+xml\"/>\n") }
            images.forEachIndexed { i, f ->
                val type = when (f.extension.lowercase()) { "png" -> "image/png"; "gif" -> "image/gif"; "webp" -> "image/webp"; else -> "image/jpeg" }
                manifest.append("<item id=\"img$i\" href=\"images/${esc(f.name)}\" media-type=\"$type\"/>\n")
            }
            val spine = names.indices.joinToString("\n") { "<itemref idref=\"c$it\"/>" }
            z.put("OEBPS/content.opf", """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:${UUID.nameUUIDFromBytes((book.id + file.name).toByteArray())}</dc:identifier>
<dc:title>${esc(title)}</dc:title><dc:language>$lang</dc:language>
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

    private fun ZipOutputStream.put(name: String, bytes: ByteArray) {
        putNextEntry(ZipEntry(name)); write(bytes); closeEntry()
    }

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
}
