// Book text -> games (move trees with variations), linked back to the text.
// Input: blocks [{t:'h1'|'h2'|'h3'|'p'|'img'|'diagram', text, bold:[[s,e],...], fen?}]
// Output: { games, links (per block), stats }
import { Chess } from '../lib/chess.js';

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Piece letters used by books in different languages, in the order K Q R B N.
export const LANGS = {
  en: { name: 'English', p: 'KQRBN' },
  de: { name: 'German', p: 'KDTLS' },
  fr: { name: 'French', p: 'RDTFC' },
  es: { name: 'Spanish / Italian', p: 'RDTAC' },
  nl: { name: 'Dutch', p: 'KDTLP' }
};

const FIG = { '♔': 'K', '♚': 'K', '♕': 'Q', '♛': 'Q', '♖': 'R', '♜': 'R', '♗': 'B', '♝': 'B', '♘': 'N', '♞': 'N', '♙': '', '♟': '' };

// Clean a piece of book text so moves are easy to find. Keeps it readable.
export function normalize(s, custom = {}) {
  let out = '';
  for (const ch of s) {
    if (ch in custom) { out += custom[ch]; continue; }
    if (ch in FIG) { out += FIG[ch]; continue; }
    switch (ch) {
      case '\u00a0': case '\u2009': case '\u202f': case '\u2002': case '\u2003': out += ' '; break;
      case '\u2026': out += '...'; break;
      case '\u00d7': out += 'x'; break;
      case '\u2013': case '\u2014': case '\u2212': case '\u2010': case '\u2011': out += ch === '\u2014' ? '\u2014' : '-'; break;
      case '\u00ad': case '\u200b': case '\ufeff': break;
      default: out += ch;
    }
  }
  // figurine followed by a space ("♘ f3") -> "Nf3"
  out = out.replace(/\b([KQRBN]) (?=x?[a-h][1-8])/g, (m, p, i, str) => (i === 0 || /[\s(.\d]/.test(str[i - 1])) ? p : m);
  // castling written with zeros or spaced dashes
  out = out.replace(/\b0-0-0\b/g, 'O-O-O').replace(/\b0-0\b/g, 'O-O');
  return out;
}

// ---------- NAGs ----------
const NAG = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6, '□': 7, '=': 10, '∞': 13, '⩲': 14, '+=': 14, '⩱': 15, '=+': 15, '±': 16, '+/-': 16, '∓': 17, '-/+': 17, '+-': 18, '-+': 19, 'N': 146, '→': 40, '↑': 36, '⇆': 132, '△': 140, 'Δ': 140 };
export const NAG_TEXT = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!', 7: '□', 10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+−', 19: '−+', 36: '↑', 40: '→', 132: '⇆', 140: '△', 146: 'N' };

// ---------- Lexer ----------
function lexer(pieces) {
  const P = `[${pieces}KQRBN]`;
  const sq = '[a-h][1-8]';
  const promo = `(?:=?${P}|\\(${P}\\))?`;
  const san = [
    'O-O-O', 'O-O',
    `${P}${sq}[-x:]${sq}`,                 // long piece move Ng1-f3
    `${P}[a-h]?[1-8]?[x:]?${sq}`,          // Nf3 Nbd2 R1e2 Nxe5
    `[a-h][1-8][-x:]${sq}${promo}`,        // e2-e4
    `[a-h][x:]${sq}${promo}`,              // exd5
    `${sq}${promo}`                         // e4 e8=Q
  ].join('|');
  const ann = `(?:!!|\\?\\?|!\\?|\\?!|!|\\?)`;
  const ev = `(?:\\+-|-\\+|\\+\\/-|-\\/\\+|\\+=|=\\+|[±∓⩲⩱∞□→↑⇆△Δ]|=(?![A-Za-z]))`;
  const re = new RegExp(
    `(?<res>(?<![\\w-])(?:1-0|0-1|½-½|1\\/2-1\\/2)(?![\\w-]))` +
    `|(?<num>(?<![\\w.,/])\\d{1,3}(?:\\s?\\.\\s?\\.\\s?\\.|\\s?\\.\\.|\\.(?!\\d))?)` +
    `|(?<black>(?<![\\w.])\\.\\.\\.\\s?(?=${P}|[a-h]|O-O))` +
    `|(?<san>(?<![\\w\\-=/])(?:${san})(?:[+#†‡])?(?:${ann})?(?:[+#†‡])?(?![\\w]))` +
    `|(?<ev>(?<![\\w])${ev}(?![\\w]))` +
    `|(?<open>[(\\[])|(?<close>[)\\]])`, 'gu');
  return re;
}

