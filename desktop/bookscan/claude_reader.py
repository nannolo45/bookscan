"""Optional: let Claude read the words of each page.

Tesseract still finds where every line of text is (that keeps the layout); Claude looks
at the page photo and gives the exact text of each of those lines. On photographed
pages (curved paper, small print, decorative fonts) this fixes most misread words.

Needs an Anthropic API key (Settings, or ANTHROPIC_API_KEY on a server) and costs a
small amount per page. Without it, the free Tesseract text is used.
"""
from __future__ import annotations

import base64
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

MODEL = "claude-opus-5-5"
MAX_SIDE = 2400  # enough detail for small print, still a reasonable upload

PROMPT = """This is a photo of one page of a printed book. An OCR program found the lines of text listed below, from top to bottom. Each has an id, its approximate position on the page (left and top edge, in percent of the page width and height) and the text the OCR program read, which often has mistakes.

For every line, write the exact text printed on the page at that position:
- Copy the printed words exactly, with the book's spelling, capitals, punctuation, accents and symbols (such as ½, ×, •, –).
- Keep each line as one line of the page: do not move words to another line, do not join or split lines. Keep a hyphen at the end of a line if it is printed there.
- If an entry is not real text (a speck, part of a picture, a ruled line), return an empty string for it.
- Dot leaders in a table of contents: write them as a few dots, e.g. "Charge ..... 42".

Return one entry for every id.

Lines:
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "lines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "integer"}, "text": {"type": "string"}},
                "required": ["id", "text"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["lines"],
    "additionalProperties": False,
}


def _client(api_key: str | None):
    import anthropic
    # No key given: the SDK looks for ANTHROPIC_API_KEY or an `ant auth login` profile.
    return anthropic.Anthropic(api_key=api_key) if api_key else anthropic.Anthropic()


def _jpeg_b64(path: Path) -> str:
    img = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_COLOR)
    h, w = img.shape[:2]
    s = min(1.0, MAX_SIDE / max(h, w))
    if s < 1:
        img = cv2.resize(img, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return base64.standard_b64encode(buf.tobytes()).decode("ascii")


def _lines(rows: list[dict]) -> dict[tuple, list[dict]]:
    out: dict[tuple, list[dict]] = {}
    for r in rows:
        if r["level"] == 5 and r["text"].strip():
            out.setdefault((r["block_num"], r["par_num"], r["line_num"]), []).append(r)
    return out


def read_page(client, page: Path, rows: list[dict]) -> int:
    """Replace the OCR text of each line with Claude's reading. Returns lines changed."""
    lines = _lines(rows)
    if not lines:
        return 0
    page_w = max(r["left"] + r["width"] for r in rows if r["level"] == 1) or 1
    page_h = max(r["top"] + r["height"] for r in rows if r["level"] == 1) or 1
    keys = sorted(lines, key=lambda k: (min(r["top"] for r in lines[k]), min(r["left"] for r in lines[k])))
    listing = []
    for i, k in enumerate(keys):
        ws = sorted(lines[k], key=lambda r: r["left"])
        x = 100 * min(r["left"] for r in ws) / page_w
        y = 100 * min(r["top"] for r in ws) / page_h
        listing.append(f'{i}\t{x:.0f}%\t{y:.0f}%\t{" ".join(r["text"] for r in ws)}')

    response = client.beta.messages.create(
        model=MODEL,
        max_tokens=32000,
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{
            "role": "user",
            "content": [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": _jpeg_b64(page)}},
                {"type": "text", "text": PROMPT + "\n".join(listing)},
            ],
        }],
    )
    if response.stop_reason in ("refusal", "max_tokens"):
        raise RuntimeError(f"Claude could not read this page ({response.stop_reason})")
    text = next(b.text for b in response.content if b.type == "text")
    fixed = {e["id"]: e["text"] for e in json.loads(text)["lines"]}
    changed = 0
    for i, k in enumerate(keys):
        if i not in fixed:
            continue
        new = fixed[i].strip()
        for r in lines[k]:
            r["line_text"] = new
            r["conf"] = 99.0 if new else -1.0  # read and confirmed text, or not text at all
            if not new:
                r["text"] = ""
        changed += 1
    return changed


def read_book(pages: list[Path], ocr_rows: list[list[dict]], api_key: str | None, log=print) -> None:
    client = _client(api_key)
    done = [0]

    def one(i):
        try:
            read_page(client, pages[i], ocr_rows[i])
        except Exception as e:  # keep the OCR text for this page
            log(f"  page {i + 1}: Claude could not read it ({e}); keeping the OCR text")
        done[0] += 1
        log(f"  Claude reading page {done[0]}/{len(pages)}")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, range(len(pages))))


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
