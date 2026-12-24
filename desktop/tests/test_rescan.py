"""Digitizing a book again after some photos changed: only those are read, and the report says what went wrong."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import claude_reader, report, server
from bookscan.pipeline import Job, run
from bookscan.preprocess import PrepOptions

AS_IS = server.AS_IS
PAGE = {"blocks": [{"type": "text", "box": [100, 100, 900, 500], "items": [{"type": "p", "text": "Some words."}]}]}


def photo(path: Path, seed: int, words: str = "word") -> None:
    im = Image.new("RGB", (900, 1200), "white")
    d = ImageDraw.Draw(im)
    rnd = np.random.default_rng(seed)
    for y in range(120, 1000, 34):
        d.text((100, y), " ".join(words + str(n) for n in rnd.integers(0, 9999, 9)), fill="black", font_size=20)
    im.save(path, quality=92)


class Rescan(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        for p in (mock.patch.dict(os.environ, {"HOME": str(self.tmp), "USERPROFILE": str(self.tmp)}),):
            p.start()
            self.addCleanup(p.stop)
        self.photos = self.tmp / "photos"
        self.photos.mkdir()
        for n in range(1, 5):
            photo(self.photos / f"{n:05d}.jpg", n)
        self.asked = []
        self.answers = {}   # page number in this run -> answer or exception
        patch = mock.patch.object(claude_reader, "read_page_cc", self.claude)
        patch.start()
        self.addCleanup(patch.stop)

    def claude(self, image, model=None, timeout=0, kind="general", text=""):
        n = int(image.stem.split("_")[1])
        self.asked.append(n)
        answer = self.answers.get(n, PAGE)
        if isinstance(answer, Exception):
            raise answer
        return json.loads(json.dumps(answer))

    def digitize(self, **kw):
        self.asked.clear()
        res = run(Job(self.photos, self.tmp / "out", title="Book", reader="claude-code", prep=kw.pop("prep", AS_IS), **kw),
                  log=lambda *_: None)
        self.assertTrue(res["pdf"].exists())
        return json.loads(res["report"].read_text(encoding="utf-8"))

    def test_only_the_changed_page_is_read(self):
        first = self.digitize()
        self.assertEqual(sorted(self.asked), [1, 2, 3, 4])
        self.assertEqual((first["groups"], first["kept"]), ([], []))
        photo(self.photos / "00003.jpg", 99)
        again = self.digitize()
        self.assertEqual(self.asked, [3])
        self.assertEqual((again["read"], again["kept"]), ([3], [1, 2, 4]))
        self.digitize()
        self.assertEqual(self.asked, [])

    def test_moved_pages_are_not_read_again(self):
        self.digitize()
        (self.photos / "00001.jpg").rename(self.photos / "00009.jpg")
        self.digitize()
        self.assertEqual(self.asked, [])

    def test_newer_image_libraries_change_nothing(self):
        self.digitize()
        with mock.patch("bookscan.preprocess.enhance", lambda img, mode: 255 - img):
            self.digitize()
        self.assertEqual(self.asked, [])

    def test_camera_photos_added_to_a_scanned_book(self):
        self.digitize()
        photo(self.photos / "00005.jpg", 5)
        # an older phone app only says that some page is a camera photo
        self.digitize(prep=PrepOptions(), photo_prep=server.photo_prep({"crop": True}))
        self.assertEqual(self.asked, [5])
        # newer ones say which
        photo(self.photos / "00006.jpg", 6)
        self.digitize(prep=PrepOptions(), photo_prep=server.photo_prep({"crop": True, "raw_pages": [5, 6]}))
        self.assertEqual(self.asked, [6])

    def test_report_and_retry(self):
        (self.photos / "00002.jpg").write_bytes((self.photos / "00002.jpg").read_bytes()[:9000])
        self.answers = {1: RuntimeError("usage limit reached"), 3: {"blocks": []},
                        4: {"blocks": [{"type": "text", "box": [0, 0, 900, 900], "items": [{"type": "p", "text": "a [?] b [?]"}]}]}}
        r = self.digitize()
        self.assertNotIn(2, self.asked)  # nothing to read there
        self.assertEqual({g["kind"]: g["pages"] for g in r["groups"]}, {"photo": "2", "reading": "1", "empty": "3", "words": "4"})
        self.assertEqual(r["pages"], 4)
        text = (self.tmp / "out" / "digital" / "report.txt").read_text(encoding="utf-8")
        self.assertIn("usage limit reached", text)
        self.assertIn("2 places", text)
        self.answers = {}
        r = self.digitize()
        self.assertEqual(self.asked, [1])  # only the failed page is tried again
        self.assertNotIn("reading", [g["kind"] for g in r["groups"]])

    def test_corrected_pages_leave_the_report(self):
        self.answers = {1: RuntimeError("no"), 3: {"blocks": []}}
        self.digitize()
        digital = self.tmp / "out" / "digital"
        spec = json.loads((digital / "pages.json").read_text(encoding="utf-8"))
        spec["pages"][0] = dict(PAGE, page=1)
        report.corrected(digital, spec, ["1"])
        r = json.loads((digital / "report.json").read_text(encoding="utf-8"))
        self.assertEqual([g["pages"] for g in r["groups"]], ["3"])

    def test_no_photo_opens(self):
        for f in self.photos.iterdir():
            f.write_bytes(b"\xff\xd8\xffnope")
        with self.assertRaisesRegex(RuntimeError, "None of the photos"):
            self.digitize()

    def test_page_ranges(self):
        self.assertEqual(report.page_ranges([7, 1, 2, 3, 9, 10]), "1–3, 7, 9–10")


class SamePicture(unittest.TestCase):
    """An interrupted run is picked up from Claude Code's transcripts by picture: never for a photo taken again."""

    def test_same_photo_or_taken_again(self):
        img = cv2.imread(str(Path(__file__).resolve().parent.parent / "examples" / "IMG_101.jpg"))
        img = cv2.resize(img, None, fx=0.6, fy=0.6, interpolation=cv2.INTER_AREA)
        h, w = img.shape[:2]
        sent = cv2.imdecode(cv2.imencode(".jpg", cv2.resize(img, None, fx=0.7, fy=0.7, interpolation=cv2.INTER_AREA),
                                         [cv2.IMWRITE_JPEG_QUALITY, 75])[1], cv2.IMREAD_COLOR)
        self.assertTrue(claude_reader.same_picture(sent, img))
        for angle, dx, scale in ((0.4, 0, 1), (0, 0.006 * w, 1), (0, 0, 1.01)):
            m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, scale)
            m[0, 2] += dx
            again = cv2.warpAffine(img, m, (w, h), borderMode=cv2.BORDER_REPLICATE)
            self.assertFalse(claude_reader.same_picture(sent, again), (angle, dx, scale))


if __name__ == "__main__":
    unittest.main()
