"""The PGN collection: every .pgn file in one folder and its subfolders, on the server (a NAS) for the phone and desktop.

The folder is BOOKSCAN_PGN, /pgn if that is not set: in docker-compose.yml a volume puts the NAS's folder there.
It is only ever read."""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path

MAX_FILES = 20000
_lock = threading.Lock()
_cache: dict = {"root": None, "at": 0.0, "files": []}


def root() -> Path | None:
    d = Path(os.environ.get("BOOKSCAN_PGN", "").strip() or "/pgn")
    return d.resolve() if d.is_dir() else None


def _scan(base: Path) -> list[dict]:
    files = []
    for folder, dirs, names in os.walk(base):
        # hidden folders, and the ones NAS systems keep thumbnails and deleted files in
        dirs[:] = sorted((d for d in dirs if d[0] not in ".@#$"), key=str.casefold)
        for name in sorted(names, key=str.casefold):
            if not name.lower().endswith(".pgn") or name.startswith("."):
                continue
            f = Path(folder) / name
            try:
                if f.is_symlink() and base not in f.resolve().parents:
                    continue
                st = f.stat()
                path = f.relative_to(base).as_posix()
                path.encode()  # a name that isn't valid text can't be asked for later
            except (OSError, UnicodeError):
                continue
            files.append({"path": path, "size": st.st_size, "changed": int(st.st_mtime),
                          "added": int(st.st_ctime)})  # when it was put there, also if the copy kept an older date
            if len(files) >= MAX_FILES:
                return files
    return files


def collection(fresh: bool = False) -> dict:
    """{"folder": is there one, "files": [{path, size, changed, added}]}. Looked up again after a minute, or when asked."""
    base = root()
    if not base:
        return {"folder": False, "files": []}
    with _lock:
        if fresh or _cache["root"] != base or time.time() - _cache["at"] > 60:
            _cache.update(files=_scan(base), root=base, at=time.time())
        return {"folder": True, "files": _cache["files"]}


def find(path: str) -> Path | None:
    """The file of the collection with this path, or None (also for anything outside the folder)."""
    base = root()
    if not base or not path or "\0" in path or not path.lower().endswith(".pgn"):
        return None
    f = (base / path).resolve()
    return f if base in f.parents and f.is_file() else None
