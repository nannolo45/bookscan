// PGN files -> the same games and clickable text as a book.
// A PGN says exactly which move belongs to which line, so nothing is guessed here (compare parser.js).
import { Chess } from '../lib/chess.js';
import { START, mkNode, newGame, startIds, indexBook, mainline, pathTo, tokenize, legalCount, tryMove, NAG_TEXT } from './parser.js';
import { layoutComment, commentKey, sameLength, fixEncoding } from './comments.js';

export const MAX_GAMES = 1000;      // a file with a whole database would take minutes to open
const RESULT = /^(?:1-0|0-1|1\/2-1\/2|½-½|\*)$/;
const NULL = /^(?:--|Z0|null)$/i;
const NAGS = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 };

export const looksLikePgn = text => /^\uFEFF?\s*(?:%.*\n\s*)*\[\w+\s+"/.test(text);

// Older chess programs save PGN in Windows' Western encoding
export function decodePgn(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// The file as [{ tags, moves: [token, ...] }]
export function splitPgn(text) {
  const games = [];
  let g = null;
  const re = /^%.*$|^[ \t]*\[(\w+)\s+"((?:[^"\\\n]|\\.)*)"\s*\]|\{([^}]*)\}?|;([^\n]*)|\$(\d+)|([()])|(1-0|0-1|1\/2-1\/2|½-½|\*)(?=[\s\]{(]|$)|\d+\s*\.(?:[ .…]*\.|…)?|([^\s(){};$]+)/gm;
  for (const m of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').matchAll(re)) {
    if (m[1]) {
      if (!g || g.moves.length) games.push(g = { tags: {}, moves: [] });
      g.tags[m[1]] = fixEncoding(m[2].replace(/\\(["\\])/g, '$1').trim());
      continue;
    }
    let t = null;
    if (m[3] !== undefined || m[4] !== undefined) {
      // clock times, evaluations and coloured arrows are for programs, not for reading
      const c = fixEncoding(m[3] ?? m[4]).replace(/\[%[^\]]*\]/g, '').trim();
      if (c) t = { k: 'text', v: c };
    } else if (m[5]) t = { k: 'nag', v: +m[5] };
    else if (m[6]) t = { k: m[6] };
    else if (m[7]) t = { k: 'end', v: m[7] };
    else if (m[8]) t = { k: 'move', v: m[8] };
    if (!t) continue;
    if (!g || g.moves.at(-1)?.k === 'end') games.push(g = { tags: {}, moves: [] });
    g.moves.push(t);
  }
  return games;
}

const known = v => v && !/^[?.\s-]*$/.test(v);
// A book saved as PGN, a title in each game's White: "Position 1.1 - ?". Long ones run on in Black.
const isPages = all => all.length > 3 && new Set(all.map(x => x.tags.Event)).size === 1 && all.filter(x => known(x.tags.White) && !known(x.tags.Black)).length > all.length / 2;
function pageTitle(tags, i) {
  const { White: a, Black: b } = tags;
  if (!known(a)) return known(b) ? b : `Page ${i + 1}`;
  return !known(b) ? a : /^\p{Ll}/u.test(b) ? `${a} ${b}` : `${a} - ${b}`;
}
function titleOf(tags, i) {
  const players = known(tags.White) || known(tags.Black) ? `${known(tags.White) ? tags.White : '?'} - ${known(tags.Black) ? tags.Black : '?'}`.replace(/ - \?$/, '') : '';
  const year = (tags.Date || '').match(/^\d{4}/)?.[0];
  const where = [known(tags.Event) && tags.Event, year].filter(Boolean).join(' ');
  return [players, where].filter(Boolean).join(', ') || `Game ${i + 1}`;
}

const number = n => { const p = n.ply - 1, k = Math.floor(p / 2) + 1; return p % 2 ? `${k}...` : `${k}.`; };

// A side that passes: ChessBase and Chessable write "--" or "Z0". Needs the other side not to be in check.
function pass(fen) {
  if (new Chess(fen).inCheck()) return null;
  const f = fen.split(' ');
  if (f[1] === 'b') f[5] = String(+f[5] + 1);
  f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-';
  try { return new Chess(f.join(' ')).fen(); } catch { return null; }
}

// Moves inside a comment ("If 5.Nxe5?, then 5...Nxe5"): they are tried after the move the comment stands at,
// instead of it, and further back, and become lines of their own (note) that the game itself ignores.
function linkComment(book, g, bi, text, at) {
  const links = book.links[bi], stack = [];
  let ctx = at.ctx || at.n;
  for (const r of tokenize(text)) {
    if (r.k === 'open') { stack.push(ctx); continue; }
    if (r.k === 'close') { if (stack.length) ctx = stack.pop(); continue; }
    if (r.k !== 'run') continue;
    let best = null;
    const attempt = (n, bonus, shift = 0) => {
      if (n.ply + shift !== r.ply0) return;
      const lc = legalCount(n, r.moves), score = lc.k * 10 + bonus;
      if (lc.k && (!best || score > best.score)) best = { n, lc, score };
    };
    attempt(ctx, 6);
    for (const n of pathTo(ctx)) attempt(n, 4);
    for (const n of pathTo(at.n)) attempt(n, 4);
    const all = () => best?.lc.k === r.moves.length;
    if (!all()) for (const n of g.nodes) attempt(n, n.note ? 0 : 1);
    // an excerpt that starts at move 1 while its comments count as in the whole game ("26...Nh4+ is stronger")
    if (!best && g.root.ply < 2 && g.startFen !== START) {
      for (const n of [ctx, at.n, at.n.parent]) {
        const shift = n ? r.ply0 - n.ply : 0;
        if (all() || shift < 2 || shift % 2 || (g.shift && g.shift !== shift)) continue;
        attempt(n, 0, shift); if (!all()) best = null; else g.shift = shift;
      }
    }
    if (!best) {
      // "threatening 7.Qxf7#": legal if the other side could move twice
      const near = [ctx, at.n].find(n => n.ply === r.ply0 - 1), f = near?.fen.split(' ');
      if (f) { f[1] = f[1] === 'w' ? 'b' : 'w'; f[3] = '-'; }
      const lc = f && legalCount({ fen: f.join(' ') }, r.moves);
      r.moves.forEach((m, i) => links.push(lc?.k ? { s: m.s, e: m.e, g: g.id, n: near.id, threat: lc.sans.slice(0, i + 1).map(x => [x.from, x.to]) } : { s: m.s, e: m.e, bad: true }));
      if (!lc?.k) book.unlinked++;
      continue;
    }
    let n = best.n;
    r.moves.forEach((m, i) => {
      const mv = best.lc.sans[i];
      if (!mv) { links.push({ s: m.s, e: m.e, bad: true }); return; }
      let c = n.kids.find(k => k.san === mv.san);
      if (!c) { c = mkNode(n, mv.san, mv.fen, [...new Set(m.nags)]); c.note = true; c.ft = [mv.from, mv.to]; n.kids.push(c); g.nodes.push(c); }
      if (!c.refs.includes(bi)) c.refs.push(bi);
      links.push({ s: m.s, e: m.e, g: g.id, n: c.id }); book.linked++; n = c;
    });
    if (best.lc.k < r.moves.length) book.unlinked++;
    ctx = n;
  }
  at.ctx = ctx;
}

// An online course saved as PGN: White holds the chapter and Black the title of each page
const isCourse = all => all.length > 3 && all.filter(x => (x.tags.Result || '*') === '*' && !known(x.tags.Date) && known(x.tags.White) && known(x.tags.Black)).length > all.length * .9
  && new Set(all.map(x => x.tags.White)).size <= all.length / 2;

// -> { blocks, book, total }: blocks are what the reader shows, book is what parseBook() returns.
// tidy: { [commentKey(comment)]: text rewritten by Claude }. collect: also return the comments, for tidying.
export function readPgn(text, title = '', { tidy = {}, collect = false } = {}) {
  startIds();
  const all = splitPgn(text), course = isCourse(all), pages = !course && isPages(all), comments = [];
  const blocks = [], later = [];      // later: comments whose moves are placed once every game is there
  const book = { games: [], links: [], unlinked: 0, linked: 0, chapters: [], course };
  const block = ({ links = [], ...b }) => { blocks.push({ bold: [], ...b }); book.links.push(links); return blocks.length - 1; };
  let chapter = null;

  all.slice(0, MAX_GAMES).forEach(({ tags, moves }, i) => {
    let start = START;
    if (tags.FEN) { try { start = new Chess(tags.FEN).fen(); } catch { start = null; } }
    const name = course ? tags.Black : pages ? pageTitle(tags, i) : titleOf(tags, i);
    if (course && tags.White !== chapter) { chapter = tags.White; book.chapters.push({ title: chapter, block: block({ t: 'h1', text: chapter }) }); }
    const head = course && name === chapter ? blocks.length - 1 : block({ t: course ? 'h3' : 'h2', text: name });
    if (!course) book.chapters.push({ title: name, block: head });
    if (!start) { book.unlinked++; block({ t: 'p', text: 'The start position of this game is not valid, so it can\'t be shown.' }); return; }
    const g = newGame(book, start, name, course ? chapter : title || name, { tags });
    g.head = head;
    if (start !== START) g.fromDiagram = block({ t: 'diagram', text: 'Start position', fen: start, links: [{ s: 0, e: 0, g: g.id, n: g.root.id, diagram: true }] });

    let n = g.root, lead = '', lost = false;      // lead: a comment before the first move of a line
    let out = '', links = [], notes = [], force = true;
    const stack = [];
    const flush = () => {
      const s = out.length - out.trimStart().length, t = out.trim();
      if (t) {
        const bi = block({ t: 'p', cls: stack.length || t[0] === '(' ? 'var' : 'line', text: t, links: links.map(l => ({ ...l, s: l.s - s, e: l.e - s })) });
        for (const l of links) if (l.n) g.byRef.push([l.n, bi]);
        for (const c of notes) later.push({ g, bi, from: c.s - s, to: c.e - s, at: c.at });
      }
      out = ''; links = []; notes = []; force = true;
    };
    g.byRef = [];
    if (moves.every(t => t.k !== 'move' || NULL.test(t.v))) moves = moves.filter(t => t.k === 'text');   // a page of text only: "1. -- *"
    for (const t of moves) {
      if (t.k === 'end') { g.result = t.v; if (t.v !== '*') out += ` ${t.v}`; break; }
      if (t.k === '(') {
        if (!stack.length) flush();
        stack.push({ n, lost }); out += out && !out.endsWith(' ') ? ' (' : '(';
        if (!lost && n.parent) n = n.parent;
        force = true; continue;
      }
      if (t.k === ')') {
        if (!stack.length) continue;
        out = out.trimEnd() + ') ';
        if (stack.length === 1) flush();
        ({ n, lost } = stack.pop()); force = true; lead = '';
        continue;
      }
      if (t.k === 'text') {
        const key = commentKey(t.v), parts = layoutComment(tidy[key] ?? t.v), plain = parts.map(p => p.text).join(' ');
        if (!parts.length) continue;
        if (collect && t.v.length > 30 && /[a-z]{3}/i.test(t.v)) comments.push({ key, text: t.v, after: n.parent ? number(n) + n.san : '', fen: n.fen });
        const at = { n };
        const hasMoves = tokenize(sameLength(plain)).some(r => r.k === 'run');
        if (stack.length || (n.parent && parts.length === 1 && !parts[0].cls && parts[0].t === 'p' && plain.length < 25 && !hasMoves)) {
          const s = out.length; out += plain;
          if (!lost) notes.push({ s, e: out.length, at });
          out += ' ';
        } else {
          flush();
          parts.forEach((p, k) => {
            if (k === 0 && p.t === 'h3' && [name, chapter].some(x => x && p.text.endsWith(x))) { if (course && p.text !== name && head === blocks.length - 1) blocks[head].text = p.text; return; }
            const bi = block(p);
            if (!lost) later.push({ g, bi, from: 0, to: p.text.length, at });
          });
        }
        force = true;
        if (lost) continue;
        const first = n === g.root || (stack.length && n === stack.at(-1).n.parent);
        if (first && n !== g.root) lead = plain;                 // belongs to the move that follows
        else n.comment = (n.comment ? n.comment + ' ' : '') + plain;
        continue;
      }
      if (t.k === 'nag') {
        if (lost || !n.parent || n.nags.includes(t.v)) continue;
        n.nags.push(t.v);
        const l = links.at(-1), sign = NAG_TEXT[t.v];             // $6 is printed as ?! after its move
        if (sign && l?.n === n.id && l.e === out.trimEnd().length) { out = out.trimEnd() + sign + ' '; l.e = out.length - 1; }
        continue;
      }
      // a move
      const mark = t.v.match(/[!?]+$/)?.[0] || '';
      const san = t.v.slice(0, t.v.length - mark.length).replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O').replace(/e\.?p\.?$/, '');
      if (!san) { if (!lost && NAGS[mark] && n.parent) n.nags.push(NAGS[mark]); continue; }
      let mv = null;
      if (!lost && NULL.test(san)) { const fen = pass(n.fen); if (fen) mv = { san: '--', fen }; }
      else if (!lost) mv = tryMove(n.fen, san);
      if (!mv) {
        if (!lost) book.unlinked++;
        lost = true;                                            // the rest of this line can't be placed
        const s = out.length; out += t.v; links.push({ s, e: out.length, bad: true }); out += ' ';
        continue;
      }
      let c = n.kids.find(k => k.san === mv.san);
      if (!c) { c = mkNode(n, mv.san, mv.fen); c.main = !stack.length; n.kids.push(c); g.nodes.push(c); }
      c.ft = mv.from ? [mv.from, mv.to] : [];
      if (NAGS[mark] && !c.nags.includes(NAGS[mark])) c.nags.push(NAGS[mark]);
      if (lead) { c.comment = lead; lead = ''; }
      if (force || c.ply % 2) out += number(c);
      const s = out.length; out += mv.san + mark;
      links.push({ s, e: out.length, g: g.id, n: c.id }); out += ' ';
      book.linked++; force = false; n = c;
    }
    flush();
    const by = new Map(g.nodes.map(x => [x.id, x]));
    for (const [id, bi] of g.byRef) by.get(id).refs.push(bi);
    delete g.byRef;
    if (mainline(g).length === 1 && blocks.length - 1 === head) block({ t: 'p', text: 'No moves.' });
  });
  for (const { g, bi, from, to, at } of later) {
    // blanks keep every position in the text where it was
    const t = blocks[bi].text;
    linkComment(book, g, bi, ' '.repeat(from) + sameLength(t.slice(from, to)), at);
  }
  indexBook(book);
  return { blocks, book, total: all.length, ...(collect ? { comments } : {}) };
}
