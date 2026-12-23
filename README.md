# Bookscan

Turn a printed book into a digital one: photograph the pages, and get

* a **searchable PDF** that looks like the printed book,
* an **EPUB** for phones and e-readers,
* **HTML and Markdown** with the text as real text and every picture, map and diagram as its own image.

Once a book is digitized you can make other versions of it without rescanning, for example text only, or with tables as text or as pictures.

Made for digitizing wargame rulebooks and other illustrated books.

| | |
|---|---|
| [`desktop/`](desktop) | Desktop app for Windows and Linux, the processing server, and its Docker image for a NAS |
| [`android/`](android) | Android app: scan pages with the camera, process on the phone or on your server. Also **Chess Books**, the chess board as an app of its own |

## Download

Get the builds from [Releases](../../releases) ("latest build" is updated on every change):

* `Bookscan-Setup.exe`: Windows installer
* `Bookscan-linux-x86_64.tar.gz` or `Bookscan-x86_64.AppImage`: Linux
* `Bookscan.apk`: Android (allow "install unknown apps" for your browser or file manager)
* `ChessBooks.apk`: Chess Books for Android, see below

The Android app updates itself: each time it opens it checks the "latest build" release
(`version.json`) and offers an **Update** button. The first update asks you to allow Bookscan
to install apps; on Android 12 and newer later updates install without a confirmation screen.
Bookscan reopens by itself after an update once you turn on Settings › App updates ›
**Reopen after an update** (Android asks to let it display over other apps).
Updates need the repository secrets `ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD`, so
every build is signed with the same key (without them CI skips `version.json`).

Every push builds all three with GitHub Actions (see the Actions tab).

## Chess Books

The chess board of Bookscan as a small Android app of its own (Android 8 or newer), made to give to friends: it needs
no server, no Claude and no Google Play services, and works offline. Install
[ChessBooks.apk](https://github.com/nannolo45/bookscan/releases/download/latest/ChessBooks.apk); it updates itself the
same way as Bookscan.

* Opens PGN, EPUB and PDF files, also from "Open with" and "Share" in other apps, or lists every PGN in a folder of the phone.
* Stockfish on several cores of the phone, variations, exercises and line drills, all without a connection. Optional: the
  analysis Lichess has stored for known positions, and any position on Lichess's own board.
* **Download all my books** in Bookscan's chess library makes one .zip of every book, with folders and training records.
  Open that .zip in Chess Books to have it all there. A .zip with just PGN files works too.
* Your own notes: **Annotate** writes down the moves you play, with your words between them, variations inside variations and a
  colour. Notes show in the book's text, can be trained, and go along in the PGN and in **Download all my books**. What you
  try on the board without it is forgotten.
* **Your repertoires** collects the openings you play from your books, for White and for Black, and saves them as PGN. **Train today's moves**
  asks for the ones that are due.
* Optional: **Connect your NAS** (or scan the QR code of your Bookscan server) to open its PGN folder, and to keep repertoires
  and training in step between devices.

Scanning paper books stays in Bookscan. Both apps use the same board (`desktop/bookscan/chess_app`).

## Process on a NAS

Run the server in Docker on a NAS (e.g. UGREEN NASync DH4300 Plus) and let the phone and the desktop app send pages to it. Steps: [desktop/README.md](desktop/README.md#processing-server-for-the-phone-app).
