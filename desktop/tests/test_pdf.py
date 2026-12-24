"""A chess book that is a PDF: its pages become pictures, and its own characters help to read the moves."""
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import pymupdf
from werkzeug.serving import make_server

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import chess, claude_reader, desktop, pdfpages, server
from bookscan.remote import Remote

LINES = [("White keeps the centre closed and waits for a better moment.", False), ("1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3", True),
         ("The plan is 5...d6 6.O-O O-O 7.Re1 a6 8.Bb3 Ba7 9.h3 h6", False)]


def write(page, lines=LINES, x=40, hidden=False):
    for i, (text, bold) in enumerate(lines):
        page.insert_text((x, 80 + 24 * i), text, fontname="hebo" if bold else "helv", fontsize=10, render_mode=3 if hidden else 0)


def picture(page, rect=None):
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 200, 280))
    pix.clear_with(225)
    page.insert_image(rect or page.rect, pixmap=pix, keep_proportion=False)


def make_pdf(path: Path) -> Path:
    """1: typeset. 2: a scan with invisible OCR text. 3: typeset, two book pages side by side. 4: typeset, turned."""
    doc = pymupdf.open()
    write(doc.new_page(width=400, height=560))
    p = doc.new_page(width=400, height=560)
    picture(p)
    write(p, hidden=True)
    p = doc.new_page(width=800, height=560)
    write(p, [("LEFT " + t, b) for t, b in LINES])
    write(p, [("RIGHT " + t, b) for t, b in LINES], x=440)
    p = doc.new_page(width=560, height=400)
    write(p)
    p.set_rotation(90)
    doc.save(path)
    doc.close()
    return path


