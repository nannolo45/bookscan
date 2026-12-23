"""Builds the Bookscan desktop app with Tesseract inside.

    python packaging/build.py            # Linux: dist/Bookscan-x86_64.AppImage
    python packaging/build.py            # Windows: dist/Bookscan/ (then Inno Setup makes the installer)

Needs: pip install pyinstaller . ; Tesseract installed on the build machine (it is copied in).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "packaging"
DIST = ROOT / "dist"
BUILD = ROOT / "build"
LANGS = ("eng", "ita", "osd")
TESSDATA_URL = "https://github.com/tesseract-ocr/tessdata_fast/raw/main/{}.traineddata"


def sh(*cmd, **kw):
    print("+", " ".join(map(str, cmd)), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kw)


def pyinstaller():
    sh(sys.executable, PKG / "make_icon.py", PKG)
    sep = ";" if os.name == "nt" else ":"
    sh(sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--windowed", "--name", "Bookscan",
       "--icon", PKG / ("bookscan.ico" if os.name == "nt" else "bookscan.png"),
       "--add-data", f"{ROOT / 'bookscan' / 'desktop.html'}{sep}bookscan",
       "--add-data", f"{ROOT / 'bookscan' / 'fonts'}{sep}bookscan/fonts",
       "--add-data", f"{ROOT / 'bookscan' / 'chess_app'}{sep}bookscan/chess_app",
       "--collect-submodules", "bookscan", "--hidden-import", "pillow_heif", "--collect-submodules", "anthropic",
       *[a for m in ("pandas", "matplotlib", "IPython", "pytest", "tkinter", "docling", "torch") for a in ("--exclude-module", m)],
       "--distpath", DIST, "--workpath", BUILD, "--specpath", BUILD,
       PKG / "bookscan_app.py")
    return DIST / "Bookscan" / "_internal"


def fetch_tessdata(target: Path, existing: Path | None):
    target.mkdir(parents=True, exist_ok=True)
    # Output configs Bookscan uses ("tsv" for word boxes).
    (target / "configs").mkdir(exist_ok=True)
    (target / "configs" / "tsv").write_text("tessedit_create_tsv 1\n")
    (target / "configs" / "txt").write_text("tessedit_create_txt 1\n")
    for lang in LANGS:
        dst = target / f"{lang}.traineddata"
        src = existing / f"{lang}.traineddata" if existing else None
        if src and src.exists():
            shutil.copy2(src, dst)
        else:
            print("downloading", lang, flush=True)
            urllib.request.urlretrieve(TESSDATA_URL.format(lang), dst)


def bundle_tesseract_linux(internal: Path):
    exe = Path(shutil.which("tesseract") or sys.exit("tesseract not found"))
    tdir = internal / "tesseract"
    (tdir / "lib").mkdir(parents=True, exist_ok=True)
    shutil.copy2(exe, tdir / "tesseract")
    skip = ("libc.so", "libm.so", "libpthread", "libdl.so", "librt.so", "ld-linux", "libgcc_s", "linux-vdso")
    out = subprocess.run(["ldd", str(exe)], capture_output=True, text=True, check=True).stdout
    for line in out.splitlines():
        parts = line.split("=>")
        if len(parts) == 2 and parts[1].strip().startswith("/"):
            lib = Path(parts[1].split("(")[0].strip())
            if not any(s in lib.name for s in skip):
                shutil.copy2(lib, tdir / "lib" / lib.name)
    system_data = next((p for p in (Path("/usr/share/tesseract-ocr/5/tessdata"), Path("/usr/share/tesseract-ocr/4.00/tessdata"),
                                    Path("/usr/share/tessdata")) if p.exists()), None)
    fetch_tessdata(tdir / "tessdata", system_data)


def bundle_tesseract_windows(internal: Path):
    src = Path(os.environ.get("TESSERACT_DIR", r"C:\Program Files\Tesseract-OCR"))
    if not (src / "tesseract.exe").exists():
        sys.exit(f"Tesseract not found in {src}")
    tdir = internal / "tesseract"
    tdir.mkdir(parents=True, exist_ok=True)
    for f in src.iterdir():
        if f.suffix.lower() in (".exe", ".dll"):
            shutil.copy2(f, tdir / f.name)
    fetch_tessdata(tdir / "tessdata", src / "tessdata")


def appimage():
    appdir = BUILD / "Bookscan.AppDir"
    shutil.rmtree(appdir, ignore_errors=True)
    shutil.copytree(DIST / "Bookscan", appdir / "usr" / "bin")
    (appdir / "AppRun").write_text('#!/bin/sh\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/usr/bin/Bookscan" "$@"\n')
    (appdir / "AppRun").chmod(0o755)
    (appdir / "bookscan.desktop").write_text(
        "[Desktop Entry]\nType=Application\nName=Bookscan\nComment=Digitize books from photos\n"
        "Exec=Bookscan\nIcon=bookscan\nCategories=Office;Graphics;Scanning;\nTerminal=false\n")
    shutil.copy2(PKG / "bookscan.png", appdir / "bookscan.png")
    tool = BUILD / "appimagetool"
    if not tool.exists():
        urllib.request.urlretrieve(
            "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage", tool)
        tool.chmod(0o755)
    env = dict(os.environ, ARCH="x86_64", APPIMAGE_EXTRACT_AND_RUN="1")
    sh(tool, appdir, DIST / "Bookscan-x86_64.AppImage", env=env)


if __name__ == "__main__":
    internal = pyinstaller()
    if os.name == "nt":
        bundle_tesseract_windows(internal)
        print("Built dist/Bookscan. Now run: iscc packaging/windows.iss")
    else:
        bundle_tesseract_linux(internal)
        import tarfile
        with tarfile.open(DIST / "Bookscan-linux-x86_64.tar.gz", "w:gz") as t:
            t.add(DIST / "Bookscan", "Bookscan-linux/Bookscan")
            t.add(PKG / "install-linux.sh", "Bookscan-linux/install-linux.sh")
            t.add(PKG / "bookscan.png", "Bookscan-linux/bookscan.png")
        if "--no-appimage" in sys.argv:
            print("Built dist/Bookscan (folder)")
        else:
            appimage()
            print("Built dist/Bookscan-x86_64.AppImage")
