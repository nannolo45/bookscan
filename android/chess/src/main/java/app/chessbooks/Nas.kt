package app.chessbooks

import android.content.Context
import android.net.Uri
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** The Bookscan server on the reader's NAS, if one is connected: its PGN folder, and repertoires in step with other devices. */
class Nas(context: Context) {
    private class Unreachable(cause: IOException) : IOException(cause.message, cause)

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    @Volatile private var lastGood: String? = null

    /** The home address first, then the one for away (such as Tailscale). */
    private val urls: List<String> get() = listOf("url", "url2").mapNotNull { prefs.getString(it, null)?.takeIf(String::isNotBlank) }.distinct()
    val address: String? get() = urls.firstOrNull()

    fun get(pathAndQuery: String): ByteArray = request(urls, token, "GET", pathAndQuery)
    fun put(path: String, json: String): String? =
        if (address == null) null else request(urls, token, "PUT", path, json.toByteArray()).decodeToString()

    /** Tries the server before keeping it. [url] may also be the whole pairing link of the server's QR code. */
    fun connect(url: String, token: String) {
        val link = Uri.parse(url.trim()).takeIf { it.scheme == "bookscan" && it.host == "pair" }
        val home = clean(link?.getQueryParameter("url") ?: url)
        val away = link?.getQueryParameter("url2")?.let(::clean).orEmpty()
        val key = (link?.getQueryParameter("token") ?: token).trim()
        if (home.isEmpty() || key.isEmpty()) throw IOException("The address and the token are both needed.")
        val answer = request(listOf(home, away).filter { it.isNotEmpty() }, key, "GET", "/api/repertoires")
        if (runCatching { JSONObject(answer.decodeToString()).optBoolean("server") }.getOrDefault(false).not()) throw IOException("There is no Bookscan server at this address.")
        prefs.edit().putString("url", home).putString("url2", away).putString("token", key).apply()
    }

    fun disconnect() = prefs.edit().clear().apply()

    private val token: String get() = prefs.getString("token", "").orEmpty()

    private fun clean(url: String) = url.trim().trimEnd('/').let { if (it.isEmpty() || "://" in it) it else "http://$it" }
        .also { if (it.isNotEmpty() && !it.startsWith("http://") && !it.startsWith("https://")) throw IOException("This is not a web address.") }

    private fun request(urls: List<String>, token: String, method: String, path: String, body: ByteArray? = null): ByteArray {
        var last: IOException? = null
        for (base in urls.sortedBy { it != lastGood }) {
            try { return ask(base, token, method, path, body).also { lastGood = base } } catch (e: Unreachable) { last = e }
        }
        throw IOException(if (last == null) "No server is set." else "Your NAS did not answer. Are you on your home network?")
    }

    private fun ask(base: String, token: String, method: String, path: String, body: ByteArray?): ByteArray {
        val c = URL(base + path).openConnection() as HttpURLConnection
        try {
            c.requestMethod = method
            c.connectTimeout = 8_000; c.readTimeout = 60_000
            c.instanceFollowRedirects = false       // the token goes to this address only
            c.setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                c.doOutput = true
                c.setFixedLengthStreamingMode(body.size)
                c.setRequestProperty("Content-Type", "application/json")
            }
            try { c.connect() } catch (e: IOException) { throw Unreachable(e) }
            if (body != null) c.outputStream.use { it.write(body) }
            when (val code = c.responseCode) {
                in 200..299 -> return c.inputStream.use { it.readBytes() }
                401 -> throw IOException("The server refused the token.")
                404 -> throw IOException(when {
                    path.startsWith("/api/pgns/file") -> "This file is no longer in the PGN folder."
                    path == "/api/repertoires" -> "Your server is too old to keep repertoires. Recreate its container to update it."
                    else -> "The server does not have this any more."
                })
                else -> throw IOException("The server answered $code.")
            }
        } finally { c.disconnect() }
    }

    companion object { const val PREFS = "nas" }
}
