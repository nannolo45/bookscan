"""Processing server for the Bookscan phone app.

Run it on a computer at home (or any server):   bookscan-server
then pair the phone by scanning the QR code shown at http://127.0.0.1:8765/pair

The phone uploads the page images one by one, the server runs the full desktop
pipeline (with Docling if installed, which is better for tables), and the phone
downloads the PDF, EPUB and text+images zip when it is done.

Every request needs the server's secret token, which the QR code carries.
"""
from __future__ import annotations

import argparse
import hashlib
import faulthandler
import os
import io
import json
import queue
import re
import secrets
import shutil
import socket
import sys
import threading
import uuid
import webbrowser
import zipfile
from pathlib import Path
from urllib.parse import quote

from flask import Response, Flask, abort, jsonify, request, send_file

from . import __version__, pdfpages, pgns, repertoires
from .pipeline import choose_engine
from .pipeline import Job, run
from .preprocess import PrepOptions, link_or_copy

CONFIG = Path.home() / ".bookscan" / "server.json"
WORK = Path.home() / "bookscan_projects" / "server"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 ** 3  # per request (one page, or a whole PDF)
JOBS: dict[str, dict] = {}
QUEUE: "queue.Queue[str]" = queue.Queue()
TOKEN = ""
PUBLIC_URL = ""


def load_token() -> str:
    env = "".join(os.environ.get("BOOKSCAN_TOKEN", "").split())  # no spaces or line breaks
    if env:
        if not re.fullmatch(r"[A-Za-z0-9_\-.~]+", env):
            print("Note: BOOKSCAN_TOKEN has symbols that are awkward to type and break some links. "
                  "Use only letters and numbers, or leave it empty and the server makes one.")
        return env
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    if CONFIG.exists():
        data = json.loads(CONFIG.read_text())
        if data.get("token"):
            return data["token"]
    token = secrets.token_urlsafe(24)
    CONFIG.write_text(json.dumps({"token": token}))
    return token


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packet is sent; picks the LAN interface
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def token_ok(given: str) -> bool:
    return bool(given) and secrets.compare_digest(given, TOKEN)


@app.before_request
def check_token():
    if request.path in ("/", "/api/ping", "/favicon.ico"):
        return  # status only, no secrets
    if request.path == "/pair":
        # The pairing page shows the token: only on this computer, or with the token in the address.
        if request.remote_addr not in ("127.0.0.1", "::1") and not token_ok(request.args.get("token", "")):
            return Response(PAGE.format(body="<h1>Pair your phone</h1><p>Add your token to the address, like "
                                        "<code>/pair?token=YOUR-TOKEN</code>. It is the <code>BOOKSCAN_TOKEN</code> in "
                                        "docker-compose.yml, and it is also printed in the server's log.</p>"),
                            status=403, mimetype="text/html")
        return
    if not request.path.startswith("/api/"):
        abort(404)
    auth = request.headers.get("Authorization", "")
    if not secrets.compare_digest(auth, f"Bearer {TOKEN}"):
        abort(401)


def memory_note() -> str:
    """This process's memory and what the machine has left, from /proc (Linux only)."""
    try:
        rss = next(int(l.split()[1]) for l in open("/proc/self/status") if l.startswith("VmRSS")) // 1024
        avail = next(int(l.split()[1]) for l in open("/proc/meminfo") if l.startswith("MemAvailable")) // 1024
        note = f"server {rss} MB, free {avail} MB"
        # The container's own cap (cgroup v2, then v1), which can be far below the machine's memory.
        for cur, cap in (("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory.max"),
                         ("/sys/fs/cgroup/memory/memory.usage_in_bytes", "/sys/fs/cgroup/memory/memory.limit_in_bytes")):
            if os.path.exists(cur):
                used = int(open(cur).read()) // 2**20
                limit = open(cap).read().strip()
                limit = "no limit" if limit == "max" or int(limit) > 2**50 else f"limit {int(limit) // 2**20} MB"
                note += f", container {used} MB ({limit})"
                break
        return note
    except Exception:
        return "memory unknown"


