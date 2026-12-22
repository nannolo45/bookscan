"""Optional: Claude reads each page photo and describes the page (text, layout, pictures).

The answer is a page spec (see pagespec.py): the exact printed text in reading order,
grouped into the page's columns and boxes, with headings, italics, tables, contents and
index entries, and where each picture is. The rebuilt PDF and the EPUB are typeset from it.

Three ways to have Claude read the pages, none of them needed for the free OCR:
  * "claude":      the Anthropic API with an API key (Settings, or ANTHROPIC_API_KEY on a server).
  * "claude-code": the Claude Code program installed on this computer and signed in with
                   your own Claude account; runs draw on your Claude plan. Bookscan only
                   starts the official `claude` command; it never sees your sign-in.
  * Claude chat:   export_for_chat() writes the pages in batches with a prompt, you drop
                   them into a chat at claude.ai, and import_answer() reads Claude's reply.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

MODEL = "claude-opus-5-5"
MAX_SIDE = 2000  # enough for small print; also fits the chat upload limits comfortably

PROMPT = """You are digitizing a printed book. The image is a photo of ONE page (it may show a strip of the next page, the table, or fingers at the edges: ignore those). Describe this page so it can be re-typeset as a clean digital page that looks like the original.

Return JSON: {"page": <number of this page in the batch, 1 if only one>, "blocks": [...]}. Each block has a "type" and a "box" = [left, top, right, bottom] in thousandths of the photo's width and height (0-1000), drawn tight around that block as it appears in the photo.

Block types:
- "header": running head at the top (e.g. the book title). Fields: text, align ("left"/"right"/"center").
- "pagenum": the printed page number. Field: text.
- "text": a column or box of running text. Field: items = list of {"type", "text"} in reading order. Item types:
    "title" (big chapter title), "heading" (section heading), "subheading" (smaller heading),
    "minor" (small bold label), "p" (paragraph), "quote" (epigraph / quotation, usually centred italic),
    "caption" (picture caption), "li" (bullet item; if it has two parts in columns, separate them with a tab \\t),
    "lines" (short lines whose line breaks matter, like an address: keep them with \\n),
    "display" (one big decorative line on a title page).
  A chapter title on its own goes in its own "text" block with one "title" item.
  For text that runs on from one column to the next, give both columns the same "flow" number (1, 2...) in reading order; text in a separate box gets its own flow number.
  A shaded box (sidebar, note): add "background": "#rrggbb" (its colour) and "border": "#rrggbb" if it has a frame.
- "figure": a picture, photo, map or diagram (not its caption). The box must contain the whole picture and nothing else. A cover or a full-page picture: box [0,0,1000,1000] and "full": true.
- "table": a table. Fields: header (list of header rows, each a list of cells; leave a cell "" where a heading spans it from the left), rows (list of rows, each a list of cell strings), style ("banded" if rows alternate colours, else "plain").
- "toc": table of contents entries in one column. Field: entries = list of [level, title, page] where level is 1 for chapters and 2 for sections, e.g. [1, "TROOPS", "12"]. Do not write the dot leaders.
- "index": index entries in one column. Field: entries = list of [term, pages], e.g. ["Ambush", "77"].
- "rule": a decorative horizontal line (for example under a chapter title).

