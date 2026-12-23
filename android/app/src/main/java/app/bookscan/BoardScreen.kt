package app.bookscan

import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebView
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
import java.io.File
import java.io.IOException

/** The board view ([boardPage]) showing one scanned chess book, or without one its own library, where PGN files are opened. */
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
            val query = buildMap {
                if (book == null) put("home", "1") else {
                    put("lesson", "/book/${book.id}/out/lesson.json")
                    put("id", book.id)
                    put("pages", "/book/${book.id}/pages/{nnnn}.jpg")
                }
                put("theme", if (dark) "dark" else "light")
                if (tidy != null) put("claude", "1")
            }
            val books = WebViewAssetLoader.InternalStoragePathHandler(ctx, File(ctx.filesDir, "books"))
            boardPage(ctx, query, { fromServer(it, pgns) }, mapOf("/book/" to books), onCrash = onClose) { callback ->
                pick?.onReceiveValue(null)
                pick = callback
                picker.launch(arrayOf("*/*"))  // Android has no agreed type for .pgn files
            }.apply {
                page = this
                addJavascriptInterface(ClaudeTidy(this, scope, tidy), "BookscanTidy")
                openBoard()
            }
        },
        onRelease = { page = null; it.destroy() },
    )
}

/** The PGN folder on the paired server, for the page's requests. */
private fun fromServer(url: Uri, pgns: ((String) -> ByteArray)?): ByteArray {
    if (pgns == null) return """{"server":false,"folder":false,"files":[]}""".toByteArray()
    return try {
        pgns(url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: ""))
    } catch (e: Exception) { throw IOException("Could not get it from your server: ${e.message ?: "no answer"}") }
}

/** Called by the page (js/host.js): Claude tidies PGN comments on the server; the answer goes back through bookscanAnswer(). */
class ClaudeTidy(private val page: WebView, private val scope: CoroutineScope, private val tidyWith: (suspend (String) -> String)?) {
    @JavascriptInterface
    fun tidy(id: Int, json: String) {
        scope.launch {  // on the main thread, and gone with the screen
            val (ok, text) = try {
                true to (tidyWith ?: throw IOException("Pair with your server and choose a Claude reader first."))(json)
            } catch (e: CancellationException) { throw e } catch (e: Exception) { false to (e.message ?: "No answer") }
            page.evaluateJavascript("bookscanAnswer($id, $ok, ${JSONObject.quote(text)})", null)
        }
    }
}