def save_job(job: dict) -> None:
    """Keep a job on disk so a restarted server (container update, NAS reboot) carries on with it."""
    data = {k: v for k, v in job.items() if k not in ("base", "log")}
    data["results"] = {k: str(v) for k, v in job.get("results", {}).items()}
    tmp = job["base"] / "job.json.part"
    tmp.write_text(json.dumps(data))
    tmp.replace(job["base"] / "job.json")


def load_jobs() -> None:
    for f in sorted(WORK.glob("*/job.json")):
        try:
            job = json.loads(f.read_text())
        except ValueError:
            continue
        job.update(base=f.parent, log=[], results={k: Path(v) for k, v in job.get("results", {}).items()})
        JOBS[job["id"]] = job
        if job["state"] == "processing" and job.get("attempts", 0) >= 3:
            job.update(state="error", error="The server stopped 3 times while working on this book, most likely "
                       "out of memory. Pages Claude already read are kept; give the container more memory and digitize again.")
            save_job(job)
        elif job["state"] in ("queued", "processing"):
            # Interrupted: run it again. Pages Claude already read come from its cache.
            job.update(state="queued", stage=0, page=0)
            QUEUE.put(job["id"])
    if JOBS:
        print(f"Loaded {len(JOBS)} saved jobs", flush=True)


def get_job(job_id: str) -> dict:
    return JOBS.get(job_id) or abort(404)


