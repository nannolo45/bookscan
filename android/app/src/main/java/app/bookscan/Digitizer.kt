package app.bookscan

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Rect
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.max
import kotlin.math.min

/** What one page turned into, in reading order. */
sealed class Item {
    data class Heading(val level: Int, val text: String) : Item()
    data class Paragraph(val text: String) : Item()
    data class Figure(val file: File, val width: Int, val height: Int) : Item()
}

/** A line of recognized text with its box in page-image pixels, for the PDF text layer. */
data class TextLine(val text: String, val box: Rect)

data class PageResult(
    val image: File,
    val width: Int,
    val height: Int,
    val items: List<Item>,
    val lines: List<TextLine>,
)

data class Progress(val stage: Int, val page: Int, val total: Int, val message: String)

class Digitizer(private val book: Book) {
    private val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

    suspend fun digitize(onProgress: (Progress) -> Unit): List<File> = withContext(Dispatchers.Default) {
        val pages = book.pages()
        require(pages.isNotEmpty()) { "This book has no pages yet." }
        val out = book.outDir.apply { deleteRecursively(); mkdirs() }
        val imagesDir = File(out, "images").apply { mkdirs() }

        val results = mutableListOf<PageResult>()
        pages.forEachIndexed { i, file ->
            onProgress(Progress(1, i + 1, pages.size, "Reading page ${i + 1} of ${pages.size}"))
            results += readPage(file, i + 1, imagesDir)
        }

        onProgress(Progress(2, pages.size, pages.size, "Building PDF, EPUB and HTML"))
        val exported = Exporters(book, out)
        listOf(
            exported.pdf(results),
            exported.epub(results),
            exported.htmlZip(results),
        ).also { recognizer.close() }
    }

    private suspend fun readPage(file: File, pageNo: Int, imagesDir: File): PageResult {
        val bmp = decodeScaled(file, 2600)
        val text = recognizer.process(InputImage.fromBitmap(bmp, 0)).await()

        val lines = text.textBlocks.flatMap { b -> b.lines.mapNotNull { l -> l.boundingBox?.let { TextLine(l.text, it) } } }
        val figures = Figures.find(bmp, lines.map { it.box })

        // Text blocks that sit inside a picture (labels on a map, counter values) belong to the picture.
        val blocks = text.textBlocks.filter { b ->
            val box = b.boundingBox ?: return@filter false
            figures.none { overlapFraction(box, it) > 0.6f }
        }
        val bodyHeight = blocks.flatMap { it.lines }.mapNotNull { it.boundingBox?.height() }
            .sorted().let { if (it.isEmpty()) 20 else it[it.size / 2] }

        data class Placed(val box: Rect, val item: Item)
        val placed = mutableListOf<Placed>()
        for (b in blocks) {
            val box = b.boundingBox ?: continue
            val t = joinLines(b)
            if (t.isBlank() || Regex("[\\divxlcIVXLC]{1,4}").matches(t.trim())) continue
            val h = b.lines.mapNotNull { it.boundingBox?.height() }.sorted().let { it[it.size / 2] }
            val short = b.lines.size <= 2 && t.length < 120
            val item = when {
                short && h > 1.6 * bodyHeight -> Item.Heading(2, t)
                short && h > 1.25 * bodyHeight -> Item.Heading(3, t)
                else -> Item.Paragraph(t)
            }
            placed += Placed(box, item)
        }
        // Each picture goes just before the first text below it in the same column.
        figures.forEachIndexed { n, f ->
            val crop = Bitmap.createBitmap(bmp, f.left, f.top, f.width(), f.height())
            val out = File(imagesDir, "p%03d_fig%d.jpg".format(pageNo, n + 1))
            out.outputStream().use { crop.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            val fig = Placed(f, Item.Figure(out, crop.width, crop.height))
            crop.recycle()
            val idx = placed.indexOfFirst { p ->
                min(p.box.right, f.right) - max(p.box.left, f.left) > 0 && p.box.top >= f.top
            }
            if (idx < 0) placed += fig else placed.add(idx, fig)
        }

        // Page image for the PDF: about 200 dpi on an A4-sized page is plenty.
        val pageImg = File(book.outDir, "page_%04d.jpg".format(pageNo))
        val pdfBmp = if (bmp.width > 1700) Bitmap.createScaledBitmap(bmp, 1700, bmp.height * 1700 / bmp.width, true) else bmp
        pageImg.outputStream().use { pdfBmp.compress(Bitmap.CompressFormat.JPEG, 85, it) }
        val scale = pdfBmp.width.toFloat() / bmp.width
        val scaledLines = lines.map { l ->
            TextLine(l.text, Rect((l.box.left * scale).toInt(), (l.box.top * scale).toInt(),
                (l.box.right * scale).toInt(), (l.box.bottom * scale).toInt()))
        }
        val result = PageResult(pageImg, pdfBmp.width, pdfBmp.height, placed.map { it.item }, scaledLines)
        if (pdfBmp !== bmp) pdfBmp.recycle()
        bmp.recycle()
        return result
    }

    private fun joinLines(b: Text.TextBlock): String {
        val sb = StringBuilder()
        for (l in b.lines) {
            val t = l.text.trim()
            if (sb.endsWith("-") && t.firstOrNull()?.isLowerCase() == true) sb.setLength(sb.length - 1)
            else if (sb.isNotEmpty()) sb.append(' ')
            sb.append(t)
        }
        return sb.toString()
    }

    private fun overlapFraction(a: Rect, region: Rect): Float {
        val ix = max(0, min(a.right, region.right) - max(a.left, region.left))
        val iy = max(0, min(a.bottom, region.bottom) - max(a.top, region.top))
        return ix * iy / max(1f, (a.width() * a.height()).toFloat())
    }

    companion object {
        fun decodeScaled(file: File, maxSide: Int): Bitmap {
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, o)
            var sample = 1
            while (max(o.outWidth, o.outHeight) / (sample * 2) >= maxSide) sample *= 2
            val bmp = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            val side = max(bmp.width, bmp.height)
            if (side <= maxSide) return bmp
            val s = maxSide.toFloat() / side
            return Bitmap.createScaledBitmap(bmp, (bmp.width * s).toInt(), (bmp.height * s).toInt(), true)
                .also { if (it !== bmp) bmp.recycle() }
        }
    }
}

