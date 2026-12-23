package app.bookscan

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * The board view (desktop/bookscan/chess_app, packed into the APK) in a WebView.
 * It runs on the phone alone: the page, Stockfish and the books are all served from local files, under
 * an address of their own, so the page can keep its library and start the engine's worker.
 * [onCrash]: the page is dead, and its view has to be replaced.
 */
@SuppressLint("SetJavaScriptEnabled")
fun boardPage(
    context: Context,
    query: Map<String, String>,
    pgns: (Uri) -> ByteArray,
    paths: Map<String, WebViewAssetLoader.PathHandler> = emptyMap(),
    onCrash: () -> Unit,
    pickFiles: (ValueCallback<Array<Uri>>) -> Unit,
): WebView {
    val loader = WebViewAssetLoader.Builder().addPathHandler("/chess/", WebViewAssetLoader.AssetsPathHandler(context))
        .apply { paths.forEach { (path, handler) -> addPathHandler(path, handler) } }.build()
    val engine = BoardEngine(context)
    return object : WebView(context) {
        override fun destroy() { engine.stop(); super.destroy() }
    }.apply {
        engine.page = this
        // Without this the view counts as "as high as its content", and the page is told its window has
        // no height: the board, sized to the window, then can't stay in view.
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (request.url.host == WebViewAssetLoader.DEFAULT_DOMAIN && request.url.path.orEmpty().let { it.startsWith("/api/pgns") || it.startsWith("/api/repertoires") })
                    answerPgns(request.url, pgns)
                else loader.shouldInterceptRequest(request.url)
            // The page only ever shows its own files.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.url.host != WebViewAssetLoader.DEFAULT_DOMAIN
            // Android ends the page's process when memory runs out. Unanswered, the whole app would close with it.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { onCrash(); return true }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                pickFiles(callback)
                return true
            }
        }
        addJavascriptInterface(BoardFiles(context, this), "BookscanHost")
        addJavascriptInterface(engine, "BookscanEngine")
    }.also { page ->
        page.tag = Uri.parse("https://${WebViewAssetLoader.DEFAULT_DOMAIN}/chess/index.html").buildUpon()
            .apply { query.forEach { (k, v) -> appendQueryParameter(k, v) } }.build().toString()
    }
}

/** Opens the page, once everything it may call has been added to the view. */
fun WebView.openBoard() = loadUrl(tag as String)

/** The page's collection of PGN files: its list (/api/pgns) or one file. Runs on a WebView background thread. */
private fun answerPgns(url: Uri, pgns: (Uri) -> ByteArray): WebResourceResponse {
    fun answer(code: Int, reason: String, type: String, body: ByteArray) =
        WebResourceResponse(type, "utf-8", code, reason, mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(body))
    return try {
        answer(200, "OK", if (url.path != "/api/pgns/file") "application/json" else "application/octet-stream", pgns(url))
    } catch (e: Exception) {
        answer(502, "Bad Gateway", "application/json", JSONObject().put("error", e.message ?: "No answer").toString().toByteArray())
    }
}

/** Called by the page (js/host.js) to hand over files, a piece at a time. */
class BoardFiles(private val context: Context, private val page: WebView) {
    private class Saving(val file: File, val mime: String, val out: OutputStream)

    private val saving = ConcurrentHashMap<Int, Saving>()
    private val next = AtomicInteger()
    private val main = Handler(Looper.getMainLooper())
    /** What was last saved to Downloads. */
    @Volatile private var download: Uri? = null

    @JavascriptInterface
    fun saveStart(name: String, mime: String): Int {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        // What an earlier export left behind (stopped, or already shared)
        val old = System.currentTimeMillis() - 24 * 3600_000L
        dir.listFiles()?.forEach { if (it.lastModified() < old) it.delete() }
        val file = File(dir, name.replace(Regex("[^\\w\\-. ]"), "_"))
        val id = next.incrementAndGet()
        saving.values.filter { it.file == file }.forEach { runCatching { it.out.close() } }
        saving[id] = Saving(file, mime, file.outputStream().buffered())
        return id
    }

    /** Both answer with what went wrong, or nothing. */
    @JavascriptInterface
    fun saveChunk(id: Int, base64: String): String? = try {
        saving.getValue(id).out.write(Base64.decode(base64, Base64.DEFAULT)); null
    } catch (e: Exception) {
        saving.remove(id)?.let { runCatching { it.out.close() }; it.file.delete() }
        "The phone could not write the file: ${e.message}"
    }

    @JavascriptInterface
    fun saveEnd(id: Int): String? = try {
        val s = saving.remove(id) ?: error("it was not started")
        s.out.close()
        // The whole library goes to Downloads, a single game to whatever app it is meant for
        if (s.mime == "application/zip" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            download = toDownloads(s); s.file.delete()
        } else { download = null; main.post { shareFile(context, s.file, s.mime) } }
        null
    } catch (e: Exception) { "The phone could not save the file: ${e.message}" }

    private fun toDownloads(s: Saving): Uri {
        val files = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, s.file.name)
            put(MediaStore.Downloads.MIME_TYPE, s.mime)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        }
        val uri = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("Downloads can't be written to")
        try {
            files.openOutputStream(uri)!!.use { o -> s.file.inputStream().use { it.copyTo(o) } }
        } catch (e: Exception) { files.delete(uri, null, null); throw e }
        return uri
    }

    /** The name the last file got in Downloads (Android numbers a second one), or nothing if it was shared instead. */
    @JavascriptInterface
    fun downloadName(): String? = download?.let { uri ->
        runCatching {
            context.contentResolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
        }.getOrNull()
    }

    @JavascriptInterface
    fun openDownloads() {
        main.post {
            runCatching { context.startActivity(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                .onFailure { Toast.makeText(context, "Open your Files app and look in Downloads", Toast.LENGTH_LONG).show() }
        }
    }

    @JavascriptInterface
    fun shareDownload() {
        val uri = download ?: return
        main.post { shareUri(context, uri, downloadName() ?: "your books", "application/zip") }
    }

    /** Shows a page of Lichess, in its app or the browser. The page can't open anything else. */
    @JavascriptInterface
    fun openUrl(url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" || uri.host != "lichess.org") return
        main.post {
            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                .onFailure { Toast.makeText(context, "There is no browser to open Lichess with", Toast.LENGTH_LONG).show() }
        }
    }

    /** The screen stays on while many books are copied: Android pauses the page when it goes dark. */
    @JavascriptInterface
    fun keepAwake(on: Boolean) { main.post { page.keepScreenOn = on } }
}

fun shareFile(context: Context, file: File, mime: String) =
    shareUri(context, FileProvider.getUriForFile(context, "${context.packageName}.files", file), file.name, mime)

private fun shareUri(context: Context, uri: Uri, name: String, mime: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = mime; putExtra(Intent.EXTRA_STREAM, uri); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(send, "Share $name"))
}

/** Serves what [open] finds under a path, for files that come from other apps. */
class StreamPathHandler(private val open: (String) -> InputStream?) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse? =
        runCatching { open(path) }.getOrNull()?.let { WebResourceResponse("application/octet-stream", null, it) }
            ?: WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
