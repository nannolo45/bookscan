package app.chessbooks

import android.content.ContentResolver
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.provider.OpenableColumns
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import app.bookscan.BoardSync
import app.bookscan.StreamPathHandler
import app.bookscan.Updater
import app.bookscan.answerPage
import app.bookscan.boardPage
import app.bookscan.openBoard
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** One screen: the board view, which has its own library, reader and trainer. */
class MainActivity : ComponentActivity() {
    private class Incoming(val uri: Uri, val name: String, val type: String)

    private lateinit var page: WebView
    private lateinit var folder: PgnFolder
    private lateinit var nas: Nas
    private var pick: ValueCallback<Array<Uri>>? = null

    // Files handed over by other apps. The page asks for them (chessIncoming) and then fetches them by number.
    private val incoming = ArrayList<Incoming>()
    private var asked = 0
    private var offered: Updater.Release? = null      // kept when a later look for updates fails
    private var pairing: String? = null        // a pairing link the page has not asked for yet

    private val picker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        pick?.onReceiveValue(uris.toTypedArray()); pick = null
    }
    private val folderPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree != null) { folder.choose(tree); js("window.chessFolder && chessFolder()") }
    }

    override fun onCreate(state: Bundle?) {
        val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val band = Color.parseColor(if (dark) "#0D0B0A" else "#2A211B")     // the page's own top band and background
        val paper = Color.parseColor(if (dark) "#151311" else "#FFFFFF")
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT))
        super.onCreate(state)
        folder = PgnFolder(applicationContext)
        nas = Nas(applicationContext)
        if (state == null) receive(intent)
        val query = mapOf("theme" to if (dark) "dark" else "light")
        val files = StreamPathHandler { n -> synchronized(incoming) { incoming.getOrNull(n.toInt()) }?.let { contentResolver.openInputStream(it.uri) } }
        page = boardPage(this, query, ::answer, mapOf("/incoming/" to files), onCrash = ::reopen) { callback ->
            pick?.onReceiveValue(null)
            pick = callback
            picker.launch(arrayOf("*/*"))  // Android has no agreed type for .pgn files
        }
        page.setBackgroundColor(paper)
        page.addJavascriptInterface(Host(), "ChessApp")
        page.addJavascriptInterface(BoardSync(page, lifecycleScope, nas::put), "BookscanSync")

        val top = View(this).apply { setBackgroundColor(band) }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(paper)
            addView(top, LinearLayout.LayoutParams(MATCH_PARENT, 0))
            addView(FrameLayout(context).apply { addView(page) }, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            top.layoutParams = top.layoutParams.apply { height = bars.top }
            v.setPadding(bars.left, 0, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)

        // From a book back to the library first, then out of the app
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() =
                page.evaluateJavascript("!!(window.bookscanBack && bookscanBack())") { if (it != "true") moveTaskToBack(true) }
        })
        lifecycleScope.launch { Updater.state.collect(::tell) }
        page.openBoard()
    }

    /** The app can stay in memory for days, so it also looks for a new version when it comes back to the front. */
    override fun onStart() {
        super.onStart()
        if (Updater.isOld()) lifecycleScope.launch { Updater.check() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (receive(intent)) js("window.chessIncoming && chessIncoming()")
    }

    override fun onDestroy() {
        page.destroy()
        super.onDestroy()
    }

    /** The page died: start it afresh, unless it keeps dying. */
    private fun reopen() {
        val now = SystemClock.elapsedRealtime()
        crashes.removeAll { now - it > 120_000 }
        crashes.add(now)
        if (crashes.size > 3) finish() else recreate()
    }

    /** The page's questions for PGN files and repertoires: the NAS answers them if one is connected, or else the chosen folder. */
    private fun answer(url: Uri): ByteArray = when {
        nas.address != null -> nas.get(url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: ""))
        url.path.orEmpty().startsWith("/api/pgns") -> folder.answer(url)
        else -> """{"server":false}""".toByteArray()
    }

    private fun js(code: String) = page.evaluateJavascript(code, null)

    /** Takes note of the files in an "Open with" or "Share". Only what other apps offer, never a path of our own. */
    private fun receive(intent: Intent): Boolean {
        val link = intent.data?.takeIf { intent.action == Intent.ACTION_VIEW && it.scheme == "bookscan" && it.host == "pair" }
        if (link != null) { synchronized(incoming) { pairing = link.toString() }; return true }
        val uris = when (intent.action) {
            Intent.ACTION_VIEW -> listOfNotNull(intent.data)
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> emptyList()
        }.filter { it.scheme == ContentResolver.SCHEME_CONTENT && it.authority != "$packageName.files" }
        val files = uris.map { Incoming(it, nameOf(it), intent.type ?: runCatching { contentResolver.getType(it) }.getOrNull().orEmpty()) }
        synchronized(incoming) { incoming.addAll(files) }
        return files.isNotEmpty()
    }

    private fun nameOf(uri: Uri): String = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"

    private fun tell(s: Updater.State) {
        val o = JSONObject()
        when (s) {
            Updater.State.Idle -> o.put("state", "idle")
            Updater.State.Checking -> o.put("state", "checking")
            Updater.State.UpToDate -> o.put("state", "none")
            is Updater.State.Available -> { offered = s.release; o.put("state", "available").put("version", s.release.versionName) }
            is Updater.State.Downloading -> o.put("state", "downloading").put("version", s.release.versionName).put("percent", s.percent)
            Updater.State.Installing -> o.put("state", "installing")
            is Updater.State.Failed -> o.put("state", "failed").put("message", s.message)
        }
        js("window.chessUpdate && chessUpdate($o)")
    }

    /** Called by the page (js/host.js and js/app.js), on a background thread. */
    private inner class Host {
        @JavascriptInterface
        fun info(): String = JSONObject().put("name", Updater.app.name).put("version", Updater.app.versionName).put("nas", nas.address)
            .put("source", "github.com/${Updater.app.repo}").toString()

        @JavascriptInterface
        fun hasIncoming(): Boolean = synchronized(incoming) { asked < incoming.size || pairing != null }

        @JavascriptInterface
        fun incoming(): String = synchronized(incoming) {
            val list = JSONArray()
            while (asked < incoming.size) {
                val f = incoming[asked]
                list.put(JSONObject().put("url", "/incoming/$asked").put("name", f.name).put("type", f.type))
                asked++
            }
            list.toString()
        }

        /** The link of a server's QR code this app was opened with, once. The page asks before it connects. */
        @JavascriptInterface
        fun pairingLink(): String? = synchronized(incoming) { pairing.also { pairing = null } }

        @JavascriptInterface
        fun connect(call: Int, url: String, token: String) { lifecycleScope.answerPage(page, call) { nas.connect(url, token); "{}" } }

        @JavascriptInterface
        fun disconnect() = nas.disconnect()

        @JavascriptInterface
        fun chooseFolder() = runOnUiThread { folderPicker.launch(null) }

        @JavascriptInterface
        fun check() { lifecycleScope.launch { Updater.check(); tell(Updater.state.value) } }

        /** For a page that has just been loaded and missed what was told before. */
        @JavascriptInterface
        fun updateState() { lifecycleScope.launch { if (Updater.state.value == Updater.State.Idle) Updater.check(); tell(Updater.state.value) } }

        @JavascriptInterface
        fun install() {
            lifecycleScope.launch {
                offered?.let { Updater.update(this@MainActivity, it) }
            }
        }

        @JavascriptInterface
        fun share() = runOnUiThread {
            val text = "Chess Books: read chess books and PGN files on a live board. For Android: ${Updater.app.apkUrl}"
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Share Chess Books"))
        }
    }

    private companion object { val crashes = ArrayList<Long>() }
}