/** Finds pictures, maps, diagrams and tables: ink on the page that is not ordinary text. */
object Figures {
    fun find(bmp: Bitmap, textBoxes: List<Rect>): List<Rect> {
        val w = 500
        val h = max(1, bmp.height * w / bmp.width)
        val s = w.toFloat() / bmp.width
        val small = Bitmap.createScaledBitmap(bmp, w, h, true)
        val px = IntArray(w * h).also { small.getPixels(it, 0, w, 0, 0, w, h) }
        if (small !== bmp) small.recycle()

        val ink = BooleanArray(w * h) { i ->
            val c = px[i]
            val r = Color.red(c); val g = Color.green(c); val b = Color.blue(c)
            val gray = (r * 299 + g * 587 + b * 114) / 1000
            gray < 200 || (max(r, max(g, b)) - min(r, min(g, b))) > 60
        }
        // Erase recognized text so only graphics remain.
        for (t in textBoxes) {
            val pad = max(1, (t.height() * s / 5).toInt())
            val x0 = max(0, (t.left * s).toInt() - pad); val x1 = min(w, (t.right * s).toInt() + pad)
            val y0 = max(0, (t.top * s).toInt() - pad); val y1 = min(h, (t.bottom * s).toInt() + pad)
            for (y in y0 until y1) for (x in x0 until x1) ink[y * w + x] = false
        }
        // Grow ink so the parts of one picture join up.
        val k = max(3, w / 60)
        val grown = dilate(ink, w, h, k)

        val seen = BooleanArray(w * h)
        val boxes = mutableListOf<Rect>()
        val stack = IntArray(w * h)
        for (start in 0 until w * h) {
            if (!grown[start] || seen[start]) continue
            var sp = 0; stack[sp++] = start; seen[start] = true
            var x0 = w; var y0 = h; var x1 = 0; var y1 = 0
            while (sp > 0) {
                val p = stack[--sp]; val x = p % w; val y = p / w
                x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
                if (x > 0 && grown[p - 1] && !seen[p - 1]) { seen[p - 1] = true; stack[sp++] = p - 1 }
                if (x < w - 1 && grown[p + 1] && !seen[p + 1]) { seen[p + 1] = true; stack[sp++] = p + 1 }
                if (y > 0 && grown[p - w] && !seen[p - w]) { seen[p - w] = true; stack[sp++] = p - w }
                if (y < h - 1 && grown[p + w] && !seen[p + w]) { seen[p + w] = true; stack[sp++] = p + w }
            }
            val bw = x1 - x0 + 1; val bh = y1 - y0 + 1
            if (bw * bh < 0.008 * w * h || min(bw, bh) < 0.04 * min(w, h)) continue
            var count = 0
            for (y in y0..y1) for (x in x0..x1) if (ink[y * w + x]) count++
            if (count < 0.02 * bw * bh) continue
            boxes += Rect(x0, y0, x1 + 1, y1 + 1)
        }
        return merge(boxes, k * 2).map { r ->
            val pad = 3
            Rect(
                max(0, ((r.left - pad) / s).toInt()), max(0, ((r.top - pad) / s).toInt()),
                min(bmp.width, ((r.right + pad) / s).toInt()), min(bmp.height, ((r.bottom + pad) / s).toInt()),
            )
        }.filter { it.width() > 0 && it.height() > 0 }
    }

    private fun dilate(src: BooleanArray, w: Int, h: Int, k: Int): BooleanArray {
        val r = k / 2
        val tmp = BooleanArray(w * h)
        for (y in 0 until h) {
            var last = -10_000
            for (x in 0 until w) { if (src[y * w + x]) last = x; if (x - last <= r) tmp[y * w + x] = true }
            last = 10_000
            for (x in w - 1 downTo 0) { if (src[y * w + x]) last = x; if (last - x <= r) tmp[y * w + x] = true }
        }
        val out = BooleanArray(w * h)
        for (x in 0 until w) {
            var last = -10_000
            for (y in 0 until h) { if (tmp[y * w + x]) last = y; if (y - last <= r) out[y * w + x] = true }
            last = 10_000
            for (y in h - 1 downTo 0) { if (tmp[y * w + x]) last = y; if (last - y <= r) out[y * w + x] = true }
        }
        return out
    }

    private fun merge(input: List<Rect>, gap: Int): List<Rect> {
        val boxes = input.map { Rect(it) }.toMutableList()
        var changed = true
        while (changed) {
            changed = false
            loop@ for (i in boxes.indices) for (j in i + 1 until boxes.size) {
                val a = boxes[i]; val b = boxes[j]
                val near = !(a.right + gap < b.left || b.right + gap < a.left || a.bottom + gap < b.top || b.bottom + gap < a.top)
                if (near) { a.union(b); boxes.removeAt(j); changed = true; break@loop }
            }
        }
        return boxes.sortedWith(compareBy({ it.top }, { it.left }))
    }
}
