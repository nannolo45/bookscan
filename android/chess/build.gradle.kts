// Chess Books: the board view as an app of its own, without a server, Claude or Google Play services.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.chessbooks"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.chessbooks"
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
    buildFeatures { buildConfig = true }
    packaging { jniLibs { useLegacyPackaging = true } }      // Stockfish is a program: it has to be a file on the phone
}

dependencies {
    implementation(project(":board"))
    implementation("androidx.activity:activity-ktx:1.9.3")
}
