"""Turn raw photos of book pages into flat, cropped, clean page images.

Steps for each photo:
  1. apply the camera's EXIF rotation
  2. find the page outline and undo the perspective (so a photo taken at an
     angle becomes a flat rectangle)
  3. optionally split a two-page spread into left and right pages
  4. straighten text lines that curve because the page wasn't flat
  5. even out the lighting so the paper is white and shadows disappear
"""
from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

# Part of the name cleaned pages are kept under. Raise it only when the clean-up gets clearly better:
# every page image then changes, so Claude reads every book again.
PREP_VERSION = 1

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".bmp", ".heic", ".heif"}


@dataclass
class PrepOptions:
    crop: bool = True              # detect page edges and flatten perspective
    split: str = "auto"            # "auto", "yes" or "no": split two-page spreads
    enhance: str = "color"         # "color", "gray", "bw" or "none"
    page_width_mm: float = 210.0   # real width of one page, used to set the DPI
    rotate: int = 0                # extra rotation in degrees (0, 90, 180, 270)
    dewarp: bool = True            # straighten curved text lines (pages not pressed flat)


def list_images(folder: Path) -> list[Path]:
    files = [p for p in Path(folder).iterdir() if p.suffix.lower() in IMAGE_EXTS]
    return sorted(files, key=lambda p: _natural_key(p.name))


def _natural_key(name: str):
    import re
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def load_image(path: Path) -> np.ndarray:
    """Load a photo as a BGR array with EXIF rotation applied."""
    if path.suffix.lower() in {".heic", ".heif"}:
        try:
            import pillow_heif  # type: ignore
            pillow_heif.register_heif_opener()
        except ImportError as e:
            raise RuntimeError("HEIC photos need: pip install pillow-heif") from e
    with Image.open(path) as f:
        img = ImageOps.exif_transpose(f).convert("RGB")
    return cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)


# ---------------------------------------------------------------- page outline

def _order_corners(pts: np.ndarray) -> np.ndarray:
    pts = pts.reshape(4, 2).astype(np.float32)
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).ravel()
    return np.array([pts[np.argmin(s)], pts[np.argmin(d)],
                     pts[np.argmax(s)], pts[np.argmax(d)]], dtype=np.float32)


def find_page_quad(img: np.ndarray) -> np.ndarray | None:
    """Return the 4 corners (tl, tr, br, bl) of the page in full-size pixel
    coordinates, or None if no clear page outline is found."""
    h, w = img.shape[:2]
    scale = 1000.0 / max(h, w)
    small = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    sh, sw = gray.shape
    area_img = sh * sw

    candidates = []
    # Paper is usually brighter than the table it lies on: try a brightness
    # threshold first, then edges as a fallback.
    _, th = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    th = cv2.morphologyEx(th, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    edges = cv2.Canny(gray, 40, 120)
    edges = cv2.dilate(edges, np.ones((5, 5), np.uint8), iterations=2)
    for mask in (th, edges):
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in sorted(contours, key=cv2.contourArea, reverse=True)[:5]:
            area = cv2.contourArea(c)
            if area < 0.25 * area_img:
                continue
            hull = cv2.convexHull(c)
            peri = cv2.arcLength(hull, True)
            for eps in (0.02, 0.03, 0.05):
                approx = cv2.approxPolyDP(hull, eps * peri, True)
                if len(approx) == 4:
                    candidates.append((area, approx))
                    break
            else:
                # Not a clean 4-gon: use the tightest rotated rectangle.
                box = cv2.boxPoints(cv2.minAreaRect(hull))
                candidates.append((area * 0.9, box.reshape(4, 1, 2)))
        if candidates:
            break
    if not candidates:
        return None
    _, best = max(candidates, key=lambda t: t[0])
    quad = _order_corners(best) / scale
    # If the "page" is basically the whole photo, the page fills the frame
    # (or the background is also white). Cropping would gain nothing.
    if cv2.contourArea(quad.reshape(4, 1, 2)) > 0.97 * h * w:
        return None
    return quad


def warp_to_quad(img: np.ndarray, quad: np.ndarray) -> np.ndarray:
    tl, tr, br, bl = quad
    width = int(max(np.linalg.norm(tr - tl), np.linalg.norm(br - bl)))
    height = int(max(np.linalg.norm(bl - tl), np.linalg.norm(br - tr)))
    dst = np.array([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]],
                   dtype=np.float32)
    m = cv2.getPerspectiveTransform(quad, dst)
    out = cv2.warpPerspective(img, m, (width, height), flags=cv2.INTER_CUBIC,
                              borderMode=cv2.BORDER_REPLICATE)
    # Trim a thin margin so no table edge survives along the border.
    t = max(2, int(0.004 * max(width, height)))
    return out[t:-t, t:-t]