Text rules:
- Copy the printed words exactly: spelling, capitals as printed in the text, punctuation, accents, symbols (½, ×, –, ©, œ).
- Mark italic words with *asterisks* and bold words with **double asterisks**.
- Join the lines of a paragraph into one string; remove hyphens that only split a word at a line end.
- If a word is hidden (finger, glare, page curl) and the meaning makes it certain, write it; otherwise write [?].
- Headings: write them in normal capitalisation ("Rules organisation"), not ALL CAPS, unless the book uses capitals as part of the words.
- Pages in contents and index columns are often tilted in a photo: pair each title or term with its own page number by counting rows, not by what looks level.
- Read everything on the page; do not summarise or skip.
"""

PAGE_SCHEMA = {
    "type": "object",
    "properties": {
        "page": {"type": "integer"},
        "blocks": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "type": {"type": "string", "enum": ["header", "pagenum", "text", "figure", "table", "toc", "index", "rule"]},
                "box": {"type": "array", "items": {"type": "number"}},
                "text": {"type": "string"},
                "align": {"type": "string"},
                "flow": {"type": "integer"},
                "background": {"type": "string"},
                "border": {"type": "string"},
                "full": {"type": "boolean"},
                "style": {"type": "string"},
                "items": {"type": "array", "items": {
                    "type": "object",
                    "properties": {"type": {"type": "string"}, "text": {"type": "string"}},
                    "required": ["type", "text"], "additionalProperties": False}},
                "entries": {"type": "array", "items": {"type": "array", "items": {"type": ["string", "integer"]}}},
                "header": {"type": "array", "items": {"type": "array", "items": {"type": "string"}}},
                "rows": {"type": "array", "items": {"type": "array", "items": {"type": "string"}}},
            },
            "required": ["type", "box"], "additionalProperties": False}},
    },
    "required": ["page", "blocks"],
    "additionalProperties": False,
}


# ------------------------------------------------------------------ cleaning Claude's answer

def clean_page(page: dict) -> dict:
    """Make an answer safe to typeset: known types only, boxes inside the page, flows -> chains."""
    blocks = []
    for b in page.get("blocks", []) or []:
        if not isinstance(b, dict) or b.get("type") not in PAGE_SCHEMA["properties"]["blocks"]["items"]["properties"]["type"]["enum"]:
            continue
        box = b.get("box") or []
        if len(box) != 4:
            continue
        x0, y0, x1, y1 = [max(0.0, min(1000.0, float(v))) for v in box]
        if x1 - x0 < 3 or y1 - y0 < 2:
            continue
        b = dict(b)
        b["box"] = [round(min(x0, x1)), round(min(y0, y1)), round(max(x0, x1)), round(max(y0, y1))]
        if b["type"] == "toc":
            b["entries"] = [[int(e[0]) if str(e[0]).isdigit() else 2, str(e[1]), str(e[2])]
                            for e in b.get("entries", []) if isinstance(e, list) and len(e) >= 3]
        elif b["type"] == "index":
            b["entries"] = [[str(e[0]), str(e[1])] for e in b.get("entries", []) if isinstance(e, list) and len(e) >= 2]
        elif b["type"] == "text":
            b["items"] = [{"type": str(it.get("type", "p")), "text": str(it.get("text", ""))}
                          for it in b.get("items", []) if isinstance(it, dict) and str(it.get("text", "")).strip()]
            if not b["items"]:
                continue
        blocks.append(b)
    # "flow" numbers -> linked chains (id / next) in reading order
    flows: dict[int, list[dict]] = {}
    for b in blocks:
        if b["type"] == "text" and isinstance(b.get("flow"), int):
            flows.setdefault(b["flow"], []).append(b)
    for f, chain in flows.items():
        for k, b in enumerate(chain):
            b["id"] = f"f{f}_{k}"
            if k + 1 < len(chain):
                b["next"] = f"f{f}_{k + 1}"
    return {"blocks": blocks}


def parse_json(text: str):
    """The JSON in a reply, also when it is wrapped in ``` fences or has words around it."""
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(.+?)```", text, re.S)
    if m:
        text = m.group(1)
    starts = [i for i in (text.find("{"), text.find("[")) if i >= 0]
    if not starts:
        raise ValueError("No JSON found in the answer")
    start = min(starts)
    end = max(text.rfind("}"), text.rfind("]"))
    return json.loads(text[start:end + 1])


def _jpeg(path: Path, max_side: int = MAX_SIDE, quality: int = 85) -> bytes:
    img = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_COLOR)
    h, w = img.shape[:2]
    s = min(1.0, max_side / max(h, w))
    if s < 1:
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])[1].tobytes()


# ------------------------------------------------------------------ 1. Anthropic API (API key)

def _client(api_key: str | None):
    import anthropic
    # No key given: the SDK looks for ANTHROPIC_API_KEY or an `ant auth login` profile.
    return anthropic.Anthropic(api_key=api_key) if api_key else anthropic.Anthropic()


