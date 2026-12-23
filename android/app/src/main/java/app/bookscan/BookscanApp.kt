package app.bookscan

import android.app.Application

class BookscanApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Updater.app = Updater.App("Bookscan", BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, BuildConfig.UPDATE_REPO,
            apk = "Bookscan.apk", info = "version.json", reopenAfterUpdate = { Settings.load(it).reopenAfterUpdate })
    }
}
