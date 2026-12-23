import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import pgns, server


class Collection(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        top = Path(tmp.name).resolve()
        (top / "secret.pgn").write_text("x")
        self.root = top / "chess"
        for f in ("a.pgn", "Openings/B 2/Éx.PGN", "Openings/notes.txt", "@eaDir/a.pgn", ".hidden/a.pgn", "#recycle/a.pgn"):
            p = self.root / f
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("[White \"x\"]")
        for m in (mock.patch.dict(os.environ, BOOKSCAN_PGN=str(self.root)), mock.patch.object(server, "TOKEN", "t"),
                  mock.patch.dict(pgns._cache, root=None)):
            m.start()
            self.addCleanup(m.stop)
        self.auth = {"Authorization": "Bearer t"}
        self.http = server.app.test_client()

    def get(self, url, **q):
        r = self.http.get(url, query_string=q, headers=self.auth)
        self.addCleanup(r.close)
        return r

    def test_subfolders(self):
        got = self.get("/api/pgns").json
        self.assertTrue(got["folder"])
        self.assertEqual([f["path"] for f in got["files"]], ["a.pgn", "Openings/B 2/Éx.PGN"])
        self.assertEqual(self.get("/api/pgns/file", path="Openings/B 2/Éx.PGN").data, b'[White "x"]')
        (self.root / "new.pgn").write_text("x")
        self.assertEqual(len(self.get("/api/pgns").json["files"]), 2)
        self.assertEqual(len(self.get("/api/pgns", fresh=1).json["files"]), 3)

    def test_only_this_folder(self):
        os.symlink(self.root.parent / "secret.pgn", self.root / "link.pgn")
        self.assertNotIn("link.pgn", [f["path"] for f in self.get("/api/pgns", fresh=1).json["files"]])
        for p in ("../secret.pgn", str(self.root.parent / "secret.pgn"), "link.pgn", "Openings/notes.txt", "", "none.pgn"):
            self.assertEqual(self.get("/api/pgns/file", path=p).status_code, 404, p)
        self.assertEqual(self.http.get("/api/pgns").status_code, 401)

    def test_no_folder(self):
        with mock.patch.dict(os.environ, BOOKSCAN_PGN="/does/not/exist"):
            self.assertEqual(self.get("/api/pgns").json, {"server": True, "folder": False, "files": []})


if __name__ == "__main__":
    unittest.main()
