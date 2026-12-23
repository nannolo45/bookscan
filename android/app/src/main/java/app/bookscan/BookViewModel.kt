package app.bookscan

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed class Screen {
    data object Library : Screen()
    data class Pages(val bookId: String) : Screen()
    data class Digitizing(val bookId: String) : Screen()
    data class Result(val bookId: String) : Screen()
    /** The chess board: a scanned book, or its own library of PGN files and books. */
    data class Board(val bookId: String?) : Screen()
    data object Settings : Screen()
}

class BookViewModel(app: Application) : AndroidViewModel(app) {
    val store = BookStore(app)

    private val _screen = MutableStateFlow<Screen>(Screen.Library)
    val screen: StateFlow<Screen> = _screen

    private val _books = MutableStateFlow(store.list())
    val books: StateFlow<List<Book>> = _books

    /** Bumped whenever a book's pages change, so screens reload. */
    private val _revision = MutableStateFlow(0)
    val revision: StateFlow<Int> = _revision

    private val _progress = MutableStateFlow<Progress?>(null)
    val progress: StateFlow<Progress?> = _progress

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    private val _settings = MutableStateFlow(Settings.load(app))
    val settings: StateFlow<Settings> = _settings

    private var job: Job? = null

    val update: StateFlow<Updater.State> = Updater.state

    init { checkForUpdate() }

    fun checkForUpdate() { viewModelScope.launch { Updater.check() } }

    fun installUpdate(r: Updater.Release) { viewModelScope.launch { Updater.update(getApplication(), r) } }

    fun saveSettings(s: Settings) { Settings.save(getApplication(), s); _settings.value = Settings.load(getApplication()) }

    /** Handles a scanned or opened pairing code. Returns false if it is not one. */
    fun pair(link: String): Boolean {
        val s = Settings.fromPairingLink(_settings.value, link) ?: return false
        saveSettings(s); return true
    }

    private val notPaired = "Pair with your server first: Settings › My server › Scan pairing code."

    /** For the board view: reads the PGN folder on the paired server, or null without one. */
    fun pgnFolder(): ((String) -> ByteArray)? {
        val s = _settings.value
        if (s.serverUrl.isBlank() || s.token.isBlank()) return null
        val client = ServerClient(s.serverUrl, s.token, s.reader, s.awayUrl)
        return { client.pgns(it) }
    }

    /** For the board view: keeps repertoires on the paired server, or null without one. */
    fun repertoires(): ((String, String) -> String)? {
        val s = _settings.value
        if (s.serverUrl.isBlank() || s.token.isBlank()) return null
        val client = ServerClient(s.serverUrl, s.token, s.reader, s.awayUrl)
        return { path, json -> client.put(path, json) }
    }

    /** For the board view: lets Claude tidy PGN comments, or null without a paired server and a Claude reader. */
    fun pgnTidier(): (suspend (String) -> String)? {
        val s = _settings.value
        if (s.serverUrl.isBlank() || s.token.isBlank() || s.reader == "ocr") return null
        val client = ServerClient(s.serverUrl, s.token, s.reader, s.awayUrl)
        return { client.tidy(it) }
    }

    suspend fun checkServerClaude(s: Settings): String = if (s.serverUrl.isBlank() || s.token.isBlank()) "✗ $notPaired" else try {
        ServerClient(s.serverUrl, s.token, s.reader, s.awayUrl).checkClaude()
    } catch (e: Exception) {
        "Could not reach the server: ${e.message}"
    }

    suspend fun testServer(s: Settings): String {
        if (s.serverUrl.isBlank() || s.token.isBlank()) return notPaired
        suspend fun one(url: String): String = try {
            val info = ServerClient(url, s.token).ping()
            "Connected · server ${info.version}"
        } catch (e: Exception) {
            "Could not connect: ${e.message}"
        }
        val home = one(s.serverUrl)
        if (s.awayUrl.isBlank()) return home
        val away = one(s.awayUrl)
        // "Connected" first when either works, so the message shows as a success
        val ok = home.startsWith("Connected") || away.startsWith("Connected")
        return (if (ok) "Connected · " else "") + "Home: $home\nAway: $away"
    }

    fun go(s: Screen) { _screen.value = s; refresh() }

    fun refresh() { _books.value = store.list(); _revision.value++ }

    fun book(id: String) = store.get(id)

    fun newBook(title: String): Book = store.create(title.ifBlank { "New book" }).also { refresh() }

    fun rename(book: Book, title: String, language: String) {
        store.save(book.copy(title = title.ifBlank { book.title }, language = language)); refresh()
    }

    fun setSheet(book: Book, pages: Int) {
        store.save(book.copy(sheet = pages.coerceIn(0, 8))); refresh()
    }

    fun setChess(book: Book, chess: Boolean) {
        store.save(book.copy(kind = if (chess) "chess" else "general"))
        java.io.File(book.outDir, ".done").delete()  // it has to be read again, as that kind of book
        refresh()
    }

    fun addPages(book: Book, uris: List<Uri>, raw: Boolean = false) = viewModelScope.launch {
        withContext(Dispatchers.IO) { store.addPages(book, uris, raw) }
        refresh()
    }

    fun replacePage(book: Book, index: Int, uris: List<Uri>) = viewModelScope.launch {
        withContext(Dispatchers.IO) { store.replacePage(book, index, uris) }
        refresh()
    }

    fun deletePage(book: Book, index: Int) {
        book.pages().getOrNull(index)?.let { store.deletePage(book, it) }; refresh()
    }

    fun movePage(book: Book, from: Int, to: Int) { store.movePage(book, from, to); refresh() }

    fun deleteBook(book: Book) { store.delete(book); go(Screen.Library) }

    fun dismissError() { _error.value = null }

    fun digitize(book: Book) {
        if (job?.isActive == true) return
        if (_settings.value.processing == "server" && !_settings.value.useServer) {
            _error.value = notPaired; return
        }
        if (book.isChess && (!_settings.value.useServer || _settings.value.reader == "ocr")) {
            _error.value = "Chess books are read by Claude on your server: OCR can't read diagrams or piece symbols. " +
                "Choose \"My Claude plan\" or an API key in Settings › Reading the words."; return
        }
        _progress.value = Progress(0, 0, book.pages().size, "Starting")
        _screen.value = Screen.Digitizing(book.id)
        job = viewModelScope.launch {
            try {
                val s = _settings.value
                if (s.useServer) ServerClient(s.serverUrl, s.token, s.reader, s.awayUrl).digitize(book) { _progress.value = it }
                else Digitizer(book).digitize { _progress.value = it }
                book.markDigitized()
                _screen.value = Screen.Result(book.id)
            } catch (e: Exception) {
                _error.value = "Digitizing failed: ${e.message}"
                _screen.value = Screen.Pages(book.id)
            } finally {
                _progress.value = null
                refresh()
            }
        }
    }
}