# --------------------------------------------------------------------- spreads

def find_gutter(img: np.ndarray) -> int | None:
    """Find the x position of the fold between two pages, or None."""
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    col = cv2.GaussianBlur(gray, (0, 0), 5).mean(axis=0)
    lo, hi = int(0.4 * w), int(0.6 * w)
    band = col[lo:hi]
    x = int(np.argmin(band)) + lo
    # The fold is a shadow: noticeably darker than the page around it.
    if col[x] < 0.85 * np.median(col):
        return x
    return None


def split_spread(img: np.ndarray, mode: str) -> list[np.ndarray]:
    h, w = img.shape[:2]
    if mode == "no":
        return [img]
    landscape = w > 1.15 * h
    if mode == "auto" and not landscape:
        return [img]
    x = find_gutter(img) if landscape or mode == "yes" else None
    if x is None:
        if mode == "yes" or landscape:
            x = w // 2
        else:
            return [img]
    return [img[:, :x], img[:, x:]]


# ---------------------------------------------------------------------- deskew

def deskew(img: np.ndarray, max_angle: float = 5.0) -> np.ndarray:
    """Straighten text lines that are slightly tilted (projection profile)."""
    h, w = img.shape[:2]
    scale = 800.0 / max(h, w)
    small = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    gray = small if small.ndim == 2 else cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 25, 15)
    center = (ink.shape[1] / 2, ink.shape[0] / 2)

    def score(a: float) -> float:
        m = cv2.getRotationMatrix2D(center, a, 1.0)
        rot = cv2.warpAffine(ink, m, (ink.shape[1], ink.shape[0]))
        prof = rot.sum(axis=1, dtype=np.float64)
        return float(np.var(prof))

    angles = np.arange(-max_angle, max_angle + 0.01, 0.5)
    best = max(angles, key=score)
    fine = np.arange(best - 0.5, best + 0.51, 0.1)
    best = max(fine, key=score)
    if abs(best) < 0.15:
        return img
    m = cv2.getRotationMatrix2D((w / 2, h / 2), best, 1.0)
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


# ---------------------------------------------------------------------- dewarp

