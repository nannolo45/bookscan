package app.chessbooks

import android.app.Application
import app.bookscan.Updater

class ChessBooksApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Updater.app = Updater.App("Chess Books", BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, BuildConfig.UPDATE_REPO,
            apk = "ChessBooks.apk", info = "chess-version.json")
    }
}