class Pages(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.pdf = make_pdf(self.tmp / "book.pdf")

    def test_page_numbers(self):
        self.assertEqual(pdfpages.parse_pages("", 3), [1, 2, 3])
        self.assertEqual(pdfpages.parse_pages("2-4, 9; 3", 10), [2, 3, 4, 9])
        self.assertEqual(pdfpages.parse_pages("8-", 10), [8, 9, 10])
        for bad in ("x", "4-2", "11"):
            with self.assertRaises(ValueError):
                pdfpages.parse_pages(bad, 10)

    def test_not_a_pdf_or_locked(self):
        bad = self.tmp / "bad.pdf"
        bad.write_bytes(b"hello")
        with self.assertRaisesRegex(ValueError, "could not be opened"):
            pdfpages.page_count(bad)
        with pymupdf.open(self.pdf) as doc:
            doc.save(self.tmp / "locked.pdf", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="a", owner_pw="b")
        with self.assertRaisesRegex(ValueError, "password"):
            pdfpages.page_count(self.tmp / "locked.pdf")

    def test_text(self):
        info = pdfpages.inspect(self.pdf, [1, 2, 3, 4])
        self.assertIn("**1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5 4.c3 Nf6 5.d3**", info[1].text())
        self.assertEqual((info[1].prep.enhance, info[1].prep.split, info[1].prep.crop), ("none", "no", False))
        self.assertEqual((info[2].text(), info[2].prep.enhance), ("", "color"))  # someone else's OCR is not used
        self.assertEqual(info[3].prep.split, "auto")
        self.assertNotIn("RIGHT", info[3].text(0, 0.5))
        self.assertNotIn("LEFT", info[3].text(0.5, 1))
        self.assertIn("RIGHT", info[3].text(0.5, 1))
        self.assertEqual(info[4].prep.split, "no")
        self.assertIn("2.Nf3", info[4].text())

    def test_a_font_without_characters_is_not_used(self):
        self.assertFalse(pdfpages.usable("\ufffd" * 300 + " 12"))
        self.assertTrue(pdfpages.usable("12.¤f3 ¥g4 13.h3 ¥xf3 14.£xf3 with a small plus for White."))


class Compare(unittest.TestCase):
    PAGE = {"blocks": [{"type": "text", "items": [{"type": "p", "text": t} for t, _ in LINES]}]}

    def text(self, a="", b=""):
        return "\n".join(t for t, _ in LINES).replace(a, b) if a else "\n".join(t for t, _ in LINES)

    def test_moves(self):
        self.assertIsNone(chess.compare_moves(self.PAGE, self.text()))
        self.assertIsNone(chess.compare_moves(self.PAGE, self.text("N", "¤")))
        self.assertEqual(chess.compare_moves(self.PAGE, self.text("Ba7", "Bb7")),
                         "read a move to a7, which the PDF's own text does not have; it has b7 instead")
        self.assertIsNone(chess.compare_moves(self.PAGE, "Another text altogether, with Nd7 only"))

    def test_skipped_paragraph(self):
        short = {"blocks": [{"type": "text", "items": [{"type": "p", "text": LINES[1][0]}]}]}
        self.assertIn("were not read", chess.compare_moves(short, self.text()))


class WholeBook(unittest.TestCase):
    """Desktop app -> server -> the file for Chess Books, with Claude's part played by `claude`."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        (self.tmp / "work").mkdir()
        for p in (mock.patch.dict(os.environ, {"HOME": str(self.tmp), "USERPROFILE": str(self.tmp)}),
                  mock.patch.object(server, "WORK", self.tmp / "work"), mock.patch.object(server, "TOKEN", "t"),
                  mock.patch.object(desktop, "BOOKS", self.tmp / "books"), mock.patch.object(desktop, "SETTINGS", self.tmp / "s.json"),
                  mock.patch.object(claude_reader, "read_page_cc", self.claude)):
            p.start()
            self.addCleanup(p.stop)
        self.asked = []
        http = make_server("127.0.0.1", 0, server.app, threaded=True)
        threading.Thread(target=http.serve_forever, daemon=True).start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        threading.Thread(target=server.worker, daemon=True).start()
        self.remote = Remote(f"http://127.0.0.1:{http.port}", "t")
        self.client = desktop.app.test_client()

    def claude(self, image, model=None, timeout=0, kind="general", text=""):
        self.asked.append(text)
        items = [{"type": "p", "text": (f"**{t}**" if b else t).replace("Ba7", "Bb7")} for t, b in LINES]
        return {"blocks": [{"type": "text", "box": [80, 100, 900, 300], "items": items}]}

    def book(self, pages):
        d = self.client.post("/api/books", json={"title": "Italian"}).json
        self.client.patch(f"/api/books/{d['id']}", json={"kind": "chess"})
        pdf = make_pdf(self.tmp / "in.pdf")
        r = self.client.post(f"/api/books/{d['id']}/photos", data={"pages": pages, "photo": (pdf.open("rb"), "in.pdf")})
        self.assertEqual(r.status_code, 200, r.text)
        return desktop.BOOKS / d["id"], r.json

    def check(self, res):
        report = json.loads((Path(res["md"]).parent / "report.json").read_text(encoding="utf-8"))
        self.assertEqual({g["kind"]: g["pages"] for g in report["groups"]}, {"moves": "1, 3–4"})  # the scan can't be compared
        with zipfile.ZipFile(res["chess"]) as z:
            book = json.loads(z.read("manifest.json"))["books"][0]
            text = " ".join(b["text"] for b in json.loads(z.read(book["files"]["blocks"])))
        self.assertIn("2.Nf3 Nc6", text)

    def test_through_the_server(self):
        d, info = self.book("1-3")
        self.assertEqual(len(info["pages"]), 3)
        photos = desktop.photos(d)
        src = pdfpages.source_pages(d, photos)
        self.assertEqual([src[p.name].number for p in photos], [1, 2, 3])
        res = self.remote.digitize(photos, d / "output", "Italian", "eng", log=lambda *_: None, reader="claude-code",
                                   kind="chess", pdf_pages=src)
        self.assertEqual(len(self.asked), 4)  # the spread is two pages
        self.assertEqual(sum(not t for t in self.asked), 1)
        self.check(res)
        # again, with the pages in another order: nothing is sent or read a second time
        self.asked.clear()
        desktop.renumber(d, [photos[2].name, photos[0].name])
        photos = desktop.photos(d)
        with mock.patch.object(Remote, "_send_pdf", wraps=self.remote._send_pdf) as send:
            self.remote.digitize(photos, d / "output", "Italian", "eng", log=lambda *_: None, reader="claude-code",
                                 kind="chess", pdf_pages=pdfpages.source_pages(d, photos))
        self.assertEqual(send.call_count, 1)
        self.assertEqual(self.asked, [])

    def test_on_this_computer(self):
        d, _ = self.book("")
        photos = desktop.photos(d)
        self.assertEqual(len(photos), 4)
        self.client.patch(f"/api/books/{d.name}", json={"reader": "claude-code"})
        self.client.post(f"/api/books/{d.name}/digitize")
        for _ in range(600):
            p = self.client.get(f"/api/books/{d.name}/progress").json
            if p["state"] != "running":
                break
            time.sleep(0.1)
        self.assertEqual((p["state"], p["error"]), ("done", None))
        self.assertEqual(len(self.asked), 5)
        self.assertTrue((d / "output" / "Italian (Chess Books).zip").exists())

    def test_bad_uploads(self):
        d = self.client.post("/api/books", json={"title": "x"}).json
        r = self.client.post(f"/api/books/{d['id']}/photos", data={"photo": (io.BytesIO(b"nope"), "x.pdf")})
        self.assertEqual(r.status_code, 400)
        self.assertIn("could not be opened", r.json["error"])
        self.assertEqual(list((desktop.BOOKS / d["id"]).glob("*.pdf")), [])
        c, auth = server.app.test_client(), {"Authorization": "Bearer t"}
        self.assertEqual(c.put(f"/api/pdfs/{'0' * 64}", data=b"cut off", headers=auth).status_code, 400)
        self.assertEqual(c.get(f"/api/pdfs/{'0' * 64}", headers=auth).status_code, 404)
        job = c.post("/api/jobs", json={"pdf_pages": {"1": ["0" * 64, 1]}}, headers=auth).json["id"]
        self.assertEqual(c.post(f"/api/jobs/{job}/start", headers=auth).status_code, 409)
        self.assertEqual(c.post("/api/jobs", json={"pdf_pages": {"1": ["../x", 1]}}, headers=auth).status_code, 400)


if __name__ == "__main__":
    unittest.main()
