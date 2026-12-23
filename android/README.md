# Bookscan for Android

Digitize books with your phone: scan pages, get a searchable PDF, an EPUB and HTML/Markdown with every picture.

* Scanning uses Google's on-device document scanner (edge detection, perspective fix, clean-up, gallery import).
* Text is read on the phone with ML Kit (Latin script: English, Italian, French, German, Spanish...). No internet needed after install.
* Pictures, maps, diagrams and tables are cut out as images and placed in reading order.

Needs Android 8.0+ with Google Play services.

## Build

Requires JDK 17+ and the Android SDK (platform 35). Then:

    board/stockfish.sh           # once, needs an NDK: Stockfish for all cores (without it, the one inside the page is used)
    ./gradlew assembleRelease

The APKs are `app/build/outputs/apk/release/app-release.apk` and `chess/build/outputs/apk/release/chess-release.apk` (signed with the debug key, for personal sideloading).

## Modules

* `app`: Bookscan.
* `chess`: Chess Books, the chess board as an app of its own.
* `board`: what both share, the board view (packed from `desktop/bookscan/chess_app`) and self-updating.
