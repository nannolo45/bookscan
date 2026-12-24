package app.bookscan

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/** One book on disk: files/books/<id>/ with meta.json, pages/ and out/. */
data class Book(
    val id: String,
    val title: String,
    val language: String,
    val dir: File,
    /** The last [sheet] pages are a separate reference sheet: they get a PDF of their own. */
    val sheet: Int = 0,
    /** "general", or "chess": moves and diagrams are read as chess, and the server makes a file for the Chess Books app. */
    val kind: String = "general",
) {
    val isChess get() = kind == "chess"
    /** The .zip that the Chess Books app opens, made by the server. */
    val chessFile get() = outDir.listFiles { f -> f.name.endsWith("(Chess Books).zip") }?.firstOrNull()
    val pagesDir get() = File(dir, "pages")
    val outDir get() = File(dir, "out")
    fun pages(): List<File> =
        pagesDir.listFiles { f -> f.extension == "jpg" }?.sortedBy { it.name } ?: emptyList()
    fun isDigitized() = File(outDir, ".done").exists()
    fun markDigitized() = File(outDir, ".done").writeText("ok")
    /** The digitizing report the server made: what was read and what didn't work out. */
    val report get() = File(outDir, "report.json")

    /** Marks the pages that are plain camera photos, not already cropped by the document scanner: one SHA-256
     *  per line, so that it still fits when pages move. Older versions wrote only "1": some page is one. */
    private val rawMarker get() = File(dir, "raw_photos")
    private fun rawLines() = rawMarker.takeIf { it.exists() }?.readLines()?.map { it.trim() }?.filter { it.isNotEmpty() }?.toSet() ?: emptySet()
    fun addRaw(pages: List<File>) { rawMarker.writeText((rawLines() + pages.map { it.sha256() }).joinToString("\n")) }

    /** The PDFs that pages come from, by SHA-256. */
    val pdfsDir get() = File(dir, "pdfs")
    fun pdf(sha: String) = File(pdfsDir, "$sha.pdf")
    private val pdfIndex get() = File(dir, "pdf_pages.json")
    /** Page picture (its SHA-256, so it still fits when pages move) -> the PDF page it shows. */
    fun pdfPages(): Map<String, PdfPage> =
        pdfIndex.takeIf { it.exists() }?.let { JSONObject(it.readText()).toPdfPages() }?.filterValues { pdf(it.pdf).exists() } ?: emptyMap()
    fun addPdfPages(pages: Map<String, PdfPage>) {
        val j = JSONObject()
        (pdfPages() + pages).forEach { (sha, p) -> j.put(sha, p.toJson()) }
        pdfIndex.writeText(j.toString())
    }

    /** Which pages (their SHA-256, in order) the server should still crop, as page numbers; null if only an
     *  older version of the app marked them, so it isn't known which. */
    fun rawPages(shas: List<String>): List<Int>? {
        val raw = rawLines()
        return if ("1" in raw) null else shas.indices.filter { shas[it] in raw }.map { it + 1 }
    }
}

fun File.sha256(): String = inputStream().use { input ->
    val md = MessageDigest.getInstance("SHA-256")
    val buf = ByteArray(64 * 1024)
    while (true) { val n = input.read(buf); if (n < 0) break; md.update(buf, 0, n) }
    md.digest().joinToString("") { "%02x".format(it) }
}

class BookStore(private val context: Context) {
    private val root = File(context.filesDir, "books").apply { mkdirs() }

    fun list(): List<Book> =
        root.listFiles()?.filter { it.isDirectory }?.mapNotNull { load(it) }
            ?.sortedByDescending { it.dir.lastModified() } ?: emptyList()

    fun get(id: String): Book? = load(File(root, id))

    fun create(title: String): Book {
        val dir = File(root, UUID.randomUUID().toString().take(8))
        dir.mkdirs()
        val book = Book(dir.name, title, "en", dir)
        save(book)
        book.pagesDir.mkdirs()
        return book
    }

