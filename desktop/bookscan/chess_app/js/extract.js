// Turn an EPUB or PDF into a flat list of text blocks the parser understands.
// Block: { t: 'h1'|'h2'|'h3'|'p'|'img'|'diagram', text, bold: [[s,e]], page?, img?: Blob, fen? }
import { normalize } from './parser.js';

const FEN_RE = /\b((?:[pnbrqkPNBRQK1-8]{1,8}\/){7}[pnbrqkPNBRQK1-8]{1,8})(?:\s+([wb])(?:\s+([KQkq]{1,4}|-)(?:\s+([a-h][36]|-)(?:\s+(\d+)\s+(\d+))?)?)?)?/;

function validBoard(board) {
  const rows = board.split('/');
  if (rows.length !== 8) return false;
  for (const r of rows) { let n = 0; for (const c of r) n += /\d/.test(c) ? +c : 1; if (n !== 8) return false; }
  const K = (board.match(/K/g) || []).length, k = (board.match(/k/g) || []).length;
  return K === 1 && k === 1 && !/[pP]/.test(rows[0] + rows[7]);
}
export function fenInText(s) {
  const m = s.match(FEN_RE);
  if (!m || !validBoard(m[1])) return null;
  return [m[1], m[2] || 'w', m[3] || '-', m[4] || '-', m[5] || '0', m[6] || '1'].join(' ');
}

// push a block made of styled segments, normalising text while keeping bold ranges right
export function pushSegs(out, t, segs, custom, extra = {}) {
  let text = '', bold = [];
  for (const sg of segs) {
    const n = normalize(sg.text.replace(/\s+/g, ' '), custom);
    if (!n) continue;
    if (sg.bold && n.trim()) bold.push([text.length, text.length + n.length]);
    text += n;
  }
  const lead = text.length - text.trimStart().length;
  text = text.trim();
  if (!text) return;
  bold = bold.map(([s, e]) => [Math.max(0, s - lead), Math.min(text.length, e - lead)]).filter(([s, e]) => e > s);
  // merge touching bold ranges (spaces between bold words)
  const merged = [];
  for (const r of bold) { const l = merged[merged.length - 1]; if (l && /^\s*$/.test(text.slice(l[1], r[0]))) l[1] = r[1]; else merged.push(r); }
  const blk = { t, text, bold: merged, ...extra };
  out.push(blk);
  const fen = fenInText(text);
  if (fen) out.push({ t: 'diagram', text: 'Position given in the text (FEN)', fen, bold: [], ...extra });
}

// ---------------- EPUB ----------------
function resolve(base, rel) {
  if (/^[a-z]+:/i.test(rel)) return rel;
  const parts = base.split('/'); parts.pop();
  for (const p of decodeURIComponent(rel.split('#')[0]).split('/')) {
    if (p === '..') parts.pop(); else if (p !== '.' && p !== '') parts.push(p);
  }
  return parts.join('/');
}

