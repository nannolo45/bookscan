# bookscan

Turn photos of a book (phone or mirrorless camera) into a real digital book:

* **Searchable PDF** that looks exactly like the printed pages, with selectable, searchable text.
* **Markdown + HTML** with the text as editable text, headings kept, and every picture, map and diagram saved as its own image in the right place.
* **EPUB** for reading on a phone, tablet or e-reader.

Everything runs on your own computer. Nothing is uploaded anywhere.

## What it does to each photo

1. Finds the page edges and flattens the perspective, so a photo taken at an angle becomes a straight page.
2. Splits two-page spreads into two pages (landscape photos, at the fold).
3. Straightens slightly tilted text.
4. Evens out the light: paper turns white, shadows and the phone's light falloff disappear, colour illustrations keep their colour.
5. Reads the text (Tesseract OCR) and builds the searchable PDF.
6. Pulls apart text and images and writes the digital version.

## Install

**Windows 11:** download `Bookscan-Setup.exe` from [Releases](../../releases) and run it. Everything is included (Tesseract too). Windows may warn that the publisher is unknown: choose "More info → Run anyway".

**Linux (Fedora, Ubuntu, …):** download `Bookscan-linux-x86_64.tar.gz` from [Releases](../../releases), unpack it and run `./install-linux.sh`. Bookscan then appears in your app menu. Or use `Bookscan-x86_64.AppImage`: make it executable and double-click it (on Fedora, if it doesn't start, run it once with `--appimage-extract-and-run` or install `fuse-libs`).

The app opens in its own window using Edge (Windows) or Chrome/Chromium if installed (Linux); otherwise it opens in your normal browser.

**From source (developers):** Python 3.10+, Tesseract installed, then `pip install .` and run `bookscan-ui`.

## Use it

**Point and click:** start Bookscan. Create a book from a folder of photos (or drop photos into the window), drag pages into order, press **Digitize book**, then read it or export PDF, EPUB, HTML or Markdown. Books are kept in `Documents\Bookscan` (Windows) or `~/Bookscan` (Linux). In **Settings** you can switch light/dark mode and choose to process on your NAS instead of this computer.

**Command line:**
```
bookscan path/to/photos -t "My Rulebook" -l eng
bookscan path/to/photos -l ita --split yes          # always split spreads
bookscan path/to/photos -l eng+ita --page-width-mm 216
bookscan path/to/photos --pdf-only                  # just the searchable PDF
```
Run `bookscan --help` for all options.

Output folder (`<photos>_digital` by default):
```
My Rulebook.pdf        searchable PDF
My Rulebook.epub       e-book
digital/book.md        editable text with images
digital/book.html      the same, ready to open in a browser
digital/images/        every picture, map and diagram
pages/                 the cleaned page images
versions/              other versions you made (see below)
```

## A real digital copy, not photos

The main PDF is the book typeset again: real text flowing in the book's columns at one size,
headings, lists, tables, contents and index rebuilt, pictures cut out and placed where they were.
Fonts are TeX Gyre Pagella (GUST licence) and Cinzel (SIL OFL), see `bookscan/fonts`. The photos
with hidden text are kept too, as `<title> (scanned pages).pdf`.

Each page is first described in `digital/pages.json` (blocks with their place on the page,
text with italics and bold, tables, pictures). The PDF, EPUB, HTML and Markdown are all made
from that file.

**Who reads the pages** (Settings → Reading the words, or per book):

* **Free OCR** (Tesseract): offline and free. Fine on clean pages; photos of curved pages give
  misread words and simpler layouts.
* **My Claude plan**: Claude reads each page, words and layout. Bookscan starts the official
  Claude Code program on your computer, which uses your Pro, Max or Ultra plan's limits.
  One-time setup: install Claude Code (Windows PowerShell:
  `irm https://claude.ai/install.ps1 | iex`; Linux: `curl -fsSL https://claude.ai/install.sh | bash`), run `claude` in a terminal and sign in. Bookscan never
  sees or stores your sign-in. In the desktop app this always runs on your computer, also when a server is set.
  **On the server (for the phone):** the Docker image includes Claude Code. On your computer run
  `claude setup-token`, sign in, and put the token it prints in `CLAUDE_CODE_OAUTH_TOKEN` in
  docker-compose.yml, then restart the container. In the phone's Settings choose *My Claude plan*
  and tap *Check Claude on the server*.
* **Claude with an API key**: the same reading, billed per page to an Anthropic API key
  (console.anthropic.com; Max and Ultra plans include monthly API credit). Also works on the
  server: set `ANTHROPIC_API_KEY` in docker-compose.yml.

**Reading in a Claude chat (no key, no Claude Code).** On a finished book use *Export pages for a
Claude chat*: the folder `for-claude-chat` gets one subfolder per 10 pages, with the pictures
(at most 2000 px, well under the upload limits) and `PROMPT.txt`. Drop the pictures into a chat
on claude.ai, paste the prompt, and save or copy the JSON answer. *Import Claude's answer*
takes the pasted reply or the file and rebuilds the book with those pages.

**Proofreading.** *Proofread pages* shows each page next to its text blocks. Click a part of the
page to find its text, fix it and *Save and rebuild*: the PDF, HTML and EPUB are made again
without reading the photos again. Checked and imported pages are kept when you digitize again.

**Changed some photos?** Just digitize the book again. Pages are recognized by their picture, so
only new or changed photos are cleaned, uploaded and read by Claude, even if pages moved; then
the PDF, EPUB and HTML are put together again from all pages. A page Claude could not read last
time is tried again too. (OCR done on the phone itself, without a server, always reads every page.)

**Report.** Each run ends with a list of what did not work out, page by page: photos that could not be
opened, pages Claude could not read, words marked [?], pages with nothing on them, diagrams that
stayed photos. On the phone it is under Export on the book's page, in the desktop app it is
**Digitizing report**, and it is saved as `digital/report.txt`.

## Other versions of a book

The saved book keeps every table twice (as a real table and as a picture), so you can make
other versions later without scanning again: text only with no pictures, tables as text,
tables as pictures, or both. In the desktop app use **Make another version** on the book's
page; on the phone, **Make another version** under Export. From the command line or on the NAS:

```
bookscan version "My Rulebook_digital" --no-images --tables table --formats epub,pdf
```

Each version goes in its own folder under `versions/`.

## Chess books

Set **Kind of book** to *Chess book* (on the phone: the **Chess book** chip on the page grid) and choose a
Claude reader; free OCR can't read piece symbols or diagrams. Then Bookscan also:

* reads the moves exactly, with bold main lines, and turns piece symbols into letters;
* turns every diagram into a position (FEN). Each one is read twice, and marked when the two readings differ;
* draws the boards cleanly in the PDF and EPUB, with the FEN in the EPUB picture's description;
* writes `digital/lesson.json`, which **Study on a board** opens: click any move, analyse with Stockfish,
  train the book's exercises and lines, and export the games as PGN.

The board's library lists every PGN in one folder of the NAS, subfolders included, together with the books on this
device. Sort by any number of things in turn, put books in folders of your own (**Select** or **⋮**) and save an order
with its filters as a view; folders and views stay on the device and go along in a library export. Give the
folder to the server as a volume in `docker-compose.yml` (`- /volume1/Chess:/pgn:ro`) and recreate the container.
New files show up by themselves; a file you opened stays on the device, so it also opens without the NAS.
**Download all my books** copies every PGN of the NAS to the device, or saves all books as one .zip (PGN and PDF files,
folders, views, repertoires and training records) that this library and the Chess Books app can open.

The arrows above the text open a large reading view; a tapped move then shows a small board under the text.

Side lines written inside a PGN's comments are clickable too, and exported online courses get their chapters,
headings and paragraphs back. **Let Claude tidy the text** goes further: Claude restores the layout of the comments
(it needs a Claude reader; the moves and words are checked to be unchanged, and the answers are kept in
`~/.bookscan/claude-cache/comments`).

**Your repertoires** collect the openings you play. Go to a move in a book and tap **+ Repertoire** to add the line up to
there, to its end, with its side lines, or the whole page, chapter or book. When two books give you different moves in the
same position, your move stays and the new one waits under **To do**. There you also find the gaps, where you have no answer yet, and Stockfish can check your moves for
mistakes. Open a PGN of your own games there to see where you left the repertoire, and what opponents played that it does not cover. You can also play moves in on the board or add
a PGN file, and save a repertoire as PGN. Of several repertoires for one colour one is the main one; another can take its
place for a while.

**Train today's moves** asks for the moves of the main repertoires that are due: the app plays the opponent, you answer.
New moves (10 a day, you can change it) are shown first and asked for later in the same session. The schedule is
[FSRS](https://github.com/open-spaced-repetition/ts-fsrs). Under **Train** in a repertoire are its chapters, named after
their opening, with your progress; untick one to leave it out.

With a server, repertoires and training records stay in step between the phone, the desktop and the Chess Books app: they are
compared each time the chess library is shown, and changes made in two places are merged. The server keeps them in
`~/.bookscan/repertoires` (in Docker: the `/data` volume). Without a connection everything works on, and catches up later.

**Chess board** on the first screen opens the same view without a scanned book, for your own PGN files
(up to 1000 games each), EPUBs and PDFs. Games, variations, comments, `!`/`?` marks and start positions are kept.

To correct a diagram, use **Proofread pages** on the desktop (this also fixes the PDF and EPUB) or
**Change position** on the board. From the command line: `bookscan photos --reader claude-code --kind chess`.

The board view is in `bookscan/chess_app` (phone and desktop use the same files). It includes chessground
and Stockfish.js, both GPL-3.0, and opening names from the Lichess opening tables (CC0); all licences are in `bookscan/chess_app/licenses`.
Tests: `python -m unittest discover -s tests` and `node --test tests/chess/*.test.mjs`.

## Taking good photos

* Lay the book flat on a dark, plain surface (a dark tablecloth works well). The contrast lets the app find the page edges.
* Shoot from straight above, filling most of the frame. A small angle is fine; it gets corrected.
* Use even light: daylight from a window or two lamps from the sides. Avoid the flash (glare on glossy pages).
* For a mirrorless camera: f/5.6 to f/8, ISO as low as the light allows, a tripod or copy stand if you have one. 20+ megapixels is more than enough.
* Phone: turn off "Live" and HDR "Smart" modes if pages look over-processed; hold the phone flat and parallel to the page.
* Keep photo file names in page order (cameras do this automatically). Retake a page? Name the new file so it sorts in the same place.
* Glossy rulebook pages: tilt the light, not the camera, until reflections disappear.

## Which engine?

| | Basic (built in) | Docling (optional) |
|---|---|---|
| Text, headings, paragraphs | yes | yes, better on complex layouts |
| Pictures, maps, diagrams as images | yes | yes |
| Tables | ruled tables rebuilt as real tables, others kept as images | rebuilt as real tables |
| Sidebars, boxed rules, captions | ok | good |
| Speed (CPU) | seconds per page | 5 to 20 s per page |

After converting, skim the Markdown or HTML for OCR slips (common ones: `l`/`1`, `O`/`0`, unit counters read as text). Markdown is plain text, so any editor works; Obsidian or Typora make it pleasant.

## Processing server (for the phone app)

The Bookscan phone app can send pages to a computer or NAS and let it do the heavy work (much faster for a 300-page book, and with Docling it rebuilds tables).

On a computer: `pip install ".[docling]"`, then run `bookscan-server`. A page opens with a QR code; in the app go to **Settings → On my server → Scan pairing code**.

### On a UGREEN NAS (DH4300 Plus or any UGOS Pro model with Docker)

**Easiest:** use the ready-made image. In **Docker → Project → Create**, paste [`docker-compose.ghcr.yml`](docker-compose.ghcr.yml), set `BOOKSCAN_URL` to your NAS's address and deploy. Redeploying the project later fetches the newest version. To build the image on the NAS yourself instead:

The DH4300 Plus has an ARM64 processor (Rockchip RK3588C) and 8 GB RAM; this image builds natively on it.

1. In UGOS Pro, install **Docker** from the App Center.
2. In **Files**, create a folder such as `docker/bookscan` and copy into it the contents of this folder (`Dockerfile`, `docker-compose.yml`, `pyproject.toml`, `README.md` and the `bookscan` folder).
3. Edit `docker-compose.yml`: set `BOOKSCAN_URL` to your NAS's address (UGOS Pro shows it under Control Panel → Network, e.g. `http://192.168.1.50:8790`) Leave `BOOKSCAN_TOKEN` empty: the server makes a safe token and keeps it (or set your own, letters and numbers only).
4. Open **Docker → Project → Create**, name it `bookscan`, choose the `docker/bookscan` folder as the path; it picks up `docker-compose.yml`. Deploy. The first build downloads and installs everything and takes about 15–30 minutes on the NAS.
   *If the Project screen refuses to build:* enable SSH in Control Panel → Terminal, log in and run `cd /volume1/docker/bookscan && sudo docker compose up -d --build`.
5. Open `http://<NAS address>:8790` in a browser: it should say *Bookscan server is running*. The container's **Log** prints the pairing QR code, the address, the token and a `/pair?token=…` link that shows the QR code in a browser. In the app go to **Settings → On my server**, then scan the code or type the address and token, and tap **Save and test**.

Processing speed on the NAS: a few seconds per page with the basic engine; with Docling expect roughly 10–30 s per page on the first run, so a 300-page book is a job for an evening. The first Docling run also downloads about 500 MB of models into `data/models`. To trade table rebuilding for speed, set `WITH_DOCLING: "false"` (smaller image) or `BOOKSCAN_ENGINE: "basic"`.

Away from home: install Tailscale on the NAS (UGOS Pro App Center) and on the phone, and use the NAS's Tailscale address as `BOOKSCAN_URL`.