function sanToEnglish(raw, pieces) {
  let s = raw.replace(/[+#†‡!?]+$/g, '').replace(/[+#†‡]/g, '');
  if (pieces !== 'KQRBN') {
    const map = {}; for (let i = 0; i < 5; i++) map[pieces[i]] = 'KQRBN'[i];
    s = s.replace(/^[^a-hO]/, c => map[c] || c).replace(/(=|\()([^)])\)?$/, (m, a, c) => '=' + (map[c] || c));
  }
  s = s.replace(/:/g, 'x').replace(/\(([QRBN])\)$/, '=$1').replace(/([a-h][1-8])([QRBN])$/, '$1=$2');
  // long algebraic: Ng1-f3 -> Ng1f3, e2-e4 -> e2e4
  s = s.replace(/([a-h][1-8])-([a-h][1-8])/, '$1$2');
  return s;
}

function annOf(raw) {
  const m = raw.match(/(!!|\?\?|!\?|\?!|!|\?)[+#†‡]?$/);
  return m ? [NAG[m[1]]] : [];
}

// Split one block of text into runs of moves.
export function tokenize(text, pieces = 'KQRBN') {
  const re = lexer(pieces);
  const toks = [];
  for (const m of text.matchAll(re)) {
    const g = m.groups; const s = m.index, e = s + m[0].length;
    if (g.res) toks.push({ k: 'res', s, e, v: m[0] });
    else if (g.num) toks.push({ k: 'num', s, e, n: parseInt(g.num, 10), black: /\.\s?\.|…/.test(g.num), dot: /\./.test(g.num) });
    else if (g.black) toks.push({ k: 'bl', s, e });
    else if (g.san) toks.push({ k: 'san', s, e, raw: m[0] });
    else if (g.ev) toks.push({ k: 'ev', s, e, v: m[0] });
    else if (g.open) toks.push({ k: 'open', s, e });
    else if (g.close) toks.push({ k: 'close', s, e });
  }
  // Build runs: a run starts at a move number directly followed by a move.
  const items = []; // runs and paren ops in order
  let run = null;
  const gapOk = (a, b) => /^[\s,;]*$/.test(text.slice(a, b)) && !/[,;]/.test(text.slice(a, b));
  const close = () => { if (run && run.moves.length) items.push(run); run = null; };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'open' || t.k === 'close') { close(); items.push({ k: t.k, s: t.s }); continue; }
    if (t.k === 'res') { if (run && gapOk(run.e, t.s)) { run.result = t.v; run.e = t.e; } close(); items.push({ k: 'res', s: t.s, v: t.v }); continue; }
    if (t.k === 'num') {
      const nx = toks[i + 1];
      const okNext = nx && (nx.k === 'san' || nx.k === 'bl') && /^\s{0,2}$/.test(text.slice(t.e, nx.s));
      if (!okNext || (!t.dot && !/^\s$/.test(text.slice(t.e, nx.s)))) { close(); continue; }
      const black = t.black || nx.k === 'bl';
      const ply = 2 * (t.n - 1) + (black ? 1 : 0);
      if (run && gapOk(run.e, t.s) && run.ply0 + run.moves.length === ply) { run.e = t.e; continue; }
      close();
      run = { k: 'run', s: t.s, e: t.e, ply0: ply, moves: [], num: t.n };
      continue;
    }
    if (t.k === 'bl') { if (run && gapOk(run.e, t.s)) run.e = t.e; else close(); continue; }
    if (t.k === 'san') {
      if (run && gapOk(run.e, t.s)) {
        run.moves.push({ raw: t.raw, san: sanToEnglish(t.raw, pieces), nags: annOf(t.raw), s: t.s, e: t.e });
        run.e = t.e;
      } else close();
      continue;
    }
    if (t.k === 'ev') {
      if (run && run.moves.length && /^\s*$/.test(text.slice(run.e, t.s))) {
        const n = NAG[t.v]; if (n) run.moves[run.moves.length - 1].nags.push(n);
        run.e = t.e;
      }
      continue;
    }
  }
  close();
  return items;
}

// ---------- Game trees ----------
let NID = 0;
export const startIds = () => { NID = 0; };
export function mkNode(parent, san, fen, nags = []) {
  return { id: ++NID, parent, san, fen, ply: parent ? parent.ply + 1 : 0, nags, comment: '', kids: [], main: false, refs: [] };
}
export function plyOfFen(fen) {
  const f = fen.split(' ');
  return 2 * ((parseInt(f[5], 10) || 1) - 1) + (f[1] === 'b' ? 1 : 0);
}
export function posKey(fen) { return fen.split(' ').slice(0, 4).join(' '); }

export function newGame(book, fen, title, chapter, extra = {}) {
  const root = mkNode(null, null, fen);
  root.ply = plyOfFen(fen);
  const g = { id: book.games.length, title: title || `Game ${book.games.length + 1}`, chapter, startFen: fen, root, nodes: [root], ...extra };
  book.games.push(g);
  return g;
}
// The next move of a line. Moves that only a comment talks about (note) never continue the game itself.
export const nextOf = n => n.kids.find(k => !k.note) || (n.note ? n.kids[0] : undefined);
// The book's own moves, without those the reader tried on the board; a line the reader kept goes on with its own.
// In a line from a comment every move is a note.
export const bookKids = n => { const own = n.kids.filter(k => !k.user || (n.mine && k.mine)), main = own.filter(k => !k.note); return main.length || !n.note ? main : own; };
export const bookNext = n => bookKids(n)[0];
export function bookLine(n) { const a = [n]; while ((n = bookNext(n))) a.push(n); return a; }
// Every line of a game that leaves another one, in the order of the book, then those the reader kept: [the move it starts with, ...]
export function sideLines(g) {
  const out = [], walk = n => {
    const next = bookNext(n);
    if (next) walk(next);
    for (const k of n.kids) if ((!k.user || k.mine) && k !== next) { out.push(k); walk(k); }
  };
  walk(g.root);
  const at = new Map(g.nodes.map((n, i) => [n, i]));
  const no = n => at.get(n) ?? g.nodes.length;
  return out.sort((a, b) => no(a) - no(b));
}
export function mainline(g) { const a = [g.root]; let n = g.root; while ((n = nextOf(n))) a.push(n); return a; }
export function pathTo(n) { const a = []; while (n) { a.unshift(n); n = n.parent; } return a; }

// One move from a position -> { san, fen, from, to }, or null. Finding legal moves is by far the slowest part of
// opening a book, and the same moves come up again when it is stored and shown, so the answers are kept.
const tried = new Map();
export function tryMove(fen, san) {
  const key = fen + '|' + san;
  let r = tried.get(key);
  if (r === undefined) {
    r = null;
    try { const c = new Chess(fen), m = c.move(san); r = { san: m.san, fen: c.fen(), from: m.from, to: m.to }; } catch { }
    if (tried.size > 60000) tried.clear();
    tried.set(key, r);
  }
  return r;
}

export function legalCount(node, moves) {
  const sans = [];
  let fen = node.fen;
  for (const m of moves) {
    const mv = tryMove(fen, m.san);
    if (!mv) break;
    sans.push(mv); fen = mv.fen;
  }
  return { k: sans.length, sans };
}

function addLine(g, parent, played, moves, mainStyled) {
  let n = parent;
  const out = [];
  for (let i = 0; i < played.length; i++) {
    const { san, fen } = played[i];
    let c = n.kids.find(k => k.san === san);
    if (!c) {
      c = mkNode(n, san, fen, [...new Set(moves[i].nags)]);
      c.main = !!mainStyled;
      if (mainStyled && n.kids.length && !n.kids[0].main) n.kids.unshift(c); else n.kids.push(c);
      g.nodes.push(c);
    } else {
      for (const x of moves[i].nags) if (!c.nags.includes(x)) c.nags.push(x);
      if (mainStyled && !c.main) {
        c.main = true;
        const idx = n.kids.indexOf(c);
        if (idx > 0 && !n.kids[0].main) { n.kids.splice(idx, 1); n.kids.unshift(c); }
      }
    }
    out.push(c);
    n = c;
  }
  return out;
}

const HEADER_RE = /^[A-Z\u00C0-\u017F][\w\u00C0-\u017F.'\- ]{1,40},?\s?(?:[A-Z]\.\s?)*\s*[-\u2014\u2013]\s*[A-Z\u00C0-\u017F][\w\u00C0-\u017F.'\- ]{1,40}/;
export function isGameHeader(text) {
  const t = text.trim();
  if (t.length > 160 || t.length < 5) return false;
  if (/^(game|partie|partita|partida|partij)\s+\d+/i.test(t)) return true;
  if (/^\(?\d+\)?\s/.test(t) && HEADER_RE.test(t.replace(/^\(?\d+\)?\s+/, ''))) return true;
  return HEADER_RE.test(t) && !/\d+\.\s?[KQRBNa-h]/.test(t);
}

// ---------- diagrams read from a photo can have a wrong square ----------
const spread = placement => placement.replace(/\d/g, d => '.'.repeat(+d)).replace(/\//g, '');
// The node of this game that the diagram shows, although it was read with one or two squares wrong.
// A position one legal move away differs by two squares or more as well: that is no misreading.
function nearNode(g, ctx, placement) {
  const want = spread(placement);
  let best = null;
  const path = new Set(ctx ? pathTo(ctx) : []);
  for (const n of g.nodes) {
    const have = spread(n.fen.split(' ')[0]);
    let d = 0; for (let i = 0; i < 64 && d < 3; i++) if (have[i] !== want[i]) d++;
    if (d > 2) continue;
    const near = d * 10 + (n === ctx ? 0 : path.has(n) ? 1 : 2);
    if (!best || near < best.near) best = { n, d, near };
  }
  if (!best || !best.n.parent) return null;
  if (best.d > 1) {
    for (const side of ['w', 'b']) {
      const f = best.n.fen.split(' '); f[1] = side; if (side !== best.n.fen.split(' ')[1]) f[3] = '-';
      try { for (const m of new Chess(f.join(' ')).moves({ verbose: true })) if (spread(m.after.split(' ')[0]) === want) return null; } catch { }
    }
  }
  return best.n;
}

// Exercise books print the diagrams first and the solutions pages later: a number joins them.
const labelOf = s => { const m = String(s || '').match(/(?<![\w.])(\d{1,4})\s*[).:\]]*\s*(?:[-–—]\s*)?$/); return m ? +m[1] : null; };

