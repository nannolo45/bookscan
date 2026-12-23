package app.bookscan

import android.content.Context
import android.net.Uri

/** App settings, kept in SharedPreferences. */
data class Settings(
    val theme: String = "system",      // "system", "light" or "dark"
    val processing: String = "phone",  // "phone" or "server"
    val serverUrl: String = "",
    val awayUrl: String = "",          // optional second address, e.g. the NAS's Tailscale address
    val token: String = "",
    val reader: String = "ocr",        // "ocr" or "claude" (server mode: Claude reads the words)
    val reopenAfterUpdate: Boolean = true,  // needs the "Display over other apps" permission, see Updater
) {
    val useServer get() = processing == "server" && serverUrl.isNotBlank() && token.isNotBlank()

    companion object {
        private const val PREFS = "settings"

        fun load(context: Context): Settings {
            val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            return Settings(
                theme = p.getString("theme", "system")!!,
                processing = p.getString("processing", "phone")!!,
                serverUrl = p.getString("serverUrl", "")!!,
                awayUrl = p.getString("awayUrl", "")!!,
                token = p.getString("token", "")!!,
                reader = p.getString("reader", "ocr")!!,
                reopenAfterUpdate = p.getBoolean("reopenAfterUpdate", true),
            )
        }

        fun save(context: Context, s: Settings) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString("theme", s.theme).putString("processing", s.processing)
                .putString("serverUrl", s.serverUrl.trim().trimEnd('/'))
                .putString("awayUrl", s.awayUrl.trim().trimEnd('/')).putString("token", s.token.trim())
                .putString("reader", s.reader).putBoolean("reopenAfterUpdate", s.reopenAfterUpdate)
                .apply()
        }

        /** Reads the pairing code the server shows: bookscan://pair?url=...&token=... */
        fun fromPairingLink(current: Settings, link: String): Settings? {
            val uri = runCatching { Uri.parse(link.trim()) }.getOrNull() ?: return null
            if (uri.scheme != "bookscan" || uri.host != "pair") return null
            val url = uri.getQueryParameter("url") ?: return null
            val token = uri.getQueryParameter("token") ?: return null
            val away = uri.getQueryParameter("url2")?.trimEnd('/') ?: current.awayUrl
            return current.copy(processing = "server", serverUrl = url.trimEnd('/'), awayUrl = away, token = token)
        }
    }
}
