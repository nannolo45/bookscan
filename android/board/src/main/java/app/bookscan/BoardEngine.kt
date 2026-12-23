package app.bookscan

import android.app.ActivityManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Stockfish as a program of its own (built by android/board/stockfish.sh), for the page (js/host.js, js/engine.js).
 * Inside the page it could use only one core of the phone. The page writes it lines, and gets its lines in bundles
 * through bookscanEngine(run, lines, state). Without it (a 32-bit phone, a build without the script) the page uses its own.
 */
class BoardEngine(private val context: Context) {
    lateinit var page: WebView
    private val main = Handler(Looper.getMainLooper())
    private val writer = Executors.newSingleThreadExecutor()
    private var process: Process? = null
    private var closed = false

    private val net = "nn-5af11540bbfe.nnue"
    private val program: File? by lazy {
        val dir = File(context.applicationInfo.nativeLibraryDir)
        // Every core must have the dot product instructions: the program can move between them
        val cores = runCatching { File("/proc/cpuinfo").readLines().filter { it.startsWith("Features") } }.getOrDefault(emptyList())
        val fast = cores.isNotEmpty() && cores.all { "asimddp" in it.split(' ') }
        listOfNotNull("libstockfish_dotprod.so".takeIf { fast }, "libstockfish.so").map { File(dir, it) }.firstOrNull { it.canExecute() }
            ?.takeIf { runCatching { context.assets.open("engine/$net").close() }.isSuccess }
    }

    @JavascriptInterface
    fun about(): String {
        val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        return JSONObject().put("there", program != null).put("cores", Runtime.getRuntime().availableProcessors())
            .put("memory", memory.totalMem / (1 shl 20)).toString()
    }

    @JavascriptInterface
    fun start(run: Int) {
        val file = program ?: return tell(run, state = "ended")
        Thread({
            try {
                val weights = unpack()
                val p = synchronized(this) {
                    if (closed) return@Thread
                    process?.destroy()
                    ProcessBuilder(file.path).directory(context.noBackupFilesDir).redirectErrorStream(true).start().also { process = it }
                }
                p.outputStream.apply { write("setoption name EvalFile value ${weights.path}\n".toByteArray()); flush() }
                tell(run, state = "started")
                val bundle = Bundle(run)
                p.inputStream.bufferedReader().forEachLine { if (!it.startsWith("info") || " pv " in it) bundle.add(it) }
            } catch (_: Exception) {
                // it is over, whatever the reason: the page goes on with its own
            }
            tell(run, state = "ended")
        }, "stockfish").start()
    }

    @JavascriptInterface
    fun send(line: String) {
        val p = synchronized(this) { process } ?: return
        runCatching { writer.execute { runCatching { p.outputStream.apply { write((line + "\n").toByteArray()); flush() } } } }
    }

    /** With the page: nothing may go on calculating without it. */
    fun stop() {
        synchronized(this) { closed = true; process?.destroy(); process = null }
        writer.shutdown()
    }

    /** The network it plays with has to be a file of its own. Copied once. */
    private fun unpack(): File {
        val file = File(context.noBackupFilesDir, net)
        if (file.exists()) return file
        val part = File.createTempFile("net", null, context.noBackupFilesDir)
        try {
            context.assets.open("engine/$net").use { from -> part.outputStream().use { from.copyTo(it) } }
            check(part.renameTo(file))
        } finally { part.delete() }
        return file
    }

    /** Lines that come together go to the page together. */
    private inner class Bundle(private val run: Int) {
        private var lines = JSONArray()
        @Synchronized fun add(line: String) {
            lines.put(line)
            if (lines.length() == 1) main.postDelayed({ tell(run, take()) }, 60)
        }
        @Synchronized private fun take() = lines.also { lines = JSONArray() }
    }

    private fun tell(run: Int, lines: JSONArray = JSONArray(), state: String = "") {
        main.post { if (!synchronized(this) { closed }) page.evaluateJavascript("window.bookscanEngine && bookscanEngine($run, $lines, '$state')", null) }
    }
}