// Main entry point.
export function parseBook(blocks, opts = {}) {
  NID = 0;
  const pieces = (LANGS[opts.lang] || LANGS.en).p;
  const overrides = opts.overrides || {};
  const book = { games: [], links: [], unlinked: 0, linked: 0, chapters: [] };
  const hasBold = blocks.some(b => b.bold && b.bold.length && /\d\.\s?[KQRBNa-hO]/.test(b.bold.map(([s, e]) => b.text.slice(s, e)).join(' ')));
  let g = null, ctx = null, stack = [];
  let pending = { reset: true, fen: null, title: null };
  const waiting = [];           // diagrams whose moves haven't been found yet
  let chapter = opts.title || 'Book', lastTitle = null;

  const boldFrac = (b, s, e) => {
    if (!b.bold || !b.bold.length) return 0;
    let n = 0; for (const [a, z] of b.bold) n += Math.max(0, Math.min(z, e) - Math.max(a, s));
    return n / Math.max(1, e - s);
  };

  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    const links = []; book.links[bi] = links;
    const fenHere = overrides[bi] || b.fen;
    if (/^h[1-3]$/.test(b.t)) {
      if (b.t !== 'h3') { chapter = b.text.trim().slice(0, 120); book.chapters.push({ title: chapter, block: bi }); }
      lastTitle = b.text.trim().slice(0, 120);
      pending = { reset: true, fen: null, title: lastTitle };
      // "A) 7.Be3" or "1.e4 e5 2.f4": a heading can hold the moves of its line
      if (!tokenize(b.text, pieces).some(r => r.k === 'run')) continue;
    }
    if (b.t === 'img' || b.t === 'diagram') {
      if (fenHere) {
        // a diagram: either a position in the current game (anchor) or the start of a new one
        const key = posKey(fenHere.includes(' ') ? fenHere : fenHere + ' w - - 0 1').split(' ')[0];
        const exact = g && [...g.nodes].reverse().find(n => n.fen.split(' ')[0] === key);
        // the moves are better proof than a diagram read with a wrong square; a position set by hand is taken as it is
        const hit = exact || (g && !pending.reset && b.scanned && !overrides[bi] && nearNode(g, ctx, key));
        if (hit && !pending.reset) { ctx = hit; hit.diagram = bi; links.push({ s: 0, e: 0, g: g.id, n: hit.id, diagram: true, corrected: !exact }); }
        else pending = { reset: true, fen: fenHere, title: pending.title || lastTitle, diagramBlock: bi };
        if (!hit || pending.diagramBlock === bi) waiting.push({ block: bi, fen: fenHere, title: pending.title, label: labelOf(pending.title) });
      }
      continue;
    }
    const text = b.text || '';
    if (b.t === 'p' && isGameHeader(text)) {
      pending = { reset: true, fen: null, title: text.trim().slice(0, 120) };
      lastTitle = pending.title;
      // fall through: a header line may contain the first moves too
    }
    const items = tokenize(text, pieces);
    const before = blocks[bi - 1], shown = waiting[waiting.length - 1];
    if (shown && shown.block === bi - 1 && before?.t === 'diagram' && text.length < 60 && !items.some(r => r.k === 'run')) {
      const n = labelOf(text); // the number printed under the diagram
      if (n != null) { shown.label = n; shown.title = shown.title || text.trim(); }
    }
    const isLeadRun = (r) => /^[\s"'“(]*$/.test(text.slice(0, r.s)) || /[.:]\s*$/.test(text.slice(Math.max(0, r.s - 3), r.s)) && r.s < 2;
    let lastNode = null, cursor = 0;
    const commentTo = (node, s, e) => {
      if (!node) return;
      const t = text.slice(s, e).replace(/\s+/g, ' ').trim().replace(/^[,;:)\]]+\s*/, '').replace(/\s*[(\[]+$/, '');
      if (t.length > 1 && /[A-Za-z\u00C0-\u024F\u0400-\u04FF]/.test(t)) node.comment = (node.comment ? node.comment + ' ' : '') + t;
    };
    for (const it of items) {
      if (it.k === 'open') { stack.push(ctx); continue; }
      if (it.k === 'close') { if (stack.length) ctx = stack.pop(); continue; }
      if (it.k === 'res') { pending = { reset: true, fen: null, title: null }; continue; }
      const r = it;
      commentTo(lastNode, cursor, r.s);
      const mainStyled = hasBold ? boldFrac(b, r.s, r.e) > 0.5 : isLeadRun(r);
      let target = null, best = null;

      const tryNode = (node, bonus) => {
        if (!node || node.ply !== r.ply0) return;
        const lc = legalCount(node, r.moves);
        if (!lc.k) return;
        const score = lc.k * 10 + bonus;
        if (!best || score > best.score) best = { node, lc, score };
      };

      if (waiting.length && r.ply0 < 2) {
        const said = labelOf(text.slice(cursor, r.s).replace(/[*\s]+$/, ''));
        const label = said ?? (pending.reset && !pending.fen && !isGameHeader(pending.title || '') ? labelOf(pending.title) : null);
        const w = label != null && waiting.find(x => !x.used && x.label === label && x.block !== pending.diagramBlock
          && legalCount({ fen: `${x.fen.split(' ')[0]} ${r.ply0 ? 'b' : 'w'} ${x.fen.split(' ')[2] || '-'} - 0 1` }, r.moves).k === r.moves.length);
        if (w) pending = { reset: true, fen: w.fen, title: w.title, diagramBlock: w.block };
      }

      if (pending.reset && (pending.fen || r.ply0 === 0)) {
        // start a new game
        let fen = START;
        if (pending.fen) {
          const parts = pending.fen.trim().split(/\s+/);
          const side = r.ply0 % 2 ? 'b' : 'w';
          // books number solutions from move 1: follow the text's numbering and side to move
          fen = `${parts[0]} ${side} ${parts[2] || '-'} ${parts[3] || '-'} ${parts[4] || 0} ${Math.floor(r.ply0 / 2) + 1}`;
          try { new Chess(fen); } catch { fen = `${parts[0]} ${side} - - 0 ${Math.floor(r.ply0 / 2) + 1}`; }
        }
        let ok = true; try { new Chess(fen); } catch { ok = false; }
        if (ok) {
          const ng = { root: { fen, ply: plyOfFen(fen) } };
          const lc = legalCount(ng.root, r.moves);
          // moves that go on further from the game in hand belong there, not to the diagram
          const goesOn = pending.fen && g && ctx ? Math.max(0, ...[ctx, mainline(g).slice(-1)[0]].map(n => n.ply === r.ply0 ? legalCount(n, r.moves).k : 0)) : 0;
          if (lc.k && lc.k >= goesOn) {
            g = newGame(book, fen, pending.title || `${chapter}`, chapter, { fromDiagram: pending.diagramBlock ?? null });
            ctx = g.root; stack = [];
            for (const w of waiting) if (w.block === pending.diagramBlock) w.used = true;
            best = { node: g.root, lc, score: 99 };
            pending = { reset: false };
          }
        }
      }
      if (!best && g) {
        const path = ctx ? pathTo(ctx) : [g.root];
        const main = mainline(g);
        const tip = main[main.length - 1];
        if (mainStyled && tip.ply === r.ply0) tryNode(tip, 8);
        tryNode(ctx, 4);
        for (const n of path) tryNode(n, 3);
        for (const n of main) tryNode(n, 2);
        if (!best) for (let i = g.nodes.length - 1; i >= 0; i--) tryNode(g.nodes[i], 0);
        // other games (only for runs with 2+ moves, to avoid accidental matches)
        if (!best && r.moves.length >= 2) {
          for (let gi = book.games.length - 1; gi >= 0 && !best; gi--) {
            const og = book.games[gi]; if (og === g) continue;
            for (let i = og.nodes.length - 1; i >= 0; i--) tryNode(og.nodes[i], 0);
            if (best && best.lc.k >= 2) { g = og; } else best = null;
          }
        }
        if (best) pending.reset = false;
      }
      if (!best && g && ctx && ctx.ply === r.ply0 - 1) {
        // a threat ("threatening 7.Qxf7#"): legal if the other side could move twice
        const f = ctx.fen.split(' ');
        f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
        const lc = legalCount({ fen: f.join(' ') }, r.moves);
        if (lc.k) {
          r.moves.forEach((m, i) => links.push({ s: m.s, e: m.e, g: g.id, n: ctx.id, threat: lc.sans.slice(0, i + 1).map(x => [x.from, x.to]) }));
          lastNode = null; cursor = r.e;
          continue;
        }
      }
      if (!best) {
        book.unlinked++;
        links.push({ s: r.s, e: r.e, bad: true });
        lastNode = null; cursor = r.e;
        continue;
      }
      const ms = mainStyled || best.node === mainline(g).slice(-1)[0] && best.node.kids.length === 0 && !hasBold && isLeadRun(r);
      const nodes = addLine(g, best.node, best.lc.sans, r.moves, ms);
      nodes.forEach((n, i) => { links.push({ s: r.moves[i].s, e: r.moves[i].e, g: g.id, n: n.id }); n.refs.push(bi); });
      for (let i = nodes.length; i < r.moves.length; i++) links.push({ s: r.moves[i].s, e: r.moves[i].e, bad: true });
      book.linked += nodes.length;
      if (nodes.length < r.moves.length) book.unlinked++;
      lastNode = nodes[nodes.length - 1];
      ctx = lastNode;
      cursor = r.e;
      if (r.result) pending = { reset: true, fen: null, title: null };
    }
    commentTo(lastNode, cursor, text.length);
  }
  return indexBook(book);
}

