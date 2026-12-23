import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from bookscan import chess, pagespec
from bookscan.claude_reader import clean_page, page_prompt

START = ["rnbqkbnr", "pppppppp", "........", "........", "........", "........", "PPPPPPPP", "RNBQKBNR"]


def fig(**kw):
    return {"type": "figure", "box": [100, 100, 400, 400], **kw}


class Positions(unittest.TestCase):
    def test_rows_to_fen(self):
        p = chess.rows_to_placement(START)
        self.assertEqual(chess.full_fen(p, "b"), "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1")
        self.assertEqual("".join(chess.placement_to_rows(p)), "".join(START))
        self.assertEqual(chess.rows_to_placement([r[::-1] for r in reversed(START)], flipped=True), p)

    def test_bad_boards(self):
        self.assertIsNone(chess.rows_to_placement(START[:7]))
        self.assertIsNone(chess.rows_to_placement(["rnbqkbn"] + START[1:]))
        self.assertTrue(chess.problem("8/8/8/8/8/8/8/K7"))
        self.assertTrue(chess.problem("k6P/8/8/8/8/8/8/K7"))
        self.assertIsNone(chess.problem("k7/8/8/8/8/8/8/K7"))

    def test_clean_page_makes_the_fen(self):
        b = clean_page({"blocks": [fig(board=START, side="White")]})["blocks"][0]
        self.assertTrue(b["fen"].startswith("rnbqkbnr/"))
        self.assertEqual(b["side"], "w")
        self.assertNotIn("board", b)

    def test_two_readings(self):
        b = clean_page({"blocks": [fig(board=START)]})["blocks"][0]
        chess.settle(b, {"board": True, "rows": START})
        self.assertNotIn("check", b)
        other = START[:4] + ["....P..."] + START[5:6] + ["PPPP.PPP"] + START[7:]
        chess.settle(b, {"board": True, "rows": other})
        self.assertEqual(b["check"], "two readings differ on e4, e2")
        self.assertIn("4P3", b["fen"])  # the enlarged picture wins
        chess.settle(b, {"board": True, "rows": START[:3]})
        self.assertIn("4P3", b["fen"])
        self.assertEqual(b["check"], "read only once")

    def test_ordinary_picture_stays_one(self):
        b = fig()
        chess.settle(b, {"board": False})
        self.assertEqual(b, fig())


class Lesson(unittest.TestCase):
    def test_bold_and_cut_paragraphs(self):
        text = lambda *items: {"type": "text", "box": [0, 0, 9, 9], "items": [{"type": t, "text": x} for t, x in items]}
        spec = {"pages": [
            {"page": 1, "blocks": [text(("heading", "Game 1"), ("p", "**14.Nf3** a *quiet* move, and"))]},
            {"page": 2, "blocks": [{"type": "header", "box": [0, 0, 9, 9], "text": "Chess"},
                                   fig(src="images/a.jpg", fen="k7/8/8/8/8/8/8/K7 w - - 0 1"),
                                   text(("p", "strong too. 15.Bb5"))]},
            {"page": 3, "blocks": [text(("p", "Nc6 16.O-O"), ("p", "Rd1 was better."))]}]}
        blocks = chess.lesson(spec, "T")["blocks"]
        self.assertEqual([b["t"] for b in blocks], ["h2", "p", "diagram", "p"])
        self.assertEqual("".join(s["text"] for s in blocks[1]["segs"]),
                         "14.Nf3 a quiet move, and strong too. 15.Bb5 Nc6 16.O-O")
        self.assertEqual(blocks[1]["segs"][0], {"text": "14.Nf3", "bold": True})

    def test_continues(self):
        self.assertTrue(chess.continues("so 14.Nf3", "Nc6 15.Bb5"))
        self.assertTrue(chess.continues("so **14.**", "**e4** e5"))
        self.assertFalse(chess.continues("14.Nf3 Nc6", "Rd1 was better"))
        self.assertFalse(chess.continues("It ends here.", "Nf3 comes next"))

    def test_epub_keeps_move_numbers_and_fen(self):
        from bookscan.export import _body
        spec = {"kind": "chess", "pages": [{"page": 1, "blocks": [
            {"type": "text", "box": [0, 0, 9, 9], "items": [{"type": "p", "text": "12. Nf3 Nc6"}, {"type": "p", "text": "**13. Bb5**"}]},
            fig(src="images/a.jpg", svg="images/a.svg", side="b", fen="k7/8/8/8/8/8/8/K7 b - - 0 1")]}]}
        out = _body(pagespec.to_markdown(spec))
        self.assertNotIn("<ol>", out)
        self.assertIn("12.", out)
        self.assertIn('alt="Chess diagram, Black to move. FEN: k7/8/8/8/8/8/8/K7 b - - 0 1"', out)

    def test_prompts(self):
        self.assertNotIn("CHESS", page_prompt())
        self.assertIn("CHESS", page_prompt("chess"))
        json.dumps(chess.lesson({"pages": []}, "x"))


if __name__ == "__main__":
    unittest.main()