def read_page_api(client, image: Path) -> dict:
    content = [
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                     "data": base64.standard_b64encode(_jpeg(image)).decode("ascii")}},
        {"type": "text", "text": PROMPT},
    ]
    with client.beta.messages.stream(
        model=MODEL,
        max_tokens=32000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": PAGE_SCHEMA}},
        messages=[{"role": "user", "content": content}],
    ) as stream:
        response = stream.get_final_message()
    if response.stop_reason in ("refusal", "max_tokens"):
        raise RuntimeError(f"Claude could not read this page ({response.stop_reason})")
    text = next(b.text for b in response.content if b.type == "text")
    return clean_page(json.loads(text))


def check_key(api_key: str | None) -> str | None:
    """None if the key works, otherwise a short reason."""
    try:
        import anthropic
        _client(api_key).models.retrieve(MODEL)
        return None
    except ImportError:
        return "The anthropic package is missing"
    except anthropic.AuthenticationError:
        return "The API key was refused"
    except anthropic.PermissionDeniedError:
        return "This key can't use the model"
    except anthropic.APIConnectionError:
        return "Can't reach the Anthropic API (no internet?)"
    except anthropic.APIStatusError as e:
        return f"Anthropic API error {e.status_code}"


# ------------------------------------------------------------------ 2. Claude Code (your Claude plan)

def find_claude_code() -> str | None:
    """The official `claude` command, if installed."""
    if p := shutil.which("claude"):
        return p
    home = Path.home()
    cands = [home / ".local" / "bin" / "claude", home / ".claude" / "local" / "claude", Path("/usr/local/bin/claude")]
    if sys.platform == "win32":
        appdata = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming"))
        cands = [home / ".local" / "bin" / "claude.exe", appdata / "npm" / "claude.cmd"] + cands
    return next((str(c) for c in cands if c.exists()), None)


def _cc_env() -> dict:
    # Use the account Claude Code is signed in with (your plan), not an API key that may be set.
    env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")}
    if tok := "".join(env.get("CLAUDE_CODE_OAUTH_TOKEN", "").split()).strip("\"'"):
        env["CLAUDE_CODE_OAUTH_TOKEN"] = tok  # pasted tokens often pick up spaces, line breaks or quotes
    else:
        env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
    return env


def _run_cc(args: list[str], cwd: str, timeout: int) -> dict:
    exe = find_claude_code()
    if not exe:
        raise RuntimeError("Claude Code is not installed")
    flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}
    p = subprocess.run([exe, *args], cwd=cwd, env=_cc_env(), capture_output=True, text=True, encoding="utf-8",
                       timeout=timeout, stdin=subprocess.DEVNULL, **flags)
    out = p.stdout.strip()
    try:
        data = json.loads(out)
    except json.JSONDecodeError:
        raise RuntimeError((p.stderr or out or f"claude exited with code {p.returncode}").strip()[:300])
    if data.get("is_error"):
        raise RuntimeError(str(data.get("result") or "; ".join(map(str, data.get("errors") or []))
                               or "Claude Code reported an error")[:300])
    return data


def read_page_cc(image: Path, model: str | None = None, timeout: int = 600) -> dict:
    """One page through `claude -p`, signed in with your own Claude account."""
    with tempfile.TemporaryDirectory(prefix="bookscan-") as tmp:
        (Path(tmp) / "page.jpg").write_bytes(_jpeg(image))
        args = ["-p", "Look at the image file page.jpg in the current folder (use the Read tool), then answer.\n\n" + PROMPT,
                "--output-format", "json", "--json-schema", json.dumps(PAGE_SCHEMA),
                "--allowedTools", "Read", "--permission-mode", "dontAsk", "--max-turns", "6"]
        if model:
            args += ["--model", model]
        data = _run_cc(args, tmp, timeout)
    page = data.get("structured_output")
    if page is None:
        page = parse_json(str(data.get("result", "")))
    return clean_page(page)


def check_claude_code() -> str | None:
    """None if Claude Code is installed and signed in, otherwise what to do."""
    if not find_claude_code():
        return ("Claude Code is not installed. Install it from claude.com/claude-code, run `claude` once "
                "in a terminal and sign in with your Claude account, then try again.")
    try:
        with tempfile.TemporaryDirectory(prefix="bookscan-") as tmp:
            _run_cc(["-p", "Reply with the single word OK.", "--output-format", "json", "--max-turns", "1"], tmp, 120)
        return None
    except subprocess.TimeoutExpired:
        return "Claude Code did not answer in time"
    except Exception as e:
        msg = str(e)
        if re.search(r"log ?in|sign ?in|auth|credential", msg, re.I):
            return ("Claude Code is installed but not signed in: run `claude` in a terminal and sign in, then try again. "
                    f"(Claude Code said: {msg[:160]})")
        return f"Claude Code could not run: {msg}"