export async function readEpub(file, { onProgress = () => {}, custom = {} } = {}) {
  const zip = await self.JSZip.loadAsync(file);
  const read = p => zip.file(p)?.async('text');
  const cont = await read('META-INF/container.xml');
  if (!cont) throw new Error('This EPUB has no container.xml');
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const opfPath = xml(cont).querySelector('rootfile')?.getAttribute('full-path');
  const opf = xml(await read(opfPath));
  const title = opf.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || file.name.replace(/\.epub$/i, '');
  const author = opf.getElementsByTagNameNS('*', 'creator')[0]?.textContent?.trim() || '';
  const manifest = {};
  for (const it of opf.querySelectorAll('manifest > item')) manifest[it.getAttribute('id')] = { href: resolve(opfPath, it.getAttribute('href')), type: it.getAttribute('media-type') };
  const spine = [...opf.querySelectorAll('spine > itemref')].map(i => manifest[i.getAttribute('idref')]).filter(Boolean);

  // classes the book's CSS makes bold
  const boldClasses = new Set();
  for (const m of Object.values(manifest)) {
    if (m.type !== 'text/css') continue;
    const css = (await read(m.href)) || '';
    for (const rule of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(rule[2])) for (const c of rule[1].matchAll(/\.([\w-]+)/g)) boldClasses.add(c[1]);
    }
  }
  const out = [];
  const BLOCK = /^(p|div|h[1-6]|li|blockquote|section|article|pre|table|tr|td|th|dd|dt|figure|figcaption|ul|ol|body|header|footer|aside|nav|center)$/;
  for (let si = 0; si < spine.length; si++) {
    onProgress(si / spine.length, `Reading section ${si + 1} of ${spine.length}`);
    const item = spine[si];
    const src = await read(item.href); if (!src) continue;
    let doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(src, 'text/html');
    const body = doc.body || doc.getElementsByTagName('body')[0]; if (!body) continue;
    let cur = null, tag = 'p';
    const flush = () => { if (cur) pushSegs(out, cur.t, cur.segs, custom, { sec: si }); cur = null; };
    const add = (text, bold) => { if (!cur) cur = { t: tag, segs: [] }; cur.segs.push({ text, bold }); };
    const isBold = el => { const n = el.localName; if (n === 'b' || n === 'strong') return true; const fw = el.getAttribute?.('style') || ''; if (/font-weight\s*:\s*(bold|[6-9]00)/.test(fw)) return true; for (const c of (el.getAttribute?.('class') || '').split(/\s+/)) if (boldClasses.has(c)) return true; return false; };
    const visit = async (node, bold) => {
      if (node.nodeType === 3) { add(node.data, bold); return; }
      if (node.nodeType !== 1) return;
      const n = node.localName.toLowerCase();
      if (/^(script|style|head|title|nav)$/.test(n) && n !== 'nav') return;
      if (n === 'br') { add(' ', bold); return; }
      if (n === 'img' || n === 'image') {
        const alt = (node.getAttribute('alt') || '').trim();
        const href = node.getAttribute('src') || node.getAttribute('href') || node.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
        const w = parseInt(node.getAttribute('width') || '0', 10), h = parseInt(node.getAttribute('height') || '0', 10);
        const inline = (alt && alt.length <= 2) || (w && w < 30) || (h && h < 30) || /figurine|piece|symbol|inline/i.test((node.getAttribute('class') || '') + href);
        if (inline) { add(alt, bold); return; }
        flush();
        const path = resolve(item.href, href);
        const f = zip.file(path);
        const blob = f ? new Blob([await f.async('uint8array')], { type: /\.png$/i.test(path) ? 'image/png' : /\.svg$/i.test(path) ? 'image/svg+xml' : /\.gif$/i.test(path) ? 'image/gif' : 'image/jpeg' }) : null;
        const fen = fenInText(alt + ' ' + (node.getAttribute('title') || ''));
        if (blob) out.push({ t: fen ? 'diagram' : 'img', text: alt, bold: [], img: blob, fen: fen || undefined, sec: si });
        return;
      }
      const block = BLOCK.test(n);
      const b = bold || isBold(node);
      if (block) {
        flush();
        const saved = tag;
        if (/^h[1-6]$/.test(n)) tag = 'h' + Math.min(3, +n[1]);
        else if (/chapter|title|heading/i.test(node.getAttribute('class') || '') && (node.textContent || '').length < 120 && n === 'p') tag = 'h2';
        for (const c of [...node.childNodes]) await visit(c, b);
        flush();
        tag = saved;
      } else for (const c of [...node.childNodes]) await visit(c, b);
    };
    await visit(body, false);
    flush();
  }
  return { title, author, blocks: out, kind: 'epub' };
}

