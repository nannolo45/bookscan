package app.bookscan

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Talks to bookscan-server (desktop or NAS): uploads the pages, waits while the
 * server digitizes them, then downloads the PDF, EPUB and text+images.
 */
class ServerClient(baseUrl: String, private val token: String, private val reader: String = "ocr", awayUrl: String = "") {

    /** Home address first, then the away one (e.g. Tailscale); whichever answered last is tried first. */
    private val urls = listOf(baseUrl, awayUrl).map { it.trim().trimEnd('/') }.filter { it.isNotEmpty() }.distinct()

    companion object { @Volatile private var lastGood: String? = null }

    /** Runs [block] against each address until one can be reached (HTTP errors are not retried). */
    private fun <T> anyAddress(block: (String) -> T): T {
        val order = urls.sortedBy { if (it == lastGood) 0 else 1 }
        var last: IOException? = null
        for (u in order) {
            try { return block(u).also { lastGood = u } } catch (e: Unreachable) { last = e.cause as? IOException ?: e }
        }
        throw last ?: IOException("No server address set")
    }

    private class Unreachable(cause: IOException) : IOException(cause.message, cause)

    data class Info(val version: String, val engine: String, val chess: Boolean, val pdf: Boolean)

    suspend fun ping(): Info = withContext(Dispatchers.IO) {
        val j = JSONObject(request("GET", "/api/ping").decodeToString())
        Info(j.optString("version"), j.optString("engine"), j.optJSONArray("kinds")?.toString()?.contains("chess") == true, j.optBoolean("pdf"))
    }

    /** Asks the server to try the chosen Claude reader. Returns a message to show. */
    suspend fun checkClaude(): String = withContext(Dispatchers.IO) {
        val j = JSONObject(request("GET", "/api/check-claude?reader=$reader").decodeToString())
        (if (j.optBoolean("ok")) "✓ " else "✗ ") + j.optString("message")
    }

    suspend fun digitize(book: Book, onProgress: (Progress) -> Unit) = withContext(Dispatchers.IO) {
        val pages = book.pages()
        require(pages.isNotEmpty()) { "This book has no pages yet." }
        val out = book.outDir.apply { mkdirs() }
        val jobFile = File(out, "server_job.txt")

        onProgress(Progress(0, 0, pages.size, "Looking for pages that changed"))
        val shas = pages.map { it.sha256() }
        val rawPages = book.rawPages(shas)
        // Pages of a PDF: the server gets the PDF and makes the pictures itself. An older server gets ours.
        val known = book.pdfPages()
        val fromPdf = shas.mapIndexedNotNull { i, sha -> known[sha]?.let { i to it } }.toMap()
            .let { if (it.isNotEmpty() && ping().pdf) it else emptyMap() }
        val body = JSONObject().put("title", book.title).put("lang", tesseractLang(book.language)).put("reader", reader)
            .put("crop", rawPages == null || rawPages.isNotEmpty()).put("sheet", book.sheet).put("kind", book.kind)
            .apply {
                if (rawPages != null) put("raw_pages", JSONArray(rawPages))
                if (fromPdf.isNotEmpty())
                    put("pdf_pages", JSONObject().apply { fromPdf.forEach { (i, p) -> put("${i + 1}", p.toJson()) } })
            }.toString()
        val order = MessageDigest.getInstance("SHA-256").digest((body + shas.joinToString()).toByteArray())
            .joinToString("") { "%02x".format(it) }

        // A job started earlier (the app was closed meanwhile) may still be running or done.
        // It only counts if it was for these same pages: otherwise the changed ones would be missing.
        val saved = jobFile.takeIf { it.exists() }?.readLines().orEmpty()
        var jobId = saved.getOrNull(0)?.trim()
        if (jobId != null && saved.getOrNull(1).let { it != null && it != order }) {
            runCatching { request("DELETE", "/api/jobs/$jobId") }
            jobId = null
        }
        if (jobId != null) {
            val state = runCatching { status(jobId!!).optString("state") }.getOrNull()
            if (state !in setOf("queued", "processing", "done")) jobId = null
        }
        if (jobId == null) {
            if (book.isChess && !ping().chess)
                throw IOException("Your server is too old for chess books. Recreate its container to update it, then try again.")
            for (sha in fromPdf.values.map { it.pdf }.distinct()) {
                onProgress(Progress(0, 0, pages.size, "Sending the PDF"))
                if (!has("GET", "/api/pdfs/$sha")) retry { upload("/api/pdfs/$sha", book.pdf(sha), "application/pdf") }
            }
            jobId = JSONObject(request("POST", "/api/jobs", body.toByteArray(), "application/json").decodeToString())
                .getString("id")
            pages.forEachIndexed { i, f ->
                if (i in fromPdf) return@forEachIndexed
                onProgress(Progress(0, i + 1, pages.size, "Sending page ${i + 1} of ${pages.size}"))
                val sha = shas[i]
                // The server keeps pages from earlier jobs: only upload the ones it doesn't have.
                if (!has("PUT", "/api/jobs/$jobId/pages/${i + 1}/known/$sha")) retry { request("PUT", "/api/jobs/$jobId/pages/${i + 1}", f.readBytes(), "image/jpeg") }
            }
            request("POST", "/api/jobs/$jobId/start")
            jobFile.writeText("$jobId\n$order")
        }

        var offlineSince = 0L
        while (true) {
            // Ride out a server restart (container update, NAS reboot): it carries on with the job.
            val s = try { status(jobId!!).also { offlineSince = 0L } } catch (e: IOException) {
                if (e.message?.contains("token") == true) throw e
                if (e.message?.contains("answered 404") == true) {
                    jobFile.delete(); throw IOException("The server no longer has this job. Tap Digitize to send the book again.")
                }
                val now = System.currentTimeMillis()
                if (offlineSince == 0L) offlineSince = now
                if (now - offlineSince > 20 * 60_000L) throw IOException("The server has not answered for 20 minutes: ${e.message}")
                onProgress(Progress(1, 0, pages.size, "Server not answering (restarting?), still waiting…"))
                delay(10_000); continue
            }
            when (s.optString("state")) {
                "done" -> break
                "error" -> { jobFile.delete(); throw IOException(s.optString("error", "the server could not process the book")) }
                "queued" -> onProgress(Progress(1, 0, pages.size, "Waiting for the server"))
                else -> {
                    val stage = s.optInt("stage")
                    val msg = s.optString("message").trim().ifEmpty { "Processing on the server" }
                    onProgress(Progress(if (stage >= 4) 2 else 1, s.optInt("page"), s.optInt("total", pages.size), "Server: $msg"))
                }
            }
            delay(3000)
        }

        onProgress(Progress(2, pages.size, pages.size, "Downloading your book"))
        val safe = book.title.replace(Regex("[^\\w\\- ]"), "").trim().ifEmpty { "Book" }
        val results = mutableListOf<File>()
        out.listFiles { f -> f.name.endsWith("(Chess Books).zip") }?.forEach { it.delete() }
        for ((kind, name) in listOf("pdf" to "$safe.pdf", "epub" to "$safe.epub", "zip" to "$safe (text and images).zip",
                "sheet" to "$safe (reference sheet).pdf", "chess" to "$safe (Chess Books).zip")) {
            val f = File(out, name)
            f.delete()  // an old file must not pass for this run's
            runCatching { download("/api/jobs/$jobId/files/$kind", f) }.onSuccess { results += f }
        }
        // Unpack the text and images so the app can show them.
        book.report.delete()  // an old one must not pass for this run's
        results.firstOrNull { it.name.endsWith("(text and images).zip") }?.let { unzip(it, out) }
        runCatching { request("DELETE", "/api/jobs/$jobId") }
        jobFile.delete()
        results
    }

