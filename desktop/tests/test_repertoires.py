import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import repertoires, server


class Repertoires(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for m in (mock.patch.object(repertoires, "FOLDER", Path(tmp.name) / "r"), mock.patch.object(server, "TOKEN", "t")):
            m.start()
            self.addCleanup(m.stop)
        self.http = server.app.test_client()

    def call(self, method, url, json=None, token="t"):
        return self.http.open(url, method=method, json=json, headers={"Authorization": f"Bearer {token}"})

    def put(self, rid="r1", **data):
        return self.call("PUT", f"/api/repertoires/{rid}", data)

    def test_revisions(self):
        rep = {"id": "r1", "pos": {}, "name": "Weiß"}
        first = self.call("GET", "/api/repertoires").json
        self.assertEqual(first["items"], {})
        self.assertEqual(self.put(base=0, rep=rep, training=None).json, {"rev": 1})
        self.assertEqual(self.put(base=0, rep=rep).json, {"conflict": True})
        self.assertEqual(self.put(base=1, rep=rep, training={"cards": {}}).json, {"rev": 2})
        got = self.call("GET", "/api/repertoires/r1").json
        self.assertEqual((got["rev"], got["rep"]["name"], got["training"]), (2, "Weiß", {"cards": {}}))
        self.assertEqual(self.put(base=2, deleted=True).json, {"rev": 3})
        self.assertEqual(self.call("GET", "/api/repertoires/r1").status_code, 404)
        after = self.call("GET", "/api/repertoires").json
        self.assertEqual((after["items"], after["uid"]), ({"r1": {"rev": 3, "deleted": True}}, first["uid"]))
        self.assertEqual(self.put(base=3, rep=rep).json, {"rev": 4})  # brought back

    def test_refuses(self):
        rep = {"id": "r1", "pos": {}}
        for rid, data in (("r1", {"rep": rep}), ("r2", {"base": 0, "rep": rep}), ("..", {"base": 0, "deleted": True}),
                          ("r-1", {"base": 0, "rep": {"id": "r-1", "pos": {}}}), ("index.json", {"base": 0, "rep": rep})):
            self.assertIn(self.put(rid, **data).status_code, (400, 404), rid)
        self.assertEqual(self.call("GET", "/api/repertoires", token="x").status_code, 401)
        self.assertEqual(self.call("PUT", "/api/repertoires/r1", {"base": 0, "rep": rep}, token="x").status_code, 401)


if __name__ == "__main__":
    unittest.main()
