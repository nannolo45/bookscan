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

    data class Info(val version: String, val engine: String, val chess: Boolean)

    suspend fun ping(): Info = withContext(Dispatchers.IO) {
        val j = JSONObject(request("GET", "/api/ping").decodeToString())
        Info(j.optString("version"), j.optString("engine"), j.optJSONArray("kinds")?.toString()?.contains("chess") == true)
    }

    /** Asks the server to try the chosen Claude reader. Returns a message to show. */
    suspend fun checkClaude(): String = withContext(Dispatchers.IO) {
        val j = JSONObject(request("GET", "/api/check-claude?reader=$reader").decodeToString())
        (if (j.optBoolean("ok")) "✓ " else "✗ ") + j.optString("message")
    }

    /** The PGN folder of the server: its list (/api/pgns) or one file (/api/pgns/file?path=…). */
    fun pgns(pathAndQuery: String): ByteArray = try {
        request("GET", pathAndQuery, timeout = 60_000)
    } catch (e: IOException) {
        if (e.message?.contains("answered 404") != true) throw e
        throw IOException(if (pathAndQuery.startsWith("/api/pgns/file")) "This file is no longer in the PGN folder."
            else if (pathAndQuery == "/api/repertoires") "Your server is too old to keep repertoires. Recreate its container to update it."
            else if (pathAndQuery.startsWith("/api/repertoires")) "The server does not have this any more."
            else "Your server is too old for PGN folders. Recreate its container to update it.")
    }

    /** Chess repertoires the server keeps for all devices (js/sync.js in the board view). */
    fun put(path: String, json: String): String = request("PUT", path, json.toByteArray(), "application/json", timeout = 60_000).decodeToString()

    /** Claude on the server restores the layout of some PGN comments. Both sides are JSON, see /api/tidy. */
    suspend fun tidy(json: String): String = withContext(Dispatchers.IO) {
        val body = JSONObject(json).put("reader", reader).toString().toByteArray()
        try {
            request("POST", "/api/tidy", body, "application/json", timeout = 660_000).decodeToString()
        } catch (e: IOException) {
            if (e.message?.contains("answered 404") == true)
                throw IOException("Your server is too old to tidy PGN files. Recreate its container to update it.")
            if (e.message?.contains("answered 502") == true)
                throw IOException("Claude on the server gave no answer. Check it in Settings › Reading the words.")
            throw e
        }
    }

    suspend fun digitize(book: Book, onProgress: (Progress) -> Unit) = withContext(Dispatchers.IO) {
        val pages = book.pages()
        require(pages.isNotEmpty()) { "This book has no pages yet." }
        val out = book.outDir.apply { mkdirs() }
        val jobFile = File(out, "server_job.txt")

        onProgress(Progress(0, 0, pages.size, "Looking for pages that changed"))
        val shas = pages.map { it.sha256() }
        val rawPages = book.rawPages(shas)
        val body = JSONObject().put("title", book.title).put("lang", tesseractLang(book.language)).put("reader", reader)
            .put("crop", rawPages == null || rawPages.isNotEmpty()).put("sheet", book.sheet).put("kind", book.kind)
            .apply { if (rawPages != null) put("raw_pages", JSONArray(rawPages)) }.toString()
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
            jobId = JSONObject(request("POST", "/api/jobs", body.toByteArray(), "application/json").decodeToString())
                .getString("id")
            pages.forEachIndexed { i, f ->
                onProgress(Progress(0, i + 1, pages.size, "Sending page ${i + 1} of ${pages.size}"))
                val sha = shas[i]
                // The server keeps pages from earlier jobs: only upload the ones it doesn't have.
                val known = try {
                    retry { request("PUT", "/api/jobs/$jobId/pages/${i + 1}/known/$sha") }; true
                } catch (e: IOException) {
                    if (e.message?.contains("answered 404") != true) throw e
                    false
                }
                if (!known) retry { request("PUT", "/api/jobs/$jobId/pages/${i + 1}", f.readBytes(), "image/jpeg") }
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
        for ((kind, name) in listOf("pdf" to "$safe.pdf", "epub" to "$safe.epub", "zip" to "$safe (text and images).zip",
                "sheet" to "$safe (reference sheet).pdf")) {
            val f = File(out, name)
            f.delete()  // an old file must not pass for this run's
            runCatching { download("/api/jobs/$jobId/files/$kind", f) }.onSuccess { results += f }
        }
        // Unpack the text and images so the app can show them.
        book.lesson.delete()  // old ones must not pass for this run's
        book.report.delete()
        results.firstOrNull { it.extension == "zip" }?.let { unzip(it, out) }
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
