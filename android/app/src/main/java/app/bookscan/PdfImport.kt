package app.bookscan

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import kotlin.math.max

/**
 * Books that already are PDFs. Every page becomes a page picture of the book, and the PDF is kept next to them:
 * the server opens it itself, because a typeset PDF also has the printed characters, which help to read moves.
 */
object PdfImport {
    private const val LONG_SIDE = 2200

    /** The file's name without .pdf, as a first title. */
    fun title(context: Context, uri: Uri): String = runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }.getOrNull().orEmpty().replace(Regex("\\.pdf$", RegexOption.IGNORE_CASE), "").replace('_', ' ').trim()

    /** "12-40, 55" -> page numbers; nothing means all pages. The same rules as parse_pages() on the server. */
    fun parsePages(text: String, count: Int): List<Int> {
        if (text.isBlank()) return (1..count).toList()
        val pages = linkedSetOf<Int>()
        for (part in text.split(',', ';').map { it.trim() }.filter { it.isNotEmpty() }) {
            val m = Regex("(\\d{1,6})\\s*(?:([-–])\\s*(\\d{0,6}))?").matchEntire(part)
                ?: throw IOException("\"$part\" is not a page number. Write pages like 12-40, 55.")
            val first = m.groupValues[1].toInt()
            val last = if (m.groupValues[2].isEmpty()) first else m.groupValues[3].toIntOrNull() ?: count
            pages += max(1, first)..minOf(last, count)
        }
        if (pages.isEmpty()) throw IOException("This PDF has only $count pages.")
        return pages.toList()
    }

    /** Adds pages of the PDF after the book's own. [onPage] gets (pages done, pages in all). */
    fun add(context: Context, book: Book, uri: Uri, pages: String, onPage: (Int, Int) -> Unit) {
        val upload = File(book.dir, "upload.pdf")
        val made = mutableListOf<File>()
        try {
            (context.contentResolver.openInputStream(uri) ?: throw IOException("The PDF could not be opened."))
                .use { input -> upload.outputStream().use { input.copyTo(it) } }
            val index = linkedMapOf<String, Int>()
            ParcelFileDescriptor.open(upload, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                val renderer = try { PdfRenderer(fd) } catch (e: SecurityException) {
                    throw IOException("This PDF is protected with a password. Save a copy without one and use that.")
                } catch (e: IOException) { throw IOException("This file could not be opened as a PDF.") }
                renderer.use { r ->
                    val numbers = parsePages(pages, r.pageCount)
                    book.pagesDir.mkdirs()
                    val start = book.pages().lastOrNull()?.nameWithoutExtension?.toIntOrNull() ?: 0
                    numbers.forEachIndexed { i, n ->
                        val target = File(book.pagesDir, "%04d.jpg".format(start + i + 1))
                        made += target
                        r.openPage(n - 1).use { page ->
                            val scale = LONG_SIDE.toFloat() / max(page.width, page.height)
                            val bmp = Bitmap.createBitmap(max(1, (page.width * scale).toInt()), max(1, (page.height * scale).toInt()),
                                Bitmap.Config.ARGB_8888)
                            bmp.eraseColor(Color.WHITE)
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                            target.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 88, it) }
                            bmp.recycle()
                        }
                        index[target.sha256()] = n
                        onPage(i + 1, numbers.size)
                    }
                }
            }
            val sha = upload.sha256()
            book.pdfsDir.mkdirs()
            if (!upload.renameTo(book.pdf(sha))) throw IOException("The PDF could not be saved.")
            book.addPdfPages(index.mapValues { PdfPage(sha, it.value) })
            File(book.outDir, ".done").delete()
        } catch (e: Exception) {
            made.forEach { it.delete() }
            throw e
        } finally {
            upload.delete()
        }
    }
}

/** Where a page picture comes from: the PDF's SHA-256 and its page number, from 1. */
data class PdfPage(val pdf: String, val number: Int) {
    fun toJson(): JSONArray = JSONArray().put(pdf).put(number)
    companion object { fun of(a: JSONArray) = PdfPage(a.getString(0), a.getInt(1)) }
}

internal fun JSONObject.toPdfPages(): Map<String, PdfPage> = keys().asSequence().associateWith { PdfPage.of(getJSONArray(it)) }
