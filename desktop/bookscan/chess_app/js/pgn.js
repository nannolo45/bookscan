// PGN files -> the same games and clickable text as a book.
// A PGN says exactly which move belongs to which line, so nothing is guessed here (compare parser.js).
import { Chess } from '../lib/chess.js';
import { START, mkNode, newGame, startIds, indexBook, mainline, NAG_TEXT } from './parser.js';

export const MAX_GAMES = 1000;      // a file with a whole database would take minutes to open
const RESULT = /^(?:1-0|0-1|1\/2-1\/2|½-½|\*)$/;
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
      g.tags[m[1]] = m[2].replace(/\\(["\\])/g, '$1').trim();
      continue;
    }
    let t = null;
    if (m[3] !== undefined || m[4] !== undefined) {
      // clock times, evaluations and coloured arrows are for programs, not for reading
      const c = (m[3] ?? m[4]).replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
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
function titleOf(tags, i) {
  const players = known(tags.White) || known(tags.Black) ? `${known(tags.White) ? tags.White : '?'} - ${known(tags.Black) ? tags.Black : '?'}` : '';
  const year = (tags.Date || '').match(/^\d{4}/)?.[0];
  const where = [known(tags.Event) && tags.Event, year].filter(Boolean).join(' ');
  return [players, where].filter(Boolean).join(', ') || `Game ${i + 1}`;
}

const number = n => { const p = n.ply - 1, k = Math.floor(p / 2) + 1; return p % 2 ? `${k}...` : `${k}.`; };

// -> { blocks, book, total }: blocks are what the reader shows, book is what parseBook() returns
export function readPgn(text, title = '') {
  startIds();
  const all = splitPgn(text);
  const blocks = [];
  const book = { games: [], links: [], unlinked: 0, linked: 0, chapters: [] };
  const block = b => { blocks.push({ bold: [], ...b }); book.links.push(b.links || []); delete blocks.at(-1).links; return blocks.length - 1; };

  all.slice(0, MAX_GAMES).forEach(({ tags, moves }, i) => {
    let start = START;
    if (tags.FEN) { try { start = new Chess(tags.FEN).fen(); } catch { start = null; } }
    const name = titleOf(tags, i);
    const head = block({ t: 'h2', text: name });
    book.chapters.push({ title: name, block: head });
    if (!start) { book.unlinked++; block({ t: 'p', text: 'The start position of this game is not valid, so it can\'t be shown.' }); return; }
    const g = newGame(book, start, name, title || name, { tags });
    if (start !== START) block({ t: 'diagram', text: 'Start position', fen: start });

    let n = g.root, lead = '', lost = false;      // lead: a comment before the first move of a line
    let out = '', links = [], force = true;
    const stack = [];
    const flush = () => {
      const s = out.length - out.trimStart().length, t = out.trim();
      if (t) { const bi = block({ t: 'p', text: t, links: links.map(l => ({ ...l, s: l.s - s, e: l.e - s })) }); for (const l of links) if (l.n) g.byRef.push([l.n, bi]); }
      out = ''; links = []; force = true;
    };
    g.byRef = [];
    for (const t of moves) {
      if (t.k === 'end') { g.result = t.v; out += ` ${t.v}`; break; }
      if (t.k === '(') {
        if (!stack.length) flush();
        stack.push({ n, lost }); out += out && !out.endsWith(' ') ? ' (' : '(';
        if (!lost && n.parent) n = n.parent;
        force = true; continue;
      }
      if (t.k === ')') {
        if (!stack.length) continue;
        out = out.trimEnd() + ') '; ({ n, lost } = stack.pop()); force = true; lead = '';
        if (!stack.length) flush();
        continue;
      }
      if (t.k === 'text') {
        out += t.v + ' '; force = true;
        if (lost) continue;
        const first = n === g.root || (stack.length && n === stack.at(-1).n.parent);
        if (first && n !== g.root) lead = t.v;                 // belongs to the move that follows
        else n.comment = (n.comment ? n.comment + ' ' : '') + t.v;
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
      if (!lost) { const c = new Chess(n.fen); try { mv = c.move(san); } catch { } if (mv) mv.fen = c.fen(); }
      if (!mv) {
        if (!lost) book.unlinked++;
        lost = true;                                            // the rest of this line can't be placed
        const s = out.length; out += t.v; links.push({ s, e: out.length, bad: true }); out += ' ';
        continue;
      }
      let c = n.kids.find(k => k.san === mv.san);
      if (!c) { c = mkNode(n, mv.san, mv.fen); c.main = !stack.length; n.kids.push(c); g.nodes.push(c); }
      c.ft = [mv.from, mv.to];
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
    if (mainline(g).length === 1 && !blocks.slice(head + 1).length) block({ t: 'p', text: 'No moves.' });
  });
  indexBook(book);
  return { blocks, book, total: all.length };
}
