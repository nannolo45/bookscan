package app.chessbooks

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/**
 * The PGN files in one folder of the phone and its subfolders. It answers the same two questions as
 * the server's PGN folder does for Bookscan (desktop/bookscan/pgns.py): the list, and one file.
 */
class PgnFolder(private val context: Context) {
    private val prefs = context.getSharedPreferences("folder", Context.MODE_PRIVATE)
    private var found: Map<String, Uri> = emptyMap()

    private val root: Uri? get() = prefs.getString("uri", null)?.let(Uri::parse)

    /** Remembers the folder, with the right to read it also after a restart. */
    fun choose(tree: Uri) {
        val files = context.contentResolver
        files.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        root?.takeIf { it != tree }?.let { runCatching { files.releasePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }
        prefs.edit().putString("uri", tree.toString()).apply()
        synchronized(this) { found = emptyMap() }
    }

    fun answer(url: Uri): ByteArray {
        if (url.path == "/api/pgns") return list().toString().toByteArray()
        val path = url.getQueryParameter("path").orEmpty()
        val file = synchronized(this) { found[path] } ?: run { list(); synchronized(this) { found[path] } }
            ?: throw IOException("This file is no longer in the folder.")
        return context.contentResolver.openInputStream(file)?.use { it.readBytes() } ?: throw IOException("This file can't be read.")
    }

    private fun list(): JSONObject {
        val tree = root ?: return JSONObject().put("server", false).put("folder", false).put("files", JSONArray())
        val files = JSONArray()
        val uris = HashMap<String, Uri>()
        val ok = try { scan(tree, files, uris); true } catch (e: SecurityException) { false } catch (e: IllegalArgumentException) { false }
        synchronized(this) { found = uris }
        return JSONObject().put("server", true).put("folder", ok).put("files", files)
    }

    private fun scan(tree: Uri, files: JSONArray, uris: MutableMap<String, Uri>) {
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
        val folders = ArrayDeque(listOf(DocumentsContract.getTreeDocumentId(tree) to ""))
        val seen = HashSet<String>()
        while (folders.isNotEmpty() && files.length() < MAX_FILES) {
            val (id, path) = folders.removeFirst()
            if (!seen.add(id)) continue
            val inside = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
            val rows = context.contentResolver.query(inside, columns, null, null, null) ?: continue
            rows.use { c ->
                while (c.moveToNext()) {
                    val name = c.getString(1) ?: continue
                    if (name.startsWith(".")) continue
                    if (c.getString(2) == Document.MIME_TYPE_DIR) { folders.add(c.getString(0) to "$path$name/"); continue }
                    if (!name.endsWith(".pgn", ignoreCase = true)) continue
                    uris[path + name] = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0))
                    val changed = c.getLong(4) / 1000
                    files.put(JSONObject().put("path", path + name).put("size", c.getLong(3)).put("changed", changed).put("added", changed))
                }
            }
        }
    }

    private companion object { const val MAX_FILES = 20_000 }
}
