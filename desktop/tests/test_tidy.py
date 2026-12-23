import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import claude_reader, server


class Tidy(unittest.TestCase):
    def test_each_comment_is_asked_once(self):
        items = claude_reader.clean_comments({"comments": [{"id": 1, "text": "a  b"}, {"id": 2, "text": "c"}]})
        asked = []

        def run(args, cwd, timeout):
            asked.append((Path(cwd) / "comments.json").read_text(encoding="utf-8"))
            return {"structured_output": {"comments": [{"id": 1, "text": "a b"}, {"id": 9, "text": "x"}]}}

        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(claude_reader, "_run_cc", run):
            for _ in range(2):
                self.assertEqual(claude_reader.tidy_comments(items, "claude-code", cache_dir=Path(tmp)), [{"id": 1, "text": "a b"}])
        self.assertIn("a  b", asked[0])
        self.assertNotIn("a  b", asked[1])

    def test_server(self):
        c = server.app.test_client()
        with mock.patch.object(server, "TOKEN", "t"), mock.patch.object(claude_reader, "tidy_comments", lambda i, r, k: [{"id": 1, "text": r}]):
            body = {"comments": [{"id": 1, "text": "x"}]}
            self.assertEqual(c.post("/api/tidy", json=body).status_code, 401)
            auth = {"Authorization": "Bearer t"}
            self.assertEqual(c.post("/api/tidy", json=body, headers=auth).json["comments"][0]["text"], "claude-code")
            self.assertEqual(c.post("/api/tidy", json={"comments": [{"id": "1"}]}, headers=auth).status_code, 400)
            self.assertEqual(c.post("/api/tidy", json={"comments": [{"id": 1, "text": "x" * 50000}]}, headers=auth).status_code, 400)


if __name__ == "__main__":
    unittest.main()
