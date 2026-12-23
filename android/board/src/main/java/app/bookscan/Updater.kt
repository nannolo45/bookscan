package app.bookscan

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings as AndroidSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Self-updates from the GitHub "latest" release that CI publishes on every push to main.
 * For each app CI uploads the APK and then a small file about it ({versionCode, versionName, sha256}).
 * The app sets [app] when it starts (in its Application, as the receivers below may run without a screen).
 * Android only installs an update signed with the same key as the installed app, so this
 * works once CI signs with the fixed release key (repo secrets ANDROID_KEYSTORE_*).
 */
object Updater {
    /** Which app this is, and the names of its two files in the release of [repo]. */
    class App(
        val name: String, val versionCode: Int, val versionName: String,
        val repo: String, val apk: String, val info: String,
        val reopenAfterUpdate: (Context) -> Boolean = { false },
    ) {
        val apkUrl get() = "https://github.com/$repo/releases/download/latest/$apk"
        internal val infoUrl get() = "https://github.com/$repo/releases/download/latest/$info"
    }

    lateinit var app: App

    data class Release(val versionCode: Int, val versionName: String, val sha256: String)

    sealed class State {
        data object Idle : State()
        data object Checking : State()
        data object UpToDate : State()
        data class Available(val release: Release) : State()
        data class Downloading(val release: Release, val percent: Int) : State()
        data object Installing : State()
        data class Failed(val message: String) : State()
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state

    private var checkedAt = 0L

    /** Whether the last look for an update was more than an hour ago. */
    fun isOld() = SystemClock.elapsedRealtime().let { checkedAt == 0L || it - checkedAt > 3_600_000 }

    suspend fun check() {
        if (_state.value is State.Downloading || _state.value is State.Installing) return
        checkedAt = SystemClock.elapsedRealtime()
        _state.value = State.Checking
        _state.value = try {
            val r = fetchLatest()
            if (r.versionCode > app.versionCode) State.Available(r) else State.UpToDate
        } catch (e: java.io.FileNotFoundException) {
            State.Failed("No update has been published on GitHub yet.")
        } catch (e: Exception) {
            State.Failed("Could not check for updates: ${e.message}")
        }
    }

    /** Downloads the new APK and hands it to Android's installer. */
    suspend fun update(context: Context, r: Release) {
        val ctx = context.applicationContext
        if (!ctx.packageManager.canRequestPackageInstalls()) {
            // One-time switch: "Allow from this source" for this app.
            ctx.startActivity(Intent(AndroidSettings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            _state.value = State.Failed("Allow ${app.name} to install apps, then tap Update again.")
            return
        }
        try {
            _state.value = State.Downloading(r, 0)
            val apk = download(ctx, r)
            _state.value = State.Installing
            install(ctx, apk)
        } catch (e: Exception) {
            _state.value = State.Failed("Update failed: ${e.message}")
        }
    }

    private suspend fun fetchLatest(): Release = withContext(Dispatchers.IO) {
        val json = JSONObject(open(app.infoUrl).inputStream.bufferedReader().use { it.readText() })
        Release(json.getInt("versionCode"), json.getString("versionName"), json.getString("sha256").lowercase())
    }

    private suspend fun download(context: Context, r: Release): File = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "updates").apply { deleteRecursively(); mkdirs() }
        val file = File(dir, app.apk)
        val conn = open(app.apkUrl)
        val total = conn.contentLengthLong
        val digest = MessageDigest.getInstance("SHA-256")
        conn.inputStream.use { input ->
            file.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                var done = 0L
                var lastPct = -1
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n); digest.update(buf, 0, n); done += n
                    val pct = if (total > 0) (done * 100 / total).toInt() else 0
                    if (pct != lastPct) { lastPct = pct; _state.value = State.Downloading(r, pct) }
                }
            }
        }
        val sha = digest.digest().joinToString("") { "%02x".format(it) }
        // A newer build may have replaced the APK while version.json was still the old one.
        if (sha != r.sha256) throw IllegalStateException("the download did not match the release, try again in a minute")
        file
    }

    private fun install(context: Context, apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            // Android 12+: no confirmation tap once the app itself installed the current version.
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("update.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val pi = PendingIntent.getBroadcast(context, id, Intent(context, UpdateReceiver::class.java), flags)
            markUpdateStarted(context, true)
            session.commit(pi.intentSender)
        }
    }

    // Android closes the app to replace it, then tells the new version (MY_PACKAGE_REPLACED). Since
    // Android 10 an app may only open itself from there if it can display over other apps.

    fun canReopen(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || AndroidSettings.canDrawOverlays(context)

    fun askToAllowReopen(context: Context) {
        val page = Intent(AndroidSettings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
        context.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun prefs(context: Context) = context.getSharedPreferences("updater", Context.MODE_PRIVATE)

    /** Remembered on disk, and at once: the process ends as soon as the install goes through. */
    private fun markUpdateStarted(context: Context, started: Boolean) {
        prefs(context).edit().putBoolean("startedHere", started).commit()
    }

    /** Opens the new version, but only after an update that was started from inside the app. */
    internal fun onReplaced(context: Context) {
        val startedHere = prefs(context).getBoolean("startedHere", false)
        markUpdateStarted(context, false)
        if (!startedHere || !app.reopenAfterUpdate(context) || !canReopen(context)) return
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun open(url: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000; conn.readTimeout = 30_000
        conn.instanceFollowRedirects = true  // github.com redirects to its download host
        if (conn.responseCode == 404) throw java.io.FileNotFoundException(url)
        if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
        return conn
    }

    internal fun onInstallResult(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status != PackageInstaller.STATUS_PENDING_USER_ACTION && status != PackageInstaller.STATUS_SUCCESS)
            markUpdateStarted(context, false)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)?.let(context::startActivity)
            }
            PackageInstaller.STATUS_SUCCESS -> _state.value = State.UpToDate  // usually the app restarts first
            PackageInstaller.STATUS_FAILURE_ABORTED -> _state.value = State.Failed("Update cancelled.")
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                _state.value = State.Failed("This update is signed with a different key than the installed app. " +
                    "Uninstall ${app.name} once and install the new APK from GitHub; later updates then work from here.")
            else -> _state.value = State.Failed("Update failed: " +
                (intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "unknown error"))
        }
    }
}

class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = Updater.onInstallResult(context, intent)
}

/** Runs in the new version, right after it replaced the old one. */
class ReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) Updater.onReplaced(context)
    }
}
