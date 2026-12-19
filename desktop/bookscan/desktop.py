"""Bookscan desktop app: the same screens as the phone app, in a window on Windows or Linux.

Books live in Documents/Bookscan (Windows) or ~/Bookscan (Linux). Processing runs on
this computer, or on your NAS / server running bookscan-server.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import uuid
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file
from PIL import Image, ImageOps

from . import __version__
from .pipeline import Job, choose_engine, run, safe_name
from .preprocess import IMAGE_EXTS
from .remote import Remote
from .versions import VersionOptions, make_version
from .tools import app_data_dir

DATA = app_data_dir()
BOOKS = DATA / "books"
SETTINGS = DATA / "settings.json"
DEFAULTS = {"theme": "system", "processing": "local", "server_url": "", "token": "", "lang": "eng",
            "reader": "ocr", "anthropic_key": ""}
LANGS = {"eng": "English", "ita": "Italiano", "fra": "Français", "deu": "Deutsch", "spa": "Español"}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 ** 3
PROGRESS: dict[str, dict] = {}


# ------------------------------------------------------------------ storage

def settings() -> dict:
    s = dict(DEFAULTS)
    if SETTINGS.exists():
        s.update(json.loads(SETTINGS.read_text(encoding="utf-8")))
    return s


def book_dir(bid: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{8}", bid):
        abort(404)
    d = BOOKS / bid
    if not (d / "meta.json").exists():
        abort(404)
    return d


def meta(d: Path) -> dict:
    return json.loads((d / "meta.json").read_text(encoding="utf-8"))


def save_meta(d: Path, m: dict) -> None:
    (d / "meta.json").write_text(json.dumps(m), encoding="utf-8")


def photos(d: Path) -> list[Path]:
    p = d / "photos"
    return sorted([f for f in p.iterdir() if f.suffix.lower() in IMAGE_EXTS], key=lambda f: f.name) if p.exists() else []


def outputs(d: Path) -> dict:
    out = d / "output"
    m = meta(d)
    name = safe_name(m["title"])
    files = {}
    for kind, rel in (("pdf", f"{name}.pdf"), ("scan", f"{name} (scanned pages).pdf"), ("epub", f"{name}.epub"),
                      ("html", "digital/book.html"), ("md", "digital/book.md"), ("layout", "digital/layout.json")):
        if (out / rel).exists():
            files[kind] = rel
    return files


def book_info(d: Path) -> dict:
    m = meta(d)
    ph = photos(d)
    return {"id": d.name, "title": m["title"], "lang": m.get("lang", "eng"), "pages": [p.name for p in ph],
            "reader": m.get("reader", settings()["reader"]),
            "done": (d / "output" / ".done").exists(), "files": outputs(d),
            "running": PROGRESS.get(d.name, {}).get("state") == "running", "versions": versions(d)}


def versions(d: Path) -> list[dict]:
    root = d / "output" / "versions"
    res = []
    for v in sorted(root.iterdir()) if root.exists() else []:
        info = v / "version.json"
        if not info.exists():
            continue
        vi = json.loads(info.read_text(encoding="utf-8"))
        files = {}
        for f in sorted(v.iterdir()):
            kind = {".epub": "epub", ".pdf": "pdf", ".html": "html", ".md": "md"}.get(f.suffix.lower())
            if kind and kind in vi.get("formats", [kind]):
                files[kind] = f"versions/{v.name}/{f.name}"
        res.append({"slug": v.name, "name": vi["name"], "files": files})
    return res


def renumber(d: Path, order: list[str]) -> None:
    src = d / "photos"
    tmp = [(src / n, src / f"tmp_{i}{(src / n).suffix.lower()}") for i, n in enumerate(order)]
    for a, b in tmp:
        a.rename(b)
    for i, (_, b) in enumerate(tmp, 1):
        b.rename(src / f"{i:05d}{b.suffix}")
    (d / "output" / ".done").unlink(missing_ok=True)


# ------------------------------------------------------------------ API

@app.get("/")
def index():
    return PAGE


@app.get("/api/state")
def state():
    BOOKS.mkdir(parents=True, exist_ok=True)
    books = [book_info(d) for d in BOOKS.iterdir() if (d / "meta.json").exists()]
    books.sort(key=lambda b: (BOOKS / b["id"] / "meta.json").stat().st_mtime, reverse=True)
    s = public_settings()
    return jsonify(settings=s, books=books, langs=LANGS, version=__version__, folder=str(DATA),
                   engine=choose_engine("auto"))


def public_settings() -> dict:
    """Settings for the window: the API key itself never goes back to the page."""
    s = settings()
    s["anthropic_key_set"] = bool(s.pop("anthropic_key"))
    return s


@app.post("/api/settings")
def set_settings():
    s = settings()
    body = request.get_json() or {}
    s.update({k: v for k, v in body.items() if k in DEFAULTS and k != "anthropic_key"})
    if body.get("anthropic_key") is not None and (body["anthropic_key"].strip() or body.get("clear_key")):
        s["anthropic_key"] = body["anthropic_key"].strip()
    if s["reader"] not in ("ocr", "claude"):
        s["reader"] = "ocr"
    s["server_url"] = s["server_url"].strip().rstrip("/")
    s["token"] = s["token"].strip()
    SETTINGS.write_text(json.dumps(s), encoding="utf-8")
    return jsonify(public_settings())


@app.post("/api/test-claude")
def test_claude():
    from .claude_reader import check_key
    s = settings()
    if s["processing"] == "server":
        try:
            ok = Remote(s["server_url"], s["token"]).ping().get("claude")
            return jsonify(ok=bool(ok), message="The server has an Anthropic API key" if ok else
                           "The server has no ANTHROPIC_API_KEY set (add it in docker-compose.yml)")
        except Exception as e:
            return jsonify(ok=False, message=f"Could not reach the server: {e}")
    err = check_key(s["anthropic_key"] or None)
    return jsonify(ok=err is None, message=err or "Claude is ready to read your pages")


@app.post("/api/test-server")
def test_server():
    s = settings()
    try:
        info = Remote(s["server_url"], s["token"]).ping()
        eng = "tables rebuilt" if info.get("engine") == "docling" else "basic engine"
        return jsonify(ok=True, message=f"Connected · server {info.get('version')} · {eng}")
    except Exception as e:
        return jsonify(ok=False, message=f"Could not connect: {e}")


@app.post("/api/books")
def new_book():
    title = re.sub(r"[\\/:*?\"<>|]", "", (request.get_json() or {}).get("title", "")).strip() or "New book"
    d = BOOKS / uuid.uuid4().hex[:8]
    (d / "photos").mkdir(parents=True)
    save_meta(d, {"title": title, "lang": settings()["lang"]})
    return jsonify(book_info(d))


@app.get("/api/books/<bid>")
def get_book(bid):
    return jsonify(book_info(book_dir(bid)))


@app.patch("/api/books/<bid>")
def edit_book(bid):
    d = book_dir(bid)
    m = meta(d)
    body = request.get_json() or {}
    if body.get("title"):
        m["title"] = re.sub(r"[\\/:*?\"<>|]", "", body["title"]).strip() or m["title"]
    if body.get("lang") in LANGS:
        m["lang"] = body["lang"]
    if body.get("reader") in ("ocr", "claude"):
        m["reader"] = body["reader"]
    save_meta(d, m)
    return jsonify(book_info(d))


@app.delete("/api/books/<bid>")
def delete_book(bid):
    shutil.rmtree(book_dir(bid))
    return "", 204


@app.post("/api/books/<bid>/photos")
def add_photos(bid):
    d = book_dir(bid)
    files = sorted(request.files.getlist("photo"), key=lambda f: _natural(f.filename or ""))
    n = len(photos(d))
    for f in files:
        ext = Path(f.filename or "").suffix.lower()
        if ext not in IMAGE_EXTS:
            continue
        n += 1
        f.save(d / "photos" / f"{n:05d}{ext}")
    (d / "output" / ".done").unlink(missing_ok=True)
    return jsonify(book_info(d))


def _natural(name: str):
    name = Path(name).name
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


@app.post("/api/books/<bid>/order")
def reorder(bid):
    d = book_dir(bid)
    order = (request.get_json() or {}).get("pages", [])
    if sorted(order) != sorted(p.name for p in photos(d)):
        abort(400)
    renumber(d, order)
    return jsonify(book_info(d))


@app.delete("/api/books/<bid>/photos/<name>")
def delete_photo(bid, name):
    d = book_dir(bid)
    keep = [p.name for p in photos(d) if p.name != name]
    if len(keep) == len(photos(d)):
        abort(404)
    (d / "photos" / name).unlink()
    (d / "thumbs" / (name + ".jpg")).unlink(missing_ok=True)
    renumber(d, keep)
    shutil.rmtree(d / "thumbs", ignore_errors=True)
    return jsonify(book_info(d))


@app.get("/api/books/<bid>/thumb/<name>")
def thumb(bid, name):
    d = book_dir(bid)
    src = d / "photos" / name
    if not src.exists() or src.parent != d / "photos":
        abort(404)
    t = d / "thumbs" / f"{name}.{int(src.stat().st_mtime)}.jpg"
    if not t.exists():
        t.parent.mkdir(exist_ok=True)
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((360, 480))
            im.save(t, "JPEG", quality=80)
    return send_file(t, max_age=3600)


@app.get("/books/<bid>/out/<path:rel>")
def out_file(bid, rel):
    d = book_dir(bid)
    out = (d / "output").resolve()
    target = (out / rel).resolve()
    if out not in target.parents or not target.is_file():
        abort(404)
    return send_file(target, as_attachment=request.args.get("dl") == "1")


@app.post("/api/books/<bid>/open-folder")
def open_folder(bid):
    folder = book_dir(bid) / "output"
    folder.mkdir(exist_ok=True)
    if sys.platform == "win32":
        os.startfile(folder)  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", folder])
    else:
        subprocess.Popen(["xdg-open", folder])
    return "", 204


@app.post("/api/books/<bid>/digitize")
def digitize(bid):
    d = book_dir(bid)
    if PROGRESS.get(bid, {}).get("state") == "running":
        return jsonify(ok=True)
    ph = photos(d)
    if not ph:
        abort(400)
    m, s = meta(d), settings()
    reader = m.get("reader", s["reader"])
    prog = {"state": "running", "stage": 0, "page": 0, "total": len(ph), "message": "Starting",
            "error": None, "server": s["processing"] == "server"}
    PROGRESS[bid] = prog

    def log(msg: str):
        msg = msg.strip()
        if mm := re.match(r"(\d)/4\s*(.*)", msg):
            prog["stage"] = int(mm.group(1))
            msg = mm.group(2) or msg
        if mm := re.search(r"(?:photo|page) (\d+)/(\d+)", msg):
            prog["page"], prog["total"] = int(mm.group(1)), int(mm.group(2))
        prog["message"] = msg

    def work():
        out = d / "output"
        try:
            (out / ".done").unlink(missing_ok=True)
            if s["processing"] == "server" and s["server_url"]:
                Remote(s["server_url"], s["token"]).digitize(ph, out, m["title"], m.get("lang", "eng"), log=log,
                                                             reader=reader)
            else:
                run(Job(photos_dir=d / "photos", photos=ph, out_dir=out, title=m["title"],
                        languages=m.get("lang", "eng"), reader=reader,
                        api_key=s["anthropic_key"] or None), log=log)
            (out / ".done").write_text("ok")
            prog["state"] = "done"
        except Exception as e:  # shown in the window
            prog["error"] = str(e)
            prog["state"] = "error"

    threading.Thread(target=work, daemon=True).start()
    return jsonify(ok=True)


@app.post("/api/books/<bid>/version")
def new_version(bid):
    """Make another version of a digitized book (no images, other table styles...) without rescanning."""
    d = book_dir(bid)
    digital = d / "output" / "digital"
    if not (digital / "book.md").exists():
        abort(400)
    body = request.get_json(force=True) or {}
    tables = body.get("tables", "both")
    if tables not in ("table", "image", "both"):
        abort(400)
    formats = tuple(f for f in body.get("formats", ["epub", "pdf"]) if f in ("epub", "html", "md", "pdf")) or ("epub",)
    opts = VersionOptions(images=bool(body.get("images", True)), tables=tables, formats=formats)
    m = meta(d)
    out = d / "output" / "versions" / opts.slug()
    try:
        make_version(digital, out, m["title"], m.get("lang", "eng"), opts)
    except Exception as e:
        return jsonify(error=str(e)), 500
    (out / "version.json").write_text(json.dumps({"name": opts.name(), "formats": list(formats)}), encoding="utf-8")
    return jsonify(book_info(d))


@app.put("/api/books/<bid>/proofread")
def proofread(bid):
    """Save corrected words, then rebuild the PDF, HTML and EPUB from the saved book."""
    from . import replica
    from .export import to_epub, to_html
    from .pipeline import LANG_CODES
    from .versions import VersionOptions, transform
    d = book_dir(bid)
    digital = d / "output" / "digital"
    if not (digital / "layout.json").exists():
        abort(400)
    m = meta(d)
    n = replica.apply_corrections(digital, (request.get_json() or {}).get("edits", []))
    name = safe_name(m["title"])
    replica.render_pdf(digital / "layout.json", d / "output" / f"{name}.pdf", m["title"])
    view = digital / "book.view.md"
    view.write_text(transform((digital / "book.md").read_text(encoding="utf-8"), VersionOptions()), encoding="utf-8")
    to_html(view, m["title"]).replace(digital / "book.html")
    to_epub(view, d / "output" / f"{name}.epub", m["title"], LANG_CODES.get(m.get("lang", "eng"), "en"))
    view.unlink()
    return jsonify(changed=n, book=book_info(d))


@app.get("/api/books/<bid>/progress")
def progress(bid):
    return jsonify(PROGRESS.get(bid) or {"state": "idle"})


# ------------------------------------------------------------------ window

LAST_PING = [0.0]


@app.get("/api/alive")
def alive():
    import time
    LAST_PING[0] = time.time()
    return "", 204


def _find_app_browser() -> str | None:
    """A Chromium-based browser can show the app in its own window, without tabs or address bar."""
    if sys.platform == "win32":
        for base in (os.environ.get("ProgramFiles(x86)", ""), os.environ.get("ProgramFiles", ""), os.environ.get("LOCALAPPDATA", "")):
            for rel in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
                p = Path(base) / rel
                if base and p.exists():
                    return str(p)
        return None
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"):
        if p := shutil.which(name):
            return p
    return None


def main() -> None:
    import socket
    import time
    import webbrowser
    BOOKS.mkdir(parents=True, exist_ok=True)
    port = int(os.environ.get("BOOKSCAN_PORT", "0"))
    if not port:
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
    url = f"http://127.0.0.1:{port}/"
    threading.Thread(target=lambda: app.run(host="127.0.0.1", port=port, threaded=True), daemon=True).start()
    time.sleep(0.8)

    browser = None if os.environ.get("BOOKSCAN_NO_WINDOW") else _find_app_browser()
    if browser:
        # Its own profile makes it a separate window process, so we know when it is closed.
        profile = DATA / ".window"
        proc = subprocess.Popen([browser, f"--app={url}", f"--user-data-dir={profile}", "--window-size=1180,840",
                                 "--no-first-run", "--no-default-browser-check", "--disable-features=Translate"])
        proc.wait()
        if not any(p.get("state") == "running" for p in PROGRESS.values()):
            os._exit(0)
    else:
        webbrowser.open(url)
    # Plain browser tab (or a job still running): quit once no page has checked in for a while.
    LAST_PING[0] = time.time() + 60
    while True:
        time.sleep(5)
        busy = any(p.get("state") == "running" for p in PROGRESS.values())
        if not busy and time.time() - LAST_PING[0] > 30:
            os._exit(0)


PAGE = (Path(__file__).with_name("desktop.html")).read_text(encoding="utf-8") if (Path(__file__).with_name("desktop.html")).exists() else ""

if __name__ == "__main__":
    main()
