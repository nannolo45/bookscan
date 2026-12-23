"""Chess repertoires kept on the server, so that the devices paired with it stay in step.

One JSON file per repertoire with its training record, both as the board view makes them (chess_app/js/repertoire.js and
schedule.js), and an index with the revision of each. A device sends the revision its copy is based on; if another device
was faster, it gets no for an answer, fetches that version, merges and tries again (chess_app/js/sync.js)."""
from __future__ import annotations

import json
import re
import threading
import uuid
from pathlib import Path

FOLDER = Path.home() / ".bookscan" / "repertoires"
MOST = 500
_lock = threading.Lock()


def valid(rid: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9]{1,40}", rid))


def _write(path: Path, data: dict) -> None:
    tmp = path.with_suffix(".part")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def _index() -> dict:
    f = FOLDER / "index.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    return {"uid": uuid.uuid4().hex, "items": {}}


def listing() -> dict:
    """{"server": true, "uid": of this collection, "items": {id: {"rev", "deleted"?}}}"""
    with _lock:
        index = _index()
        if not (FOLDER / "index.json").exists():
            FOLDER.mkdir(parents=True, exist_ok=True)
            _write(FOLDER / "index.json", index)
        return {"server": True, **index}


def get(rid: str) -> dict | None:
    """{"rev", "rep", "training"}, or None if there is none or it was deleted."""
    with _lock:
        item = _index()["items"].get(rid) if valid(rid) else None
        if not item or item.get("deleted"):
            return None
        return {**json.loads((FOLDER / f"rep-{rid}.json").read_text(encoding="utf-8")), "rev": item["rev"]}


def put(rid: str, data: dict) -> dict:
    """data: {"base": the revision it changes, 0 for a new one, and "rep", "training" or "deleted": true}.
    -> {"rev"}, or {"conflict": true} if the server has another revision by now."""
    rep, training = data.get("rep"), data.get("training")
    gone = data.get("deleted") is True
    if not valid(rid) or not isinstance(data.get("base"), int):
        raise ValueError("Not a repertoire")
    if not gone and not (isinstance(rep, dict) and rep.get("id") == rid and isinstance(rep.get("pos"), dict)
                         and (training is None or isinstance(training, dict))):
        raise ValueError("Not a repertoire")
    with _lock:
        FOLDER.mkdir(parents=True, exist_ok=True)
        index = _index()
        item = index["items"].get(rid)
        if (item["rev"] if item else 0) != data["base"]:
            return {"conflict": True}
        if not item and len(index["items"]) >= MOST:
            raise ValueError("There are too many repertoires on the server")
        rev = data["base"] + 1
        if not gone:
            _write(FOLDER / f"rep-{rid}.json", {"rep": rep, "training": training})
        index["items"][rid] = {"rev": rev, **({"deleted": True} if gone else {})}
        _write(FOLDER / "index.json", index)
        return {"rev": rev}
