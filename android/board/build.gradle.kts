// What Bookscan and the chess app share: the board view (the web app in desktop/bookscan/chess_app) and self-updating.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.bookscan.board"
    compileSdk = 35
    defaultConfig { minSdk = 26 }
    // The board view lives with the desktop app; the phone apps pack the same files.
    sourceSets["main"].assets.srcDir("../../desktop/bookscan/chess_app")
    // Stockfish with all cores, if stockfish.sh was run
    sourceSets["main"].assets.srcDir("build/stockfish/assets")
    sourceSets["main"].jniLibs.srcDir("build/stockfish/jni")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    api("androidx.webkit:webkit:1.12.1")
    api("androidx.core:core-ktx:1.15.0")
    api("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