    private fun status(jobId: String) = JSONObject(request("GET", "/api/jobs/$jobId").decodeToString())

    private fun tesseractLang(code: String) = when (code) {
        "it" -> "ita+eng"; "fr" -> "fra"; "de" -> "deu"; "es" -> "spa"; else -> "eng"
    }

    private fun open(base: String, method: String, path: String): HttpURLConnection =
        (URL(base + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 120_000
            setRequestProperty("Authorization", "Bearer $token")
        }

    private fun request(method: String, path: String, body: ByteArray? = null, type: String? = null, timeout: Int = 120_000): ByteArray = anyAddress { base ->
        val c = open(base, method, path).apply { readTimeout = timeout }
        try {
            if (body != null) {
                c.doOutput = true
                c.setFixedLengthStreamingMode(body.size)
                type?.let { c.setRequestProperty("Content-Type", it) }
            }
            try {
                c.connect()  // can't reach this address at all: try the other one
            } catch (e: IOException) { throw Unreachable(e) }
            if (body != null) c.outputStream.use { it.write(body) }
            val code = c.responseCode
            if (code == 401) throw IOException("The server refused the token. Pair the app again.")
            if (code !in 200..299) throw IOException("Server answered $code for $path")
            c.inputStream.use { it.readBytes() }
        } finally {
            c.disconnect()
        }
    }

    /** Asks the server whether it already has something: false when it answers 404. */
    private suspend fun has(method: String, path: String): Boolean = try {
        retry { request(method, path) }; true
    } catch (e: IOException) {
        if (e.message?.contains("answered 404") != true) throw e
        false
    }

    /** Sends a file of any size without loading it into memory. */
    private fun upload(path: String, file: File, type: String) = anyAddress { base ->
        val c = open(base, "PUT", path).apply { readTimeout = 600_000 }
        try {
            c.doOutput = true
            c.setFixedLengthStreamingMode(file.length())
            c.setRequestProperty("Content-Type", type)
            try { c.connect() } catch (e: IOException) { throw Unreachable(e) }
            c.outputStream.use { out -> file.inputStream().use { it.copyTo(out) } }
            if (c.responseCode !in 200..299) throw IOException("Server answered ${c.responseCode} for $path")
        } finally {
            c.disconnect()
        }
    }

    private fun download(path: String, target: File) = anyAddress { base ->
        val c = open(base, "GET", path)
        try {
            try { c.connect() } catch (e: IOException) { throw Unreachable(e) }
            if (c.responseCode !in 200..299) throw IOException("Server answered ${c.responseCode}")
            c.inputStream.use { input -> target.outputStream().use { input.copyTo(it) } }
        } finally {
            c.disconnect()
        }
    }

    private fun unzip(zip: File, into: File) {
        val root = into.canonicalFile
        ZipInputStream(zip.inputStream()).use { z ->
            while (true) {
                val e = z.nextEntry ?: break
                val f = File(into, e.name).canonicalFile
                if (!f.path.startsWith(root.path + File.separator)) continue // ignore unsafe paths
                if (e.isDirectory) f.mkdirs() else { f.parentFile?.mkdirs(); f.outputStream().use { z.copyTo(it) } }
            }
        }
    }

    private suspend fun <T> retry(times: Int = 4, block: () -> T): T {
        var last: Exception? = null
        repeat(times) { attempt ->
            try { return block() } catch (e: IOException) {
                if (e.message?.contains("token") == true) throw e
                if (e.message?.contains("Server answered 4") == true) throw e  // a real answer: no point retrying
                last = e; delay(2000L * (attempt + 1))
            }
        }
        throw last ?: IOException("Network error")
    }
}