# ------------------------------------------------------------------ the whole book

def read_book(pages: list[Path], mode: str, api_key: str | None = None, log=print,
              fallback=None, workers: int | None = None) -> dict:
    """Read every page; a page Claude can't read falls back to fallback(i) (the OCR spec)."""
    client = _client(api_key) if mode == "claude" else None
    result: list[dict | None] = [None] * len(pages)
    done = [0]

    def one(i):
        try:
            pg = read_page_api(client, pages[i]) if mode == "claude" else read_page_cc(pages[i])
        except Exception as e:
            log(f"  page {i + 1}: Claude could not read it ({str(e)[:160]}); using the OCR reading")
            pg = fallback(i) if fallback else {"blocks": []}
        pg["page"] = i + 1
        result[i] = pg
        done[0] += 1
        log(f"  Claude reading page {done[0]}/{len(pages)}")

    with ThreadPoolExecutor(workers or (4 if mode == "claude" else 2)) as pool:
        list(pool.map(one, range(len(pages))))
    return {"version": 2, "source": "Claude", "pages": result}


# ------------------------------------------------------------------ 3. Claude chat (drop files in a chat)

CHAT_BATCH = 10  # pages per chat message: well under the 20-files limit, and the answer stays short enough

CHAT_PROMPT = """I'm digitizing a book with Bookscan. The {n} attached images are pages {first} to {last}, in file-name order (page {first} is the first file).

For EACH image, follow the instructions below, then reply with ONE JSON object: {{"pages": [ ...one page object per image, in order... ]}}, where each page object is {{"page": <page number as given above>, "blocks": [...]}}.
If you can create files, put the JSON in a downloadable file named {name}.json; otherwise reply with only the JSON in a single code block. If the answer would be too long, do as many pages as fit and say which page to continue from.

Instructions for each page:
"""


def export_for_chat(pages: list[Path], out_dir: Path, batch: int = CHAT_BATCH) -> list[Path]:
    """Folders of page images (JPEG, at most 2000 px, ~0.5 MB each) plus the prompt to paste."""
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    folders = []
    for k in range(0, len(pages), batch):
        first, last = k + 1, min(k + batch, len(pages))
        name = f"pages-{first:03d}-{last:03d}"
        d = out_dir / name
        d.mkdir()
        for i in range(first, last + 1):
            (d / f"page-{i:03d}.jpg").write_bytes(_jpeg(pages[i - 1]))
        prompt = CHAT_PROMPT.format(n=last - first + 1, first=first, last=last, name=name) + PROMPT
        (d / "PROMPT.txt").write_text(prompt, encoding="utf-8")
        folders.append(d)
    (out_dir / "HOW TO USE.txt").write_text(
        "1. Open claude.ai and start a new chat.\n"
        "2. Open one folder (pages-001-010 ...). Drag all its page images into the chat.\n"
        "3. Open PROMPT.txt in that folder, copy all of it into the message, and send.\n"
        "4. Save Claude's answer: download the .json file, or copy the reply.\n"
        "5. In Bookscan, open the book and choose 'Import Claude's reading', then pick the file or paste the reply.\n"
        "6. Repeat for the next folder. Pages you have not imported keep the free OCR reading.\n", encoding="utf-8")
    return folders


def import_answer(text: str) -> list[dict]:
    """Pages from a chat answer: {"pages": [...]}, a list of pages, or a single page."""
    data = parse_json(text)
    if isinstance(data, dict) and "pages" in data:
        data = data["pages"]
    if isinstance(data, dict):
        data = [data]
    out = []
    for pg in data:
        if isinstance(pg, dict) and isinstance(pg.get("page"), (int, str)) and str(pg["page"]).isdigit():
            clean = clean_page(pg)
            clean["page"] = int(pg["page"])
            out.append(clean)
    if not out:
        raise ValueError("The answer has no pages in it")
    return out