// Look-up tables: which games reach a position, and each game's moves by id
export function indexBook(book) {
  book.index = new Map();
  for (const gg of book.games) for (const n of gg.nodes) {
    const k = posKey(n.fen); if (!book.index.has(k)) book.index.set(k, []);
    book.index.get(k).push([gg.id, n.id]);
  }
  for (const gg of book.games) gg.byId = new Map(gg.nodes.map(n => [n.id, n]));
  return book;
}

// ---------- Exercises ----------
export function makeExercises(book) {
  const ex = [];
  const line = (start, maxPly = 8) => { const a = []; let n = start; while (n && a.length < maxPly) { a.push(n); n = nextOf(n); } return a; };
  for (const g of book.games) {
    if (g.fromDiagram != null && /exerc|puzzle|test|quiz|solution|übung|aufgabe|ejercicio|esercizi/i.test(g.chapter + ' ' + g.title) && nextOf(g.root)) {
      ex.push({ kind: 'Book exercise', g: g.id, from: g.root.id, line: line(nextOf(g.root)).map(n => n.id), title: g.title });
    }
    for (const n of g.nodes) {
      if (!n.parent || n.note) continue;
      if (n.nags.includes(1) || n.nags.includes(3)) {
        ex.push({ kind: n.nags.includes(3) ? 'Brilliant move' : 'Strong move', g: g.id, from: n.parent.id, line: line(n).map(x => x.id), title: g.title });
      } else if ((n.nags.includes(2) || n.nags.includes(4)) && nextOf(n)) {
        ex.push({ kind: 'Punish the mistake', g: g.id, from: n.id, line: line(nextOf(n)).map(x => x.id), title: g.title });
      }
    }
  }
  // one exercise per position
  const seen = new Set();
  return ex.filter(e => { const k = e.g + ':' + e.from; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ---------- PGN export ----------
const esc = s => s.replace(/[{}]/g, '');
function moveNo(n, force) {
  const p = n.ply - 1; const num = Math.floor(p / 2) + 1;
  return p % 2 === 0 ? `${num}. ` : (force ? `${num}... ` : '');
}
// What goes into a PGN: not the moves the reader only tried, and the moves of a comment (they are in its words already)
// only where the reader kept a line of their own on them
const hasMine = n => n.kids.some(k => k.mine || hasMine(k));
const pgnKids = n => n.kids.filter(k => k.user ? k.mine : !k.note || n.note || hasMine(k));
const pgnNext = n => { const l = pgnKids(n); return l.find(k => !k.note && !k.user) || (n.note || n.user ? l[0] : l.find(k => k.user && !l.some(x => !x.user))); };
const words = n => [n.comment, n.own].filter(Boolean).join(' ');
function pgnLine(n, force, withComments) {
  let out = '';
  let cur = n; let f = force;
  while (cur) {
    out += moveNo(cur, f) + cur.san + cur.nags.map(x => ' $' + x).join('');
    f = false;
    if (withComments && words(cur)) { out += ` {${esc(words(cur))}}`; f = true; }
    const parent = cur.parent, sibs = parent ? pgnKids(parent).filter(k => k !== cur) : [];
    if (parent && pgnNext(parent) === cur) {
      for (const v of sibs) { out += ` (${pgnLine(v, true, withComments)})`; f = true; }
    }
    const next = pgnNext(cur);
    if (!next) { for (const v of pgnKids(cur)) out += ` (${pgnLine(v, true, withComments)})`; break; }
    out += ' ';
    cur = next;
  }
  return out;
}
export function gameToPgn(g, meta = {}, withComments = true) {
  const h = [['Event', meta.book || '?'], ['Site', '?'], ['Date', '????.??.??'], ['Round', '?'], ['White', '?'], ['Black', '?'], ['Result', '*'], ['Annotator', meta.book || '?']];
  const m = g.title.match(/^\s*(?:\(?\d+\)?\s+)?([^-–—]+?)\s*[-–—]\s*([^,(]+)/);
  if (m) { h[4][1] = m[1].trim(); h[5][1] = m[2].trim(); }
  if (g.tags) { // a game that came from a PGN keeps its own tags
    for (const x of h) if (g.tags[x[0]] !== undefined) x[1] = g.tags[x[0]];
    if (!g.tags.Annotator) h.pop();
    for (const [k, v] of Object.entries(g.tags)) if (!h.some(x => x[0] === k) && !/^(FEN|SetUp)$/.test(k)) h.push([k, v]);
  }
  if (g.result) h[6][1] = g.result;
  const tags = h.map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`);
  if (g.startFen !== START) tags.push(`[SetUp "1"]`, `[FEN "${g.startFen}"]`);
  if (!g.tags) tags.push(`[Chapter "${String(g.chapter).replace(/"/g, "'")}"]`);
  let body = '';
  const r = g.root, first = pgnNext(r) || pgnKids(r)[0];
  if (first) body = pgnLine(first, true, withComments);
  return tags.join('\n') + '\n\n' + wrap(`${withComments && words(r) ? `{${esc(words(r))}} ` : ''}${body} ${g.result || '*'}`.trim()) + '\n';
}
function wrap(s) { const w = []; let line = ''; for (const t of s.split(' ')) { if ((line + ' ' + t).length > 79) { w.push(line); line = t; } else line = line ? line + ' ' + t : t; } if (line) w.push(line); return w.join('\n'); }
export function bookToPgn(book, title) { return book.games.map(g => gameToPgn(g, { book: title })).join('\n'); }