// ---------------- PDF ----------------
// Diagram fonts (Marroquin "Alpha/Merida/Leipzig" family and many clones) encode a
// board as 8 lines of 8 glyphs: p n b r q k = white, o m v t w l = black,
// lowercase on light squares, uppercase on dark ones.
const WHITE = { p: 'P', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };
const BLACK = { o: 'p', m: 'n', v: 'b', t: 'r', w: 'q', l: 'k' };
export function decodeDiagramLines(lines) {
  const rows = lines.map(l => [...l.replace(/\s+$/, '')]);
  if (rows.length < 8) return null;
  for (let off = 0; off + 8 <= rows.length; off++) {
    const r8 = rows.slice(off, off + 8);
    const inner = r8.map(r => r.length >= 10 ? r.slice(1, 9) : r.length === 8 ? r : null);
    if (inner.some(x => !x)) continue;
    const fenRows = inner.map(r => {
      let s = '', e = 0;
      for (const ch of r) {
        const lc = ch.toLowerCase();
        const p = WHITE[lc] || BLACK[lc];
        if (p) { if (e) { s += e; e = 0; } s += p; } else e++;
      }
      return s + (e ? e : '');
    });
    const board = fenRows.join('/');
    if (validBoard(board)) return board + ' w - - 0 1';
  }
  return null;
}

