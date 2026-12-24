"""Client for bookscan-server (e.g. on a NAS): upload pages, wait, download results."""
from __future__ import annotations

import hashlib
import io
import json
import re
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from .pipeline import safe_name


class RemoteError(RuntimeError):
    pass


class Remote:
    def __init__(self, url: str, token: str):
        self.url = url.rstrip("/")
        self.token = token

    def _req(self, method: str, path: str, body: bytes | None = None, ctype: str | None = None, timeout=120) -> bytes:
        req = urllib.request.Request(self.url + path, data=body, method=method)
        req.add_header("Authorization", f"Bearer {self.token}")
        if ctype:
            req.add_header("Content-Type", ctype)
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

    def pgns(self, query: str = "") -> bytes:
        """/api/pgns, or one of its files with query = "/file?path=..."."""
        try:
            return self._req("GET", "/api/pgns" + query, timeout=60)
        except RemoteError as e:
            if "answered 404" in str(e):
                raise RemoteError("This file is no longer in the PGN folder." if query.startswith("/file") else
                                  "Your server is too old for PGN folders. Update it (recreate the container), then try again.") from e
            raise

    def repertoires(self, method: str, rid: str = "", body: bytes | None = None) -> bytes:
        """/api/repertoires of the server, passed on as it is."""
        try:
            return self._req(method, "/api/repertoires" + (f"/{rid}" if rid else ""), body, "application/json" if body else None, timeout=60)
        except RemoteError as e:
            if "answered 404" in str(e) and not rid:
                raise RemoteError("Your server is too old to keep repertoires. Update it (recreate the container).") from e
            raise

    def tidy(self, items: list[dict], reader: str) -> list[dict]:
        if not self.ping().get("tidy"):
            raise RemoteError("Your server is too old to tidy PGN files. Update it (recreate the container), then try again.")
        body = json.dumps({"comments": items, "reader": reader}).encode()
        return json.loads(self._req("POST", "/api/tidy", body, "application/json", timeout=660))["comments"]

    def digitize(self, photos: list[Path], out_dir: Path, title: str, lang: str, log=print,
                 reader: str = "ocr", kind: str = "general") -> dict[str, Path]:
        if kind != "general" and kind not in self.ping().get("kinds", []):
            raise RemoteError("Your server is too old for chess books. Update it (recreate the container), then try again.")
        job = json.loads(self._req("POST", "/api/jobs",
                                   json.dumps({"title": title, "lang": lang, "reader": reader, "kind": kind}).encode(),
                                   "application/json"))["id"]
        for i, p in enumerate(photos, 1):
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
        name = safe_name(title)
        res: dict[str, Path] = {}
        for kind, fname in (("pdf", f"{name}.pdf"), ("epub", f"{name}.epub")):
            (out_dir / fname).write_bytes(self._req("GET", f"/api/jobs/{job}/files/{kind}", timeout=600))
            res[kind] = out_dir / fname
        try:  # older servers don't have it
            scan = out_dir / f"{name} (scanned pages).pdf"
            scan.write_bytes(self._req("GET", f"/api/jobs/{job}/files/scan", timeout=600))
            res["scan"] = scan
        except RemoteError:
            pass
        z = zipfile.ZipFile(io.BytesIO(self._req("GET", f"/api/jobs/{job}/files/zip", timeout=600)))
        digital = out_dir / "digital"
        for old in ("lesson.json", "report.json", "report.txt"):  # an old one must not pass for this run's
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
