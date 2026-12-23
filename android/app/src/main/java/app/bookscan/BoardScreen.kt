package app.bookscan

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException

/**
 * The board view (desktop/bookscan/chess_app, packed into the APK) showing one scanned
 * chess book, or without one its own library, where PGN files are opened.
 * It runs on the phone alone: the app, Stockfish and the book are all served from local files, under
 * an address of their own, so the page can keep training progress and start the engine's worker.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun BoardScreen(book: Book?, tidy: (suspend (String) -> String)?, pgns: ((String) -> ByteArray)?, onClose: () -> Unit) {
    val dark = LocalPalette.current.paper.luminance() < 0.5f
    var pick by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        pick?.onReceiveValue(uris.toTypedArray()); pick = null
    }
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf<WebView?>(null) }
    // From a game back to the library first, then out of the board
    BackHandler {
        val p = page
        if (p == null) onClose() else p.evaluateJavascript("!!(window.bookscanBack && bookscanBack())") { if (it != "true") onClose() }
    }
    AndroidView(
        modifier = Modifier.fillMaxSize().systemBarsPadding(),
        factory = { ctx ->
            val loader = WebViewAssetLoader.Builder()
                .addPathHandler("/chess/", WebViewAssetLoader.AssetsPathHandler(ctx))
                .addPathHandler("/book/", WebViewAssetLoader.InternalStoragePathHandler(ctx, File(ctx.filesDir, "books")))
                .build()
            WebView(ctx).apply {
                page = this
                // Without this the view counts as "as high as its content", and the page is told its window has
                // no height: the board, sized to the window, then can't stay in view.
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                addJavascriptInterface(BoardHost(ctx, this, scope, tidy), "BookscanHost")
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                        if (request.url.host == WebViewAssetLoader.DEFAULT_DOMAIN && request.url.path?.startsWith("/api/pgns") == true)
                            fromServer(request.url, pgns)
                        else loader.shouldInterceptRequest(request.url)
                    // The page only ever shows its own files.
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                        request.url.host != WebViewAssetLoader.DEFAULT_DOMAIN
                }
                webChromeClient = object : WebChromeClient() {
                    override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                        pick?.onReceiveValue(null)
                        pick = callback
                        picker.launch(arrayOf("*/*"))  // Android has no agreed type for .pgn files
                        return true
                    }
                }
                loadUrl(Uri.parse("https://${WebViewAssetLoader.DEFAULT_DOMAIN}/chess/index.html").buildUpon()
                    .apply {
                        if (book == null) appendQueryParameter("home", "1")
                        else appendQueryParameter("lesson", "/book/${book.id}/out/lesson.json")
                            .appendQueryParameter("id", book.id)
                            .appendQueryParameter("pages", "/book/${book.id}/pages/{nnnn}.jpg")
                    }
                    .appendQueryParameter("theme", if (dark) "dark" else "light")
                    .apply { if (tidy != null) appendQueryParameter("claude", "1") }
                    .build().toString())
            }
        },
        onRelease = { page = null; it.destroy() },
    )
}

/** Answers the page's requests for the PGN folder on the server. Runs on a WebView background thread. */
private fun fromServer(url: Uri, pgns: ((String) -> ByteArray)?): WebResourceResponse {
    fun answer(code: Int, reason: String, type: String, body: ByteArray) =
        WebResourceResponse(type, "utf-8", code, reason, mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(body))
    if (pgns == null) return answer(200, "OK", "application/json", """{"server":false,"folder":false,"files":[]}""".toByteArray())
    return try {
        val body = pgns(url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: ""))
        answer(200, "OK", if (url.path == "/api/pgns") "application/json" else "application/octet-stream", body)
    } catch (e: Exception) {
        val why = "Could not get it from your server: ${e.message ?: "no answer"}"
        answer(502, "Bad Gateway", "application/json", JSONObject().put("error", why).toString().toByteArray())
    }
}

/** Called by the page (js/host.js). */
class BoardHost(
    private val context: Context,
    private val page: WebView,
    private val scope: CoroutineScope,
    private val tidyWith: (suspend (String) -> String)?,
) {
    /** Claude tidies PGN comments on the server; the answer goes back through bookscanAnswer(). */
    @JavascriptInterface
    fun tidy(id: Int, json: String) {
        scope.launch {  // on the main thread, and gone with the screen
            val (ok, text) = try {
                true to (tidyWith ?: throw IOException("Pair with your server and choose a Claude reader first."))(json)
            } catch (e: CancellationException) { throw e } catch (e: Exception) { false to (e.message ?: "No answer") }
            page.evaluateJavascript("bookscanAnswer($id, $ok, ${JSONObject.quote(text)})", null)
        }
    }

    /** Hands over a file such as the book's PGN: opens the share sheet. */
    @JavascriptInterface
    fun save(name: String, base64: String, @Suppress("UNUSED_PARAMETER") mime: String) {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        val file = File(dir, name.replace(Regex("[^\\w\\-. ]"), "_"))
        file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
        Handler(Looper.getMainLooper()).post { share(context, file) }
    }
}