PAGE = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>Bookscan server</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#1c1f24}}
code{{background:#f1efe9;padding:.15rem .4rem;border-radius:4px;word-break:break-all}}</style></head><body>
{body}
</body></html>"""


@app.get("/")
def home():
    engine = choose_engine(os.environ.get("BOOKSCAN_ENGINE", "auto"))
    return PAGE.format(body=f"<h1>Bookscan server is running</h1><p>Version {__version__}, engine: {engine}.</p>"
                            "<p>To pair your phone open <code>/pair?token=YOUR-TOKEN</code> on this address "
                            "(the token is <code>BOOKSCAN_TOKEN</code> in docker-compose.yml, also shown in the server's log), "
                            "or type the address and token into the app under <b>Settings → On my server</b>.</p>")


@app.get("/favicon.ico")
def favicon():
    return "", 204


@app.get("/api/ping")
def ping():
    engine = choose_engine(os.environ.get("BOOKSCAN_ENGINE", "auto"))
    from .claude_reader import find_claude_code
    # "claude": this server can let Claude read the words (it has an API key)
    # "claude_code": Claude Code is installed here (reads with the owner's Claude plan once signed in)
    return jsonify(app="bookscan", version=__version__, engine=engine,
                   kinds=["general", "chess"], pdf=True,
                   claude=bool(os.environ.get("ANTHROPIC_API_KEY")), claude_code=bool(find_claude_code()))


@app.get("/api/check-claude")
def check_claude():
    """Tries the chosen Claude reader on this server: {"ok": bool, "message": str}."""
    from .claude_reader import check_claude_code, check_key
    if request.args.get("reader") == "claude-code":
        err = check_claude_code()
        detail = err.split("(Claude Code said:", 1)[1].rstrip(")").strip() if err and "(Claude Code said:" in err else ""
        if err and "not signed in" in err:
            if os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "").strip():
                err = ("The server has a CLAUDE_CODE_OAUTH_TOKEN but Claude rejected it. Run `claude setup-token` "
                       "again and paste the whole token (one line, no spaces), then recreate the container.")
            else:
                err = ("The server has no CLAUDE_CODE_OAUTH_TOKEN. On your computer run `claude setup-token`, put the "
                       "token in docker-compose.yml under environment, then recreate the container (a plain restart "
                       "keeps the old settings).")
            if detail:
                err += f" Claude Code said: {detail}"
        return jsonify(ok=err is None, message=err or "Claude Code on the server is signed in and ready.")
    key = os.environ.get("ANTHROPIC_API_KEY")
    err = check_key(key) if key else "The server has no ANTHROPIC_API_KEY (set it in docker-compose.yml)."
    return jsonify(ok=err is None, message=err or "The server's API key works.")


# For the Chess Books app, an app of its own: the PGN folder and the repertoires on this server.

@app.get("/api/pgns")
def pgn_list():
    """The PGN files of the folder given to the server, subfolders included."""
    return jsonify(server=True, **pgns.collection(fresh=bool(request.args.get("fresh"))))


@app.get("/api/pgns/file")
def pgn_file():
    f = pgns.find(request.args.get("path", ""))
    if not f:
        return jsonify(error="This file is no longer in the PGN folder."), 404
    return send_file(f, mimetype="application/x-chess-pgn")


@app.get("/api/repertoires")
def repertoire_list():
    return jsonify(repertoires.listing())


@app.get("/api/repertoires/<rid>")
def repertoire(rid: str):
    data = repertoires.get(rid)
    return jsonify(data) if data else (jsonify(error="This repertoire is no longer on the server."), 404)


@app.put("/api/repertoires/<rid>")
def save_repertoire(rid: str):
    try:
        return jsonify(repertoires.put(rid, request.get_json(silent=True) or {}))
    except ValueError as e:
        return jsonify(error=str(e)), 400


@app.post("/api/jobs")
def create_job():
    data = request.get_json(silent=True) or {}
    title = re.sub(r"[^\w\- ]", "", str(data.get("title", "Book"))).strip() or "Book"
    lang = str(data.get("lang", "eng"))
    reader = data.get("reader") if data.get("reader") in ("claude", "claude-code") else "ocr"
    kind = "chess" if data.get("kind") == "chess" else "general"
    # false: the pages are already cropped and straightened (the phone's document scanner),
    # so the server uses them as they are instead of cropping them a second time.
    crop = data.get("crop", True) is not False
    # which pages are plain camera photos, when the book mixes them with scanned ones (newer phones say so)
    raw_pages = data.get("raw_pages")
    if not (isinstance(raw_pages, list) and all(isinstance(n, int) for n in raw_pages)):
        raw_pages = None
    # which pages come out of a PDF: {"3": [SHA-256 of the PDF, its page number]}. The server makes their pictures.
    pdf_pages = data.get("pdf_pages") or {}
    if not (isinstance(pdf_pages, dict) and all(
            re.fullmatch(r"[1-9]\d{0,3}", k) and isinstance(v, list) and len(v) == 2
            and re.fullmatch(r"[0-9a-f]{64}", str(v[0])) and isinstance(v[1], int) and v[1] > 0 for k, v in pdf_pages.items())):
        abort(400)
    try:  # the last pages are a separate reference sheet: a PDF of their own
        sheet = max(0, min(8, int(data.get("sheet", 0))))
    except (TypeError, ValueError):
        sheet = 0
    if not re.fullmatch(r"[a-z_]{3,8}(\+[a-z_]{3,8})*", lang):
        abort(400)
    job_id = uuid.uuid4().hex[:12]
    base = WORK / job_id
    (base / "photos").mkdir(parents=True)
    JOBS[job_id] = {"id": job_id, "title": title, "lang": lang, "reader": reader, "kind": kind, "crop": crop, "raw_pages": raw_pages,
                    "pdf_pages": pdf_pages, "sheet": sheet, "base": base, "state": "uploading",
                    "log": [], "page": 0, "total": 0, "stage": 0, "results": {}, "error": None}
    save_job(JOBS[job_id])
    return jsonify(id=job_id), 201


@app.put("/api/jobs/<job_id>/pages/<int:n>")
def upload_page(job_id, n):
    job = get_job(job_id)
    if job["state"] != "uploading" or not (1 <= n <= 5000):
        abort(409)
    body = request.get_data()
    if not body[:3] == b"\xff\xd8\xff":  # JPEG only
        abort(415)
    target = job["base"] / "photos" / f"{n:05d}.jpg"
    target.write_bytes(body)
    keep_page(target, hashlib.sha256(body).hexdigest())
    return "", 204


@app.put("/api/jobs/<job_id>/pages/<int:n>/known/<sha>")
def reuse_page(job_id, n, sha):
    """The phone offers a page by its SHA-256 first: 204 if this server already has that
    picture (from an earlier job), 404 if the phone must upload it."""
    job = get_job(job_id)
    if job["state"] != "uploading" or not (1 <= n <= 5000) or not re.fullmatch(r"[0-9a-f]{64}", sha):
        abort(409)
    stored = pages_dir() / f"{sha}.jpg"
    if not stored.exists():
        abort(404)
    link_or_copy(stored, job["base"] / "photos" / f"{n:05d}.jpg")
    return "", 204


def pdf_file(sha: str) -> Path:
    return WORK / "_pdfs" / f"{sha}.pdf"


@app.get("/api/pdfs/<sha>")
def has_pdf(sha):
    if not re.fullmatch(r"[0-9a-f]{64}", sha) or not pdf_file(sha).exists():
        abort(404)
    return "", 204


@app.put("/api/pdfs/<sha>")
def upload_pdf(sha):
    """A PDF that pages of a book come from, by its SHA-256. Kept, so later jobs needn't upload it again."""
    if not re.fullmatch(r"[0-9a-f]{64}", sha):
        abort(404)
    target = pdf_file(sha)
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_name(f"{sha}.{uuid.uuid4().hex[:8]}.part")
    digest = hashlib.sha256()
    try:
        with open(part, "wb") as f:
            while chunk := request.stream.read(1024 ** 2):
                digest.update(chunk)
                f.write(chunk)
        if digest.hexdigest() != sha:
            abort(400)  # cut off on the way
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    return "", 204


def make_pdf_pages(job: dict, log) -> dict[str, pdfpages.PdfPage]:
    """Pictures of the job's PDF pages, in its photos folder. Each is made once and kept: the same picture
    again means that Claude needn't read the page again. Returns photo name -> PDF page."""
    from .isolate import Isolated
    out, helper = {}, Isolated(120)
    wanted = sorted((int(k), v) for k, v in (job.get("pdf_pages") or {}).items())
    for i, (n, (sha, number)) in enumerate(wanted, 1):
        photo = job["base"] / "photos" / f"{n:05d}.jpg"
        out[photo.name] = pdfpages.PdfPage(pdf_file(sha), number)
        kept = pdf_file(sha).with_suffix("") / f"{number:05d}.jpg"
        if not kept.exists():
            kept.parent.mkdir(exist_ok=True)
            ok, why = helper.run(pdfpages.render_page, pdf_file(sha), number, kept)
            if not ok:
                log(f"  PDF page {number} failed: {why}")
                photo.write_bytes(b"")  # reported as a photo that can't be opened
                out.pop(photo.name)
                continue
        link_or_copy(kept, photo)
        log(f"  opening PDF page {i}/{len(wanted)}")
    helper.close()
    return out


def pages_dir() -> Path:
    d = WORK / "_pages"
    d.mkdir(parents=True, exist_ok=True)
    return d


def keep_page(path: Path, sha: str) -> None:
    """Remember an uploaded page by its content, so later jobs needn't upload it again."""
    stored = pages_dir() / f"{sha}.jpg"
    if not stored.exists():
        link_or_copy(path, stored)


def index_old_pages() -> None:
    """Pages uploaded before the page store existed are added to it once."""
    marker = pages_dir() / ".indexed"
    if marker.exists():
        return
    n = 0
    for f in WORK.glob("*/photos/*.jpg"):
        keep_page(f, hashlib.sha256(f.read_bytes()).hexdigest())
        n += 1
    marker.write_text("1")
    if n:
        print(f"Indexed {n} uploaded pages", flush=True)


@app.post("/api/jobs/<job_id>/start")
def start_job(job_id):
    job = get_job(job_id)
    if job["state"] != "uploading":
        abort(409)
    job["total"] = len({int(f.stem) for f in (job["base"] / "photos").glob("*.jpg")} | {int(k) for k in job.get("pdf_pages") or {}})
    if not all(pdf_file(sha).exists() for sha, _ in (job.get("pdf_pages") or {}).values()):
        abort(409)
    if job["total"] == 0:
        abort(400)
    job["state"] = "queued"
    save_job(job)
    QUEUE.put(job_id)
    return jsonify(state="queued"), 202


def status_message(job: dict) -> str:
    """The latest log line, with the step it belongs to: each step counts through all the pages."""
    line = job["log"][-1].strip() if job["log"] else ""
    if job["state"] == "processing" and job.get("stage") and not re.match(r"\d/4", line):
        names = {1: "cleaning up photos", 2: "reading the text", 3: "page layout", 4: "building the book"}
        if job.get("reader") in ("claude", "claude-code"):
            names.update({2: "Claude reading", 3: "text for the scan PDF"})
        return f"Step {job['stage']} of 4 ({names.get(job['stage'], '')}): {line}"
    return re.sub(r"^(\d)/4 ", r"Step \1 of 4: ", line)


@app.get("/api/jobs/<job_id>")
def job_status(job_id):
    job = get_job(job_id)
    return jsonify(state=job["state"], stage=job["stage"], page=job["page"], total=job["total"],
                   message=status_message(job), error=job["error"],
                   files=sorted(job["results"]))


@app.get("/api/jobs/<job_id>/files/<kind>")
def job_file(job_id, kind):
    job = get_job(job_id)
    res = job["results"]
    if kind in ("pdf", "epub", "scan", "sheet", "chess") and kind in res:
        return send_file(res[kind], as_attachment=True)
    if kind == "zip" and "md" in res:
        folder = res["md"].parent
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted(folder.rglob("*")):
                z.write(f, f.relative_to(folder))
        buf.seek(0)
        return send_file(buf, mimetype="application/zip", as_attachment=True,
                         download_name=f"{job['title']} (text and images).zip")
    abort(404)


@app.delete("/api/jobs/<job_id>")
def delete_job(job_id):
    job = JOBS.pop(job_id, None) or abort(404)
    shutil.rmtree(job["base"], ignore_errors=True)
    return "", 204


def pairinglink_or_copy() -> str:
    link = f"bookscan://pair?url={quote(PUBLIC_URL, safe='')}&token={quote(TOKEN, safe='')}"
    away = os.environ.get("BOOKSCAN_URL2", "").strip().rstrip("/")  # e.g. the Tailscale address
    return link + (f"&url2={quote(away, safe='')}" if away else "")


@app.get("/pair")
def pair_page():
    try:
        import qrcode
        import qrcode.image.svg
        img = qrcode.make(pairinglink_or_copy(), image_factory=qrcode.image.svg.SvgPathImage, box_size=12)
        qr = img.to_string(encoding="unicode")
    except ImportError:
        qr = "<p>(Install the qrcode package to show a QR code here: pip install qrcode)</p>"
    return PAGE.format(body=f"""<h1>Pair your phone</h1>
<p>In the Bookscan app open <b>Settings → Process on my server → Scan pairing code</b> and point the phone at this code.</p>
{qr}
<p>Or type it in by hand:<br>Server address: <code>{PUBLIC_URL}</code><br>{"Away address: <code>" + os.environ["BOOKSCAN_URL2"].strip() + "</code><br>" if os.environ.get("BOOKSCAN_URL2", "").strip() else ""}Token: <code>{TOKEN}</code></p>
<p>The phone must reach this computer: same Wi-Fi, or a VPN such as Tailscale when you are away.</p>""")


AS_IS = PrepOptions(crop=False, split="no", dewarp=False)  # for pages the phone's scanner already cropped


def photo_prep(job: dict):
    """How each photo is cleaned: photo -> the PrepOptions to try. Only camera photos are cropped. An older phone
    app can't tell which those are: a page already read as the scanner made it then stays that way."""
    if not job.get("crop", True):
        return None
    raw = job.get("raw_pages")
    if raw is None:
        return lambda photo: [PrepOptions(), AS_IS]
    return lambda photo: [PrepOptions() if int(photo.stem) in raw else AS_IS]


def worker():
    while True:
        job_id = QUEUE.get()
        job = JOBS.get(job_id)
        if not job:
            continue
        job["state"] = "processing"
        job["attempts"] = job.get("attempts", 0) + 1
        save_job(job)

        def log(msg: str):
            job["log"].append(msg)
            # Also in the container's log, with memory use, so a crash shows where it happened.
            if not re.search(r"(?:photo|page) \d+/\d+", msg) or re.search(r" (\d+)/\1\b", msg) \
                    or re.search(r"page (\d*0)/", msg) or "Claude" in msg or "failed" in msg:
                print(f"[{job['id']}] {msg.strip()}  ({memory_note()})", flush=True)
            if m := re.match(r"(\d)/4", msg):
                job["stage"] = int(m.group(1))
            if m := re.search(r"(?:photo|page) (\d+)/(\d+)", msg):
                job["page"], job["total"] = int(m.group(1)), int(m.group(2))

        try:
            if job.get("pdf_pages"):
                log("1/4 Opening the PDF")
            pdf_pages = make_pdf_pages(job, log)
            job["results"] = run(Job(photos_dir=job["base"] / "photos", out_dir=job["base"] / "output",
                                     title=job["title"], languages=job["lang"],
                                     engine=os.environ.get("BOOKSCAN_ENGINE", "auto"),
                                     reader=job.get("reader", "ocr"), sheet_pages=job.get("sheet", 0),
                                     kind=job.get("kind", "general"),
                                     prep=PrepOptions() if job.get("crop", True) else AS_IS,
                                     photo_prep=photo_prep(job), pdf_pages=pdf_pages,
                                     api_key=os.environ.get("ANTHROPIC_API_KEY") or None), log=log)
            job["state"] = "done"
        except Exception as e:  # report to the phone
            job["error"] = str(e)
            job["state"] = "error"
        save_job(job)


def main(argv=None) -> None:
    global TOKEN, PUBLIC_URL, WORK
    ap = argparse.ArgumentParser(prog="bookscan-server", description="Processing server for the Bookscan phone app.")
    ap.add_argument("--port", type=int, default=int(os.environ.get("BOOKSCAN_PORT", "8765")))
    ap.add_argument("--url", default=os.environ.get("BOOKSCAN_URL"), help="address the phone should use, if not this computer's Wi-Fi address "
                                  "(e.g. a Tailscale name like http://my-pc:8765)")
    ap.add_argument("--new-token", action="store_true", help="make a new token (unpairs existing phones)")
    a = ap.parse_args(argv)
    if not os.environ.get("BOOKSCAN_PORT") and "--port" not in (argv or sys.argv):
        # Only an address was given: listen on the port it names.
        from urllib.parse import urlparse
        if a.url and urlparse(a.url).port:
            a.port = urlparse(a.url).port
    if a.new_token and CONFIG.exists():
        CONFIG.unlink()
    TOKEN = load_token()
    PUBLIC_URL = a.url or f"http://{lan_ip()}:{a.port}"
    if os.environ.get("BOOKSCAN_DATA"):
        WORK = Path(os.environ["BOOKSCAN_DATA"]) / "jobs"
    WORK.mkdir(parents=True, exist_ok=True)
    faulthandler.enable()  # a crash inside native code prints where it happened
    index_old_pages()
    load_jobs()
    threading.Thread(target=worker, daemon=True).start()
    engine = choose_engine(os.environ.get("BOOKSCAN_ENGINE", "auto"))
    print(f"Bookscan server {__version__} on {PUBLIC_URL}  · engine: {engine}")
    print(f"Pair your phone: open {PUBLIC_URL}/pair?token={quote(TOKEN, safe='')} in a browser,")
    print("or in the app enter the server address and token, or scan this code:")
    try:
        import qrcode
        q = qrcode.QRCode(border=1)
        q.add_data(pairinglink_or_copy())
        q.print_ascii(invert=True)
    except ImportError:
        pass
    print(f"  address: {PUBLIC_URL}\n  token:   {TOKEN}", flush=True)
    if not os.environ.get("BOOKSCAN_NO_BROWSER"):
        threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{a.port}/pair")).start()
    app.run(host="0.0.0.0", port=a.port, threaded=True)


if __name__ == "__main__":
    main()
