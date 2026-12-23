plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.bookscan"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.bookscan"
        minSdk = 26
        targetSdk = 35
        // CI numbers every build, so each new APK is an update of the one before.
        versionCode = System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 1
        versionName = "0.1." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
        // Where the app looks for updates (the GitHub repo whose "latest" release CI fills).
        val repo = System.getenv("GITHUB_REPOSITORY") ?: "nannolo45/bookscan"
        buildConfigField("String", "UPDATE_REPO", "\"$repo\"")
    }

    // One fixed key (from the repo secrets in CI) so updates install over the old app.
    val keystore = System.getenv("BOOKSCAN_KEYSTORE")?.let { file(it) }?.takeIf { it.exists() }
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = keystore
            storePassword = System.getenv("BOOKSCAN_KEYSTORE_PASSWORD")
            keyAlias = "bookscan"
            keyPassword = System.getenv("BOOKSCAN_KEYSTORE_PASSWORD")
        }
    }

    // The board view for chess books lives with the desktop app; the phone packs the same files.
    sourceSets["main"].assets.srcDir("../../desktop/bookscan/chess_app")

    buildTypes {
        release {
            isMinifyEnabled = false
            // Without the release key (local builds) fall back to the debug key so the APK still installs.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.exifinterface:exifinterface:1.3.7")

    // Google's on-device document scanner: edge detection, perspective fix, clean-up.
    implementation("com.google.android.gms:play-services-mlkit-document-scanner:16.0.0-beta1")
    // On-device OCR for Latin-script languages (English, Italian, French, German, ...).
    implementation("com.google.mlkit:text-recognition:16.0.1")
    // QR scanner for pairing with a processing server (no camera permission needed).
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")
}
