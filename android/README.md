# Bookscan for Android

Digitize books with your phone: scan pages, get a searchable PDF, an EPUB and HTML/Markdown with every picture.

* Scanning uses Google's on-device document scanner (edge detection, perspective fix, clean-up, gallery import).
* A book that already is a PDF can be opened instead: its pages become the pages of the book.
* Text is read on the phone with ML Kit (Latin script: English, Italian, French, German, Spanish...). No internet needed after install.
* Pictures, maps, diagrams and tables are cut out as images and placed in reading order.

Needs Android 8.0+ with Google Play services.

## Build

Requires JDK 17+ and the Android SDK (platform 35). Then:

    ./gradlew assembleRelease

The APK is `app/build/outputs/apk/release/app-release.apk` (signed with the debug key, for personal sideloading).
