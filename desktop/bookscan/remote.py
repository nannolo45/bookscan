"""Client for bookscan-server (e.g. on a NAS): upload pages, wait, download results."""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from .pdfpages import PdfPage, sha256
from .pipeline import safe_name


class RemoteError(RuntimeError):
    pass


class Remote:
    def __init__(self, url: str, token: str):
        self.url = url.rstrip("/")
        self.token = token

    def _req(self, method: str, path: str, body=None, ctype: str | None = None, timeout=120) -> bytes:
        req = urllib.request.Request(self.url + path, data=body, method=method)
        req.add_header("Authorization", f"Bearer {self.token}")
        if ctype:
            req.add_header("Content-Type", ctype)
        if hasattr(body, "read"):  # a file, sent as it is read
            req.add_header("Content-Length", str(os.fstat(body.fileno()).st_size))
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 401:
                raise RemoteError("The server refused the token. Check it in Settings.") from e
            raise RemoteError(f"Server answered {e.code} for {path}") from e
        except urllib.error.URLError as e:
            raise RemoteError(f"Could not reach the server at {self.url}: {e.reason}") from e

    def _retry(self, fn, tries=4):
        for i in range(tries):
            try:
                return fn()
            except RemoteError as e:
                if "token" in str(e) or i == tries - 1:
                    raise
                time.sleep(2 * (i + 1))

    def ping(self) -> dict:
        return json.loads(self._req("GET", "/api/ping", timeout=10))

    def _send_pdf(self, pdf: Path, sha: str, log) -> None:
        try:
            self._req("GET", f"/api/pdfs/{sha}")
            return  # sent before
        except RemoteError:
            pass

        def send():
            with open(pdf, "rb") as f:
                self._req("PUT", f"/api/pdfs/{sha}", f, "application/pdf", timeout=1800)
        log("0/4 Uploading the PDF")
        self._retry(send)

    def digitize(self, photos: list[Path], out_dir: Path, title: str, lang: str, log=print,
                 reader: str = "ocr", kind: str = "general",
                 pdf_pages: dict[str, PdfPage] | None = None) -> dict[str, Path]:
        if kind != "general" and kind not in self.ping().get("kinds", []):
            raise RemoteError("Your server is too old for chess books. Update it (recreate the container), then try again.")
        from_pdf = {}  # page number -> [PDF, its page]: the server opens the PDF itself, for the text in it
        if pdf_pages and self.ping().get("pdf"):  # an older server gets pictures of the pages
            shas = {f: sha256(f) for f in {p.pdf for p in pdf_pages.values()}}
            for f, sha in shas.items():
                self._send_pdf(f, sha, log)
            from_pdf = {str(i): [shas[src.pdf], src.number] for i, p in enumerate(photos, 1) if (src := pdf_pages.get(p.name))}
        job = json.loads(self._req("POST", "/api/jobs",
                                   json.dumps({"title": title, "lang": lang, "reader": reader, "kind": kind,
                                               "pdf_pages": from_pdf}).encode(),
                                   "application/json"))["id"]
        for i, p in enumerate(photos, 1):
            if str(i) in from_pdf:
                continue
            log(f"0/4 Uploading page {i}/{len(photos)}")
            data = _as_jpeg(p)
            page = f"/api/jobs/{job}/pages/{i}"
            try:  # the server keeps pages from earlier jobs: only send the ones it doesn't have
                self._req("PUT", f"{page}/known/{hashlib.sha256(data).hexdigest()}")
            except RemoteError:
                self._retry(lambda: self._req("PUT", page, data, "image/jpeg"))
        self._req("POST", f"/api/jobs/{job}/start")
        last = ""
        while True:
            s = json.loads(self._retry(lambda: self._req("GET", f"/api/jobs/{job}")))
            if s["state"] == "done":
                break
            if s["state"] == "error":
                raise RemoteError(s.get("error") or "The server could not process the book")
            msg = s.get("message", "").strip()
            if msg and msg != last:
                msg = re.sub(r"^\d/4\s*", "", msg)
                log(f"{max(1, s.get('stage', 1))}/4 Server: {msg}")
                last = msg
            time.sleep(3)
        log("4/4 Downloading your book")
        out_dir.mkdir(parents=True, exist_ok=True)
        name, book_kind = safe_name(title), kind
        res: dict[str, Path] = {}
        for kind, fname in (("pdf", f"{name}.pdf"), ("epub", f"{name}.epub")):
            (out_dir / fname).write_bytes(self._req("GET", f"/api/jobs/{job}/files/{kind}", timeout=600))
            res[kind] = out_dir / fname
        chess = out_dir / f"{name} (Chess Books).zip"
        chess.unlink(missing_ok=True)  # an old one must not pass for this run's
        if book_kind == "chess":
            try:  # older servers don't make it
                chess.write_bytes(self._req("GET", f"/api/jobs/{job}/files/chess", timeout=600))
                res["chess"] = chess
            except RemoteError:
                log("  The file for Chess Books is missing: update your server (recreate the container), then digitize again")
        try:  # older servers don't have it
            scan = out_dir / f"{name} (scanned pages).pdf"
            scan.write_bytes(self._req("GET", f"/api/jobs/{job}/files/scan", timeout=600))
            res["scan"] = scan
        except RemoteError:
            pass
        z = zipfile.ZipFile(io.BytesIO(self._req("GET", f"/api/jobs/{job}/files/zip", timeout=600)))
        digital = out_dir / "digital"
        for old in ("report.json", "report.txt"):  # an old one must not pass for this run's
            (digital / old).unlink(missing_ok=True)
        root = digital.resolve()
        for member in z.namelist():
            target = (digital / member).resolve()
            if root in target.parents:  # ignore unsafe paths
                target.parent.mkdir(parents=True, exist_ok=True)
                if not member.endswith("/"):
                    target.write_bytes(z.read(member))
        res["md"] = digital / "book.md"
        res["html"] = digital / "book.html"
        try:
            self._req("DELETE", f"/api/jobs/{job}")
        except RemoteError:
            pass
        return res


def _as_jpeg(p: Path) -> bytes:
    if p.suffix.lower() in (".jpg", ".jpeg"):
        return p.read_bytes()
    from PIL import Image, ImageOps
    buf = io.BytesIO()
    with Image.open(p) as im:
        ImageOps.exif_transpose(im).convert("RGB").save(buf, "JPEG", quality=92)
    return buf.getvalue()
