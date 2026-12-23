package app.bookscan

import android.webkit.JavascriptInterface
import android.webkit.WebView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException

/** Runs [work] off the main thread and hands its answer to the page's question number [id] (js/host.js). */
fun CoroutineScope.answerPage(page: WebView, id: Int, work: suspend () -> String) = launch(Dispatchers.Main) {
    val (ok, text) = try {
        true to withContext(Dispatchers.IO) { work() }
    } catch (e: CancellationException) { throw e } catch (e: Exception) { false to (e.message ?: "No answer") }
    page.evaluateJavascript("bookscanAnswer($id, $ok, ${JSONObject.quote(text)})", null)
}

/**
 * Called by the page to keep its repertoires in step with the server. It reads them like the PGN files, by address;
 * what it sends has to come through here, because a WebView does not show the app what is in a request.
 */
class BoardSync(private val page: WebView, private val scope: CoroutineScope, private val send: (path: String, json: String) -> String?) {
    @JavascriptInterface
    fun put(call: Int, id: String, json: String) {
        scope.answerPage(page, call) {
            require(id.matches(Regex("[A-Za-z0-9]{1,40}"))) { "Not a repertoire" }
            send("/api/repertoires/$id", json) ?: throw IOException("No server is set.")
        }
    }
}
