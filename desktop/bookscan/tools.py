"""Finds the Tesseract program: the copy bundled with the app first, then the system one."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


def _bundle_dir() -> Path | None:
    base = getattr(sys, "_MEIPASS", None)  # set when running from the packaged app
    return Path(base) if base else None


def tesseract_cmd() -> str:
    b = _bundle_dir()
    if b:
        for name in ("tesseract/tesseract.exe", "tesseract/tesseract"):
            p = b / name
            if p.exists():
                return str(p)
    found = shutil.which("tesseract")
    if found:
        return found
    for p in (r"C:\Program Files\Tesseract-OCR\tesseract.exe", r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe"):
        if os.path.exists(p):
            return p
    raise RuntimeError("Tesseract was not found. Install it, or use the packaged Bookscan app, which includes it.")


def tesseract_env() -> dict:
    """Environment for running the bundled Tesseract (its language data and libraries)."""
    env = dict(os.environ)
    env.setdefault("OMP_THREAD_LIMIT", "1")  # pages run in parallel; Tesseract's own threads only slow that down
    b = _bundle_dir()
    if b and (b / "tesseract").exists():
        env["TESSDATA_PREFIX"] = str(b / "tesseract" / "tessdata")
        if sys.platform.startswith("linux"):
            env["LD_LIBRARY_PATH"] = str(b / "tesseract" / "lib") + os.pathsep + env.get("LD_LIBRARY_PATH", "")
    return env


def app_data_dir() -> Path:
    if sys.platform == "win32":
        root = Path(os.environ.get("USERPROFILE", Path.home())) / "Documents"
    else:
        root = Path.home()
    d = root / "Bookscan"
    d.mkdir(parents=True, exist_ok=True)
    return d