def _text_lines(gray):
    """Line-shaped blobs of text: (x samples, y samples) for each line."""
    h, w = gray.shape
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 31, 12)
    n, lab, st, _ = cv2.connectedComponentsWithStats(ink, 8)
    hs = st[1:, cv2.CC_STAT_HEIGHT]
    ws = st[1:, cv2.CC_STAT_WIDTH]
    area = st[1:, cv2.CC_STAT_AREA]
    small = (hs >= 5) & (hs <= h * 0.03) & (ws <= h * 0.05) & (area >= 12)
    if small.sum() < 50:
        return [], 0
    xh = float(np.median(hs[small]))
    keep = np.zeros(n, np.uint8); keep[1:][small] = 255
    chars = keep[lab]
    k = max(3, int(xh * 1.2))
    lines = cv2.morphologyEx(chars, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (k * 2 + 1, 1)))
    lines = cv2.morphologyEx(lines, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    n2, lab2, st2, _ = cv2.connectedComponentsWithStats(lines, 8)
    out = []
    step = max(4, int(xh))
    for i in range(1, n2):
        x, y, bw, bh, area = st2[i]
        if bw < 8 * xh or bh > 3.5 * xh or bh < 0.5 * xh:
            continue
        sub = (lab2[y:y + bh, x:x + bw] == i)
        cols = np.arange(0, bw, step)
        rows = np.arange(bh, dtype=np.float32)[:, None]
        cnt = sub[:, cols].sum(0)
        ok = cnt > 0
        if ok.sum() < 5:
            continue
        mid = (sub[:, cols] * rows).sum(0)[ok] / cnt[ok]
        out.append((x + cols[ok].astype(np.float32), y + mid.astype(np.float32)))
    return out, xh

def _basis(xn, yn):
    # Only terms that change with x: a shared, smooth bend of the text lines.
    return np.stack([xn, xn**2, xn**3, xn*yn, xn**2*yn, xn**3*yn, xn*yn**2, xn**2*yn**2, xn**3*yn**2], -1)

def dewarp(img: np.ndarray, work_width: int = 1600) -> np.ndarray:
    """Straighten text lines that bend because the page was not flat (curl near the
    spine, a wavy page). Fits one smooth vertical shift over the page from the
    lines of text and undoes it; pages with too little text are left as they are."""
    h, w = img.shape[:2]
    s = work_width / w
    small = cv2.resize(img, (work_width, int(h * s)), interpolation=cv2.INTER_AREA)
    gray = small if small.ndim == 2 else cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    sh, sw = gray.shape
    lines, xh = _text_lines(gray)
    if len(lines) < 6:
        return img
    nb = 9
    L = len(lines)
    A, b = [], []
    for i, (xs, ys) in enumerate(lines):
        xn, yn = xs / sw - 0.5, ys / sh - 0.5
        row = np.zeros((len(xs), nb + L), np.float32)
        row[:, :nb] = _basis(xn, yn)
        row[:, nb + i] = 1
        A.append(row); b.append(ys)
    A = np.vstack(A); b = np.concatenate(b)
    sel = np.ones(len(b), bool)
    for _ in range(3):
        As, bs = A[sel], b[sel]
        reg = np.zeros(A.shape[1]); reg[:nb] = 1e-5 * len(bs)
        coef = np.linalg.solve(As.T @ As + np.diag(reg), As.T @ bs)
        r = b - A @ coef
        sel = np.abs(r) < max(2.5 * r[sel].std(), 1.0)
    # how much straighter does it make the lines?
    before = np.concatenate([ys - ys.mean() for _, ys in lines])
    after = r
    gain = before[sel].std() / max(after[sel].std(), 1e-3)
    allx = np.concatenate([l[0] for l in lines]); ally = np.concatenate([l[1] for l in lines])
    yy, xx = np.mgrid[0:sh:8, 0:sw:8].astype(np.float32)
    xc = np.clip(xx, allx.min(), allx.max()); yc = np.clip(yy, ally.min(), ally.max())
    disp = _basis(xc / sw - 0.5, yc / sh - 0.5) @ coef[:nb]
    disp -= np.median(disp)
    disp = np.clip(disp, -0.04 * sh, 0.04 * sh)
    if gain < 1.3 or before[sel].std() < 0.25 * xh:
        return img  # already flat enough
    # full-size map: source y = y + d(x, y)
    disp_full = cv2.resize(disp, (w, h), interpolation=cv2.INTER_CUBIC) / s
    mx = np.tile(np.arange(w, dtype=np.float32), (h, 1))
    my = np.arange(h, dtype=np.float32)[:, None] + disp_full
    out = cv2.remap(img, mx, my.astype(np.float32), cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return out


# --------------------------------------------------------------------- enhance

def flatten_lighting(img: np.ndarray) -> np.ndarray:
    """Divide out the slowly varying light so paper becomes white and the
    shadow from curved pages or a phone fades. Colours of prints are kept."""
    # The light is modelled as a smooth surface fitted only to bare-paper
    # pixels, so large coloured illustrations and maps are not mistaken for
    # shadow and washed out.
    h, w = img.shape[:2]
    sw = 240
    sh = max(8, round(h * sw / w))
    small = cv2.resize(img, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
    gray = cv2.cvtColor(small.astype(np.uint8), cv2.COLOR_BGR2GRAY).astype(np.float32)
    sat = cv2.cvtColor(small.astype(np.uint8), cv2.COLOR_BGR2HSV)[:, :, 1]
    local_max = cv2.dilate(gray, np.ones((15, 15), np.uint8))
    paper = (gray >= 0.88 * local_max) & (sat < 70) & (gray > 60)
    paper = cv2.erode(paper.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)

    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    xn, yn = xx / sw - 0.5, yy / sh - 0.5
    basis = np.stack([np.ones_like(xn), xn, yn, xn * yn, xn ** 2, yn ** 2,
                      xn ** 2 * yn, xn * yn ** 2, xn ** 3, yn ** 3], axis=-1)
    if paper.mean() < 0.05:
        # Almost no bare paper (full-page artwork): only set the white point.
        bg_small = np.empty_like(small)
        bg_small[:] = np.percentile(small.reshape(-1, 3), 99, axis=0)
    else:
        bg_small = np.empty_like(small)
        sel = paper.copy()
        for ch in range(3):
            v = small[:, :, ch]
            s = sel.copy()
            for _ in range(3):  # refit, dropping outliers each time
                coef, *_ = np.linalg.lstsq(basis[s], v[s], rcond=None)
                fit = basis @ coef
                resid = v - fit
                s = sel & (np.abs(resid) < 2.5 * resid[s].std() + 1)
            bg_small[:, :, ch] = fit
    bg_small = np.clip(bg_small, 30, 255)
    bg = cv2.resize(bg_small, (w, h), interpolation=cv2.INTER_CUBIC)
    out = np.empty_like(img)
    for ch in range(3):  # per channel to keep memory low on big photos
        out[:, :, ch] = np.clip(img[:, :, ch].astype(np.float32) * (245.0 / bg[:, :, ch]), 0, 255)
    # Gentle contrast stretch so text is solid black and paper pure white.
    lo = float(np.percentile(cv2.cvtColor(out, cv2.COLOR_BGR2GRAY), 0.5))
    lut = np.clip((np.arange(256) - lo) * 255.0 / max(1.0, 240 - lo), 0, 255).astype(np.uint8)
    return cv2.LUT(out, lut)


def enhance(img: np.ndarray, mode: str) -> np.ndarray:
    if mode == "none":
        return img
    flat = flatten_lighting(img)
    if mode == "color":
        return flat
    gray = cv2.cvtColor(flat, cv2.COLOR_BGR2GRAY)
    if mode == "gray":
        return gray
    if mode == "bw":
        return cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                     cv2.THRESH_BINARY, 31, 15)
    raise ValueError(f"unknown enhance mode: {mode}")


# ------------------------------------------------------------------- pipeline

def prepare_photo(path: Path, opts: PrepOptions) -> list[np.ndarray]:
    img = load_image(path)
    if opts.rotate:
        rot = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180,
               270: cv2.ROTATE_90_COUNTERCLOCKWISE}[opts.rotate % 360]
        img = cv2.rotate(img, rot)
    if opts.crop:
        quad = find_page_quad(img)
        if quad is not None:
            img = warp_to_quad(img, quad)
    pages = split_spread(img, opts.split)
    return [enhance(dewarp(deskew(p)) if opts.dewarp else deskew(p), opts.enhance) for p in pages]


def prepared_pages(photo: Path, opts: PrepOptions, ext: str, cache_dir: Path) -> list[Path]:
    """The cleaned page image(s) of a photo, made once and kept by the photo's content. An unchanged
    photo gives exactly the same files next time (also after an update of the image libraries), so
    everything remembered about them, like Claude's reading, still fits."""
    key = hashlib.sha256(photo.read_bytes() + f"|{opts!r}|{ext}|{PREP_VERSION}".encode()).hexdigest()
    folder = Path(cache_dir) / key
    if not folder.exists():
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.mkdtemp(prefix="part-", dir=cache_dir))
        try:
            for k, img in enumerate(prepare_photo(photo, opts), 1):
                save_page(img, tmp / f"{k}{ext}", opts.page_width_mm)
            try:
                tmp.rename(folder)
            except OSError:
                if not folder.exists():  # else: the same photo is in the book twice and was just made
                    raise
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    os.utime(folder)
    return sorted(folder.iterdir())


def prune_prepared(cache_dir: Path, days: int = 120) -> None:
    """Drop cleaned pages no book has used for a while (they can be made again from the photo)."""
    old = time.time() - days * 86400
    for d in Path(cache_dir).iterdir() if Path(cache_dir).exists() else []:
        if d.stat().st_mtime < old:
            shutil.rmtree(d, ignore_errors=True)


def link_or_copy(src: Path, dst: Path) -> None:
    dst.unlink(missing_ok=True)
    try:
        os.link(src, dst)  # no extra disk space
    except OSError:
        shutil.copyfile(src, dst)


def save_page(img: np.ndarray, path: Path, page_width_mm: float) -> None:
    w = img.shape[1]
    dpi = max(72, round(w / (page_width_mm / 25.4)))
    if img.ndim == 2:
        pil = Image.fromarray(img)
    else:
        pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() in {".jpg", ".jpeg"}:
        pil.save(path, quality=90, dpi=(dpi, dpi))
    else:
        pil.save(path, dpi=(dpi, dpi))
