# Bookscan

Turn a printed book into a digital one: photograph the pages, or open a PDF you already have, and get

* a **searchable PDF** that looks like the printed book,
* an **EPUB** for phones and e-readers,
* **HTML and Markdown** with the text as real text and every picture, map and diagram as its own image.

Once a book is digitized you can make other versions of it without rescanning, for example text only, or with tables as text or as pictures.

Made for digitizing wargame rulebooks and other illustrated books.

| | |
|---|---|
| [`desktop/`](desktop) | Desktop app for Windows and Linux, the processing server, and its Docker image for a NAS |
| [`android/`](android) | Android app: scan pages with the camera, process on the phone or on your server |

## Download

Get the builds from [Releases](../../releases) ("latest build" is updated on every change):

* `Bookscan-Setup.exe`: Windows installer
* `Bookscan-linux-x86_64.tar.gz` or `Bookscan-x86_64.AppImage`: Linux
* `Bookscan.apk`: Android (allow "install unknown apps" for your browser or file manager)

The Android app updates itself: each time it opens it checks the "latest build" release
(`version.json`) and offers an **Update** button. The first update asks you to allow Bookscan
to install apps; on Android 12 and newer later updates install without a confirmation screen.
Bookscan reopens by itself after an update once you turn on Settings › App updates ›
**Reopen after an update** (Android asks to let it display over other apps).
Updates need the repository secrets `ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD`, so
every build is signed with the same key (without them CI skips `version.json`).

Every push builds all three with GitHub Actions (see the Actions tab).

## Chess books

Bookscan reads printed chess books too: moves, bold main lines and diagrams. Next to the PDF and EPUB it makes a .zip that
the Chess Books app opens, to play through the book on a board. The book can also be a PDF. Steps: [desktop/README.md](desktop/README.md#chess-books).
Chess Books was part of this repository until version 0.1.80 and is now a project of its own.

## Process on a NAS

Run the server in Docker on a NAS (e.g. UGREEN NASync DH4300 Plus) and let the phone and the desktop app send pages to it. Steps: [desktop/README.md](desktop/README.md#processing-server-for-the-phone-app).