    fun save(book: Book) {
        File(book.dir, "meta.json").writeText(
            JSONObject().put("title", book.title).put("language", book.language).put("sheet", book.sheet).put("kind", book.kind).toString()
        )
    }

    fun delete(book: Book) = book.dir.deleteRecursively()

    /** Copy scanned or imported images into the book, after the existing pages. */
    /** [raw]: camera photos (not from the document scanner) that the server should still crop and straighten. */
    fun addPages(book: Book, uris: List<Uri>, raw: Boolean = false) {
        book.pagesDir.mkdirs()
        val added = mutableListOf<File>()
        var n = (book.pages().lastOrNull()?.nameWithoutExtension?.toIntOrNull() ?: 0)
        for (uri in uris) {
            n += 1
            val target = File(book.pagesDir, "%04d.jpg".format(n))
            context.contentResolver.openInputStream(uri)?.use { input ->
                target.outputStream().use { input.copyTo(it) }
            }
            uprightJpeg(target)
            if (target.exists()) added += target
        }
        if (raw) book.addRaw(added)
        File(book.outDir, ".done").delete() // pages changed: needs digitizing again
    }

    /** Rescan: page [index] is replaced by the new image(s), which take its place in the book. */
    fun replacePage(book: Book, index: Int, uris: List<Uri>) {
        val pages = book.pages().toMutableList()
        if (index !in pages.indices || uris.isEmpty()) return
        val fresh = uris.mapIndexedNotNull { k, uri ->
            val f = File(book.pagesDir, "new_$k.part")
            context.contentResolver.openInputStream(uri)?.use { input -> f.outputStream().use { input.copyTo(it) } }
            uprightJpeg(f)
            f.takeIf { it.exists() }
        }
        if (fresh.isEmpty()) return
        pages.removeAt(index).delete()
        pages.addAll(index, fresh)
        val tmp = pages.mapIndexed { i, f -> File(book.pagesDir, "tmp_$i").also { f.renameTo(it) } }
        tmp.forEachIndexed { i, f -> f.renameTo(File(book.pagesDir, "%04d.jpg".format(i + 1))) }
        File(book.outDir, ".done").delete()
    }

    fun deletePage(book: Book, page: File) {
        page.delete()
        renumber(book)
        File(book.outDir, ".done").delete()
    }

    fun movePage(book: Book, from: Int, to: Int) {
        val pages = book.pages().toMutableList()
        if (from !in pages.indices || to !in pages.indices) return
        pages.add(to, pages.removeAt(from))
        val tmp = pages.mapIndexed { i, f -> File(book.pagesDir, "tmp_$i").also { f.renameTo(it) } }
        tmp.forEachIndexed { i, f -> f.renameTo(File(book.pagesDir, "%04d.jpg".format(i + 1))) }
        File(book.outDir, ".done").delete()
    }

    /** Camera photos often store rotation as an EXIF tag; bake it into the pixels. */
    private fun uprightJpeg(file: File) {
        val degrees = runCatching { ExifInterface(file).rotationDegrees }.getOrDefault(0)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0) { file.delete(); return } // not an image we can read
        if (degrees == 0) return
        val decoded = BitmapFactory.decodeFile(file.path) ?: return
        val m = Matrix().apply { postRotate(degrees.toFloat()) }
        val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
        file.outputStream().use { rotated.compress(Bitmap.CompressFormat.JPEG, 92, it) }
        rotated.recycle(); decoded.recycle()
    }

    private fun renumber(book: Book) {
        book.pages().forEachIndexed { i, f -> f.renameTo(File(book.pagesDir, "%04d.jpg".format(i + 1))) }
    }

    private fun load(dir: File): Book? {
        val meta = File(dir, "meta.json")
        if (!meta.exists()) return null
        val j = JSONObject(meta.readText())
        return Book(dir.name, j.optString("title", "Book"), j.optString("language", "en"), dir, j.optInt("sheet", 0), j.optString("kind", "general"))
    }
}