export async function readPdf(file, { onProgress = () => {}, custom = {} } = {}) {
  const pdfjs = self.pdfjsLib;
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data: data.slice(), isEvalSupported: false }).promise;
  const meta = await pdf.getMetadata().catch(() => ({}));
  const title = meta?.info?.Title?.trim() || file.name.replace(/\.pdf$/i, '');
  const author = /^(anonymous|unknown)$/i.test(meta?.info?.Author || '') ? '' : (meta?.info?.Author || '');
  const out = [];
  const sizes = [];
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    onProgress((p - 1) / pdf.numPages, `Reading page ${p} of ${pdf.numPages}`);
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    let fontNames = {};
    try {
      await page.getOperatorList();
      for (const it of tc.items) if (it.fontName && !(it.fontName in fontNames)) {
        let nm = ''; try { nm = page.commonObjs.get(it.fontName)?.name || ''; } catch { }
        fontNames[it.fontName] = nm;
      }
    } catch { }
    const items = tc.items.filter(i => i.str !== undefined).map(i => ({
      s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || i.height || 10,
      bold: /bold|black|heavy|semibold|demi/i.test(fontNames[i.fontName] || ''),
      diag: /diagram|chess|alpha|merida|leipzig|cases|linares|marroquin|fritz|usc|kingdom|condal|magnetic|mayan|harlequin/i.test(fontNames[i.fontName] || '')
    })).filter(i => i.s.length);
    for (const i of items) if (i.s.trim()) sizes.push(Math.round(i.h * 2) / 2);
    pages.push({ p, items, W: vp.width, H: vp.height });
    page.cleanup();
  }
  sizes.sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)] || 10;

  for (const { p, items, W, H } of pages) {
    // group into lines
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    const half = W / 2;
    for (const it of items) {
      // same baseline, same side of the centre gutter (two-column pages)
      const l = lines.find(l => Math.abs(l.y - it.y) < Math.max(2, Math.min(l.h, it.h) * 0.45) && !(l.diag !== it.diag && it.s.trim())
        && !(l.x1 < half + 2 && it.x > half - 2 && it.x - l.x1 > Math.max(6, it.h * 0.8)));
      if (l) { l.items.push(it); l.h = Math.max(l.h, it.h); l.x1 = Math.max(l.x1, it.x + it.w); }
      else lines.push({ y: it.y, h: it.h, items: [it], diag: it.diag, x1: it.x + it.w });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      l.x0 = Math.min(...l.items.map(i => i.x)); l.x1 = Math.max(...l.items.map(i => i.x + i.w));
    }
    // two-column pages: read the left column, then the right one
    const mid = W / 2;
    const left = lines.filter(l => l.x1 < mid + W * 0.03), right = lines.filter(l => l.x0 > mid - W * 0.03);
    let ordered = lines;
    if (left.length > lines.length * 0.3 && right.length > lines.length * 0.3 && left.length + right.length >= lines.length * 0.85) {
      const rest = lines.filter(l => !left.includes(l) && !right.includes(l));
      ordered = [...rest.filter(l => l.y > Math.max(...left.map(x => x.y))), ...left, ...right, ...rest.filter(l => l.y <= Math.max(...left.map(x => x.y)))];
    }
    // drop running headers / page numbers
    ordered = ordered.filter(l => {
      const t = l.items.map(i => i.s).join('').trim();
      if (!t) return false;
      if ((l.y > H * 0.93 || l.y < H * 0.06) && (t.length < 60 && (/^\d+$/.test(t) || /^\d+\s|\s\d+$/.test(t)))) return false;
      return true;
    });
    // diagrams written in a chess font
    let i = 0;
    const lineText = l => { let s = '', lastEnd = null; for (const it of l.items) { if (lastEnd !== null && it.x - lastEnd > l.h * 0.25 && !/\s$/.test(s) && !/^\s/.test(it.s)) s += ' '; s += it.s; lastEnd = it.x + it.w; } return s; };
    const lefts = ordered.map(l => l.x0).sort((a, b) => a - b);
    const margin = lefts[Math.floor(lefts.length * 0.2)] || 0;
    let para = null, prev = null;
    const flush = () => { if (para) pushSegs(out, para.t, para.segs, custom, { page: p }); para = null; };
    while (i < ordered.length) {
      const l = ordered[i];
      // try a run of diagram-ish lines
      const isDiagLine = x => x && (x.diag || (lineText(x).replace(/\s/g, '').length >= 8 && lineText(x).replace(/\s/g, '').length <= 12 && !/[aeiu]{2}|\d\.\s?[A-Za-z]/.test(lineText(x)) && /^[^\s]{8,12}$/.test(lineText(x).trim())));
      if (isDiagLine(l)) {
        let j = i; const run = [];
        while (j < ordered.length && isDiagLine(ordered[j]) && run.length < 12) { run.push(lineText(ordered[j]).trim()); j++; }
        if (run.length >= 8) {
          const fen = decodeDiagramLines(run);
          if (fen) { flush(); out.push({ t: 'diagram', text: 'Diagram', fen, bold: [], page: p }); i = j; prev = null; continue; }
        }
      }
      const txt = lineText(l);
      const size = l.h;
      const isHead = size > body * 1.25 && txt.trim().length < 100;
      const t = isHead ? (size > body * 1.7 ? 'h1' : 'h2') : 'p';
      let newPara = !para || para.t !== t;
      if (!newPara && prev) {
        const gap = prev.y - l.y;
        if (gap > prev.h * 1.75 || gap < -prev.h) newPara = true;
        else if (l.x0 > margin + body * 0.8 && l.x0 - prev.x0 > body * 0.8) newPara = true; // indented first line
        else if (/[.!?:]["”’]?$/.test(lineText(prev).trim()) && lineText(prev).trim().length < (prev.x1 - prev.x0) / (body * 0.5) * 0.6) newPara = true;
      }
      if (newPara) { flush(); para = { t, segs: [] }; }
      else {
        // join lines; undo hyphenation of words
        const last = para.segs[para.segs.length - 1];
        if (last && /[a-z]{2}-$/.test(last.text) && /^[a-z]/.test(txt.trimStart())) last.text = last.text.slice(0, -1);
        else para.segs.push({ text: ' ', bold: false });
      }
      // keep bold per item
      let lastEnd = null;
      for (const it of l.items) {
        if (lastEnd !== null && it.x - lastEnd > l.h * 0.25) para.segs.push({ text: ' ', bold: false });
        para.segs.push({ text: it.s, bold: it.bold });
        lastEnd = it.x + it.w;
      }
      prev = l; i++;
    }
    flush();
  }
  return { title, author, blocks: out, kind: 'pdf', pdfData: data, pages: pdf.numPages };
}

// Characters that look like figurines from a custom font: they sit right before a square.
export function suspectFigurines(blocks) {
  const counts = {};
  for (const b of blocks) {
    if (!b.text) continue;
    for (const m of b.text.matchAll(/(?<=[\s.(\d])([^\sA-Za-z0-9.,;:()\-+!?=#'"“”’‘\/\[\]])x?[a-h][1-8]/gu)) counts[m[1]] = (counts[m[1]] || 0) + 1;
  }
  return Object.entries(counts).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 8);
}
