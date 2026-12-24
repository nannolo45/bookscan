"""What happened while a book was digitized: which pages were read now, which were kept from
last time, and everything that did not work out, page by page.

Saved next to the book's text as report.json (the phone and desktop apps show its "groups")
and report.txt (the same, to read anywhere)."""
from __future__ import annotations

import json
import time
from pathlib import Path

# kind: (level, title for the pages it happened on, what to do about it). "problem": something is
# missing or worse than it should be; "check": probably fine, but worth a look.
KINDS = {
    "photo": ("problem", "The photo could not be opened, so the page is empty", "Take this photo again."),
    "reading": ("problem", "Claude could not read the page, so it has the free OCR text",
                "Digitize again to retry only these pages."),
    "layout": ("problem", "The page layout could not be worked out, so it has plain text only", ""),
    "typeset": ("problem", "The page could not be typeset, so the PDF has it in a plain style", ""),
    "picture": ("problem", "A diagram could not be redrawn, so it stays a photo", ""),
    "empty": ("check", "No text or pictures were found", "Fine if the page is blank. Otherwise take the photo again."),
    "words": ("check", "Some words could not be made out (marked [?] in the text)", "A sharper photo usually fixes this."),
    "ocr": ("check", "The free OCR was unsure of most words", "A sharper photo helps, or let Claude read the book."),
    "moves": ("check", "Some moves differ from the text inside the PDF", "Compare these with the page."),
    "board": ("check", "A chess diagram is worth checking", ""),
}
READING_KINDS = ("reading", "layout", "empty", "words", "ocr", "moves", "board")  # about the text: settled once a page is corrected by hand


def page_ranges(pages) -> str:
    """[1, 2, 3, 7] -> "1–3, 7"."""
    runs: list[list[int]] = []
    for n in sorted(set(pages)):
        if runs and n == runs[-1][1] + 1:
            runs[-1][1] = n
        else:
            runs.append([n, n])
    return ", ".join(str(a) if a == b else f"{a}–{b}" for a, b in runs)


def _count(n: int, one: str, many: str | None = None) -> str:
    return f"{n} {one if n == 1 else many or one + 's'}"


class Report:
    def __init__(self):
        self.started = time.time()
        self.issues: list[dict] = []
        self.read: list[int] = []   # pages read in this run
        self.kept: list[int] = []   # pages whose earlier reading was used again

    def add(self, kind: str, page: int, detail: str = "") -> None:
        self.issues.append({"kind": kind, "page": page, "detail": " ".join(str(detail).split())[:200]})

    def settle(self, pages) -> None:
        """These pages have a reading made by hand or in a chat: how Bookscan's own reading went no longer matters."""
        pages = {int(p) for p in pages}
        self.issues = [i for i in self.issues if i["page"] not in pages or i["kind"] not in READING_KINDS]

    def check_ocr(self, rows: list[list[dict]]) -> None:
        for n, page in enumerate(rows, 1):
            conf = sorted(r["conf"] for r in page if r["level"] == 5 and r["text"].strip())
            if len(conf) >= 20 and conf[len(conf) // 2] < 60:
                self.add("ocr", n)

    def check_pages(self, spec: dict, only=None) -> None:
        """Look over the finished pages (only: just these page numbers) for gaps in the text and doubtful diagrams."""
        bad_photo = {i["page"] for i in self.issues if i["kind"] == "photo"}
        for pg in spec["pages"]:
            n = int(pg["page"])
            if n in bad_photo or (only is not None and n not in only):
                continue
            blocks = pg.get("blocks", [])
            if not any(b.get("type") not in ("header", "pagenum", "rule") for b in blocks):
                self.add("empty", n)
            unread = json.dumps(blocks, ensure_ascii=False).count("[?]")
            if unread:
                self.add("words", n, _count(unread, "place"))
            for b in blocks:
                if b.get("type") == "figure" and b.get("check"):
                    self.add("board", n, b["check"])

    def summary(self, total: int) -> str:
        parts = [_count(total, "page")]
        if self.kept:
            parts.append(f"{len(self.kept)} already read and kept")
        parts.append(f"{len(self.read)} read now")
        if rest := total - len(self.kept) - len(self.read):
            parts.append(f"{rest} not read")
        return ", ".join(parts)

    def data(self, title: str, total: int) -> dict:
        issues = sorted(self.issues, key=lambda i: (list(KINDS).index(i["kind"]), i["page"]))
        groups = []
        for kind, (level, text, hint) in KINDS.items():
            mine = [i for i in issues if i["kind"] == kind]
            if mine:
                groups.append({"kind": kind, "level": level, "title": text, "hint": hint,
                               "pages": page_ranges(i["page"] for i in mine),
                               "details": [f"Page {i['page']}: {i['detail']}" for i in mine if i["detail"]]})
        pages = {i["page"] for i in issues}
        return {"version": 1, "title": title, "made": time.strftime("%Y-%m-%d %H:%M"),
                "seconds": round(time.time() - self.started), "pages": total, "summary": self.summary(total),
                "read": sorted(self.read), "kept": sorted(self.kept),
                "read_pages": page_ranges(self.read) if self.read else "",
                "issue_pages": len(pages), "issues": issues, "groups": groups}

    def write(self, folder: Path, title: str, total: int) -> Path:
        return save(self.data(title, total), folder)


def as_text(d: dict) -> str:
    lines = [f"{d['title']}: digitizing report", d["made"], "", d["summary"] + "."]
    if d["kept"] and d["read"]:
        lines.append(f"Read now: page{'' if len(d['read']) == 1 else 's'} {d['read_pages']}.")
    lines.append("")
    if not d["groups"]:
        lines.append("Everything worked: no problems on any page.")
    for level, head in (("problem", "PROBLEMS"), ("check", "WORTH A LOOK")):
        groups = [g for g in d["groups"] if g["level"] == level]
        if groups:
            lines += [head, ""]
        for g in groups:
            lines.append(f"{g['title']}: page{'s' if ',' in g['pages'] or '–' in g['pages'] else ''} {g['pages']}")
            if g["hint"]:
                lines.append(f"  {g['hint']}")
            lines += [f"  - {x}" for x in g["details"]] + [""]
    return "\n".join(lines).rstrip() + "\n"


def save(data: dict, folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "report.txt").write_text(as_text(data), encoding="utf-8")
    path = folder / "report.json"
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


def corrected(folder: Path, spec: dict, pages) -> None:
    """Pages were proofread or imported and the book rebuilt: their text problems are settled."""
    f = folder / "report.json"
    if not f.exists():
        return
    old = json.loads(f.read_text(encoding="utf-8"))
    pages = {int(p) for p in pages}
    r = Report()
    r.read, r.kept = old["read"], old["kept"]
    r.issues = old["issues"]
    r.settle(pages)
    r.check_pages(spec, only=pages)
    new = r.data(old["title"], old["pages"])
    new.update(made=old["made"], seconds=old["seconds"])
    save(new, folder)
