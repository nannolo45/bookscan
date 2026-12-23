// The reader's own notes on a book. A note hangs on a move of the book and mixes words with variations, like the
// comments of the book itself. Kept with the book's training record (progress.notes):
//   { id, game, start, sans: the moves to the one it hangs on, color, at, parts: [words, line, words, line, …, words] }
//   a line is { from: the moves to where it starts, sans: its own moves }
// Everything is stored as moves, not as numbers of moves, so notes find their place again when the book is read anew.
// On the board, a move the reader tried has user: true. Once it is in a note it also has mine: true and entry: the note.
// The words that follow a line belong to its last move (n.own), the first ones to the move the note hangs on.
import { pathTo } from './parser.js';

export const COLORS = { green: 'Green', blue: 'Blue', yellow: 'Yellow', red: 'Red', purple: 'Purple' };

export const pathOf = n => pathTo(n).slice(1).map(x => x.san);
const starts = (long, short) => short.length <= long.length && short.every((s, i) => long[i] === s);
const same = (a, b) => a.length === b.length && starts(a, b);
export const whole = l => [...l.from, ...l.sans];
export const isLine = p => typeof p !== 'string';
export const tried = n => !!n?.user && !n.mine;
// The last move of the book on the way to n
export function bookMove(n) { while (n.user) n = n.parent; return n; }
const walk = (g, sans) => { let n = g.root; for (const s of sans) { n = n.kids.find(k => k.san === s); if (!n) return null; } return n; };

export function findGame(P, e) {
  const of = P.games.filter(g => g.startFen === e.start && g.title === e.game);
  if (of.length < 2) return of[0] || null;
  // games can share a name: the one that knows most of the moves
  const known = g => { let n = g.root, i = 0; while (n && i < e.sans.length) { n = n.kids.find(k => !k.user && k.san === e.sans[i]); if (n) i++; } return i; };
  return of.reduce((a, b) => known(b) > known(a) ? b : a);
}

// Words and lines in turn, words first and last, nothing empty in between, no line cut in two without a reason
export function tidyParts(parts) {
  const out = [''];
  for (const p of parts) {
    if (!isLine(p)) { const t = p.trim(); if (t) out.push([out.pop(), t].filter(Boolean).join('\n')); continue; }
    if (!p.sans.length) continue;
    const last = out.at(-2);
    if (last && !out.at(-1) && same(whole(last), p.from)) out.splice(-2, 2, { from: last.from, sans: [...last.sans, ...p.sans] }, '');
    else out.push(p, '');
  }
  return out;
}
export const isEmpty = e => !e.parts.some(p => isLine(p) || p.trim());

export function newNote(g, anchor, parts = [''], color = 'green') {
  return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), game: g.title, start: g.startFen, sans: pathOf(anchor), color, at: Date.now(), parts: tidyParts(parts) };
}
// The first version (0.1.72) kept { sans: also the reader's own moves, text }
function modern(P, e) {
  if (e.parts) return e;
  const g = findGame(P, e); if (!g) return e;
  let n = g.root, i = 0;
  while (i < e.sans.length) { const k = n.kids.find(x => !x.user && x.san === e.sans[i]); if (!k) break; n = k; i++; }
  const from = e.sans.slice(0, i), own = e.sans.slice(i);
  return { id: 'v1 ' + JSON.stringify([e.game, e.start, e.sans]), game: e.game, start: e.start, sans: from, color: 'green', at: e.at, parts: tidyParts(own.length ? [{ from, sans: own }, e.text || ''] : [e.text || '']) };
}
export const modernNotes = (P, list) => (list || []).map(e => modern(P, e));

// Takes all notes off the board's moves; what was only tried stays
export function liftNotes(P) {
  for (const g of P.games) {
    const clean = n => {
      n.own = undefined;
      n.kids = n.kids.filter(k => { if (!k.mine) { clean(k); return true; } const gone = x => { g.byId.delete(x.id); x.kids.forEach(gone); }; gone(k); return false; });
    };
    clean(g.root);
  }
}
// Puts the notes on the moves. add(g, parent, san) -> a new move of the reader's, or null if it is not legal
// -> [{ e, g, n: the move it hangs on, lines: { [part]: [its moves] } }] of those that found their place
export function placeNotes(P, list, add) {
  const out = [];
  const say = (n, t) => { if (t) n.own = [n.own, t].filter(Boolean).join('\n'); };
  for (const e of list) {
    const g = e.parts && findGame(P, e), n = g && walk(g, e.sans); if (!n || n.user) continue;
    const lines = {}; let at = n;
    e.parts.forEach((p, i) => {
      if (!isLine(p)) return say(at, p);
      let x = g.root; const all = whole(p), got = [];
      for (let j = 0; x && j < all.length; j++) { x = x.kids.find(k => k.san === all[j]) || add(g, x, all[j]); if (x?.user) { x.mine = true; x.entry ||= e; } if (x && j >= p.from.length) got.push(x); }
      lines[i] = got; at = got.at(-1) || n;
    });
    out.push({ e, g, n, lines });
  }
  return out;
}

export const put = (list, e) => isEmpty(e) ? list.filter(x => x.id !== e.id) : list.some(x => x.id === e.id) ? list.map(x => x.id === e.id ? e : x) : [...list, e];
// Forgets what was only tried in a game
export function forget(g) {
  const gone = x => { g.byId.delete(x.id); x.kids.forEach(gone); };
  const clean = n => { n.kids = n.kids.filter(k => { if (!tried(k)) { clean(k); return true; } gone(k); return false; }); };
  clean(g.root);
}

// A move played while a note is written -> { parts, at: the line it is in now }. before: the moves to the position it
// was played in, at: the part that is being written. It goes on with the line that ends there. In the middle of a line it
// starts a variation, which stands right after the move it replaces, as in a book.
export function playInto(parts, at, before, san) {
  const lines = parts.map((p, i) => [p, i]).filter(([p]) => isLine(p)), all = [...before, san];
  const there = lines.find(([p]) => before.length >= p.from.length && starts(whole(p), all));
  if (there) return { at: there[1], parts };
  const over = lines.find(([p]) => before.length >= p.from.length && whole(p).length > before.length && starts(whole(p), before));
  const fresh = { from: before, sans: [san] };
  if (!over) {
    const end = lines.find(([p]) => same(whole(p), before));
    if (end) return { at: end[1], parts: parts.map((p, j) => j === end[1] ? { from: p.from, sans: all.slice(p.from.length) } : p) };
    const k = isLine(parts[at] ?? '') ? at + 1 : Math.min(at, parts.length - 1);       // after the words
    return { at: k + 1, parts: [...parts.slice(0, k + 1), fresh, '', ...parts.slice(k + 1)] };
  }
  const [p, i] = over, cut = before.length - p.from.length + 1;
  if (cut < p.sans.length) parts = splitLine(parts, i, cut);
  // behind other variations on the same move
  const main = whole(parts[i]); let k = i + 1;
  while (parts[k + 1] && starts(whole(parts[k + 1]), before) && !starts(whole(parts[k + 1]), main)) k += 2;
  return { at: k + 1, parts: [...parts.slice(0, k + 1), fresh, '', ...parts.slice(k + 1)] };
}
// Room for words after the first `count` moves of line i
export function splitLine(parts, i, count) {
  const p = parts[i], head = { from: p.from, sans: p.sans.slice(0, count) };
  return [...parts.slice(0, i), head, '', { from: whole(head), sans: p.sans.slice(count) }, ...parts.slice(i + 1)];
}
// How deep each part is: a variation is one deeper than the line it leaves, and its words with it
export function depths(parts) {
  const out = [], variation = new Set();
  parts.forEach((p, i) => {
    if (!isLine(p)) return out.push(i ? out[i - 1] : 0);
    let d = 0;
    for (let j = i - 1; j > 0; j--) {
      const q = parts[j]; if (!isLine(q)) continue;
      if (same(whole(q), p.from)) { d = out[j]; break; }                                  // goes on
      if (p.from.length < q.from.length || !starts(whole(q), p.from)) continue;
      d = variation.has(j) && same(p.from, q.from) ? out[j] : out[j] + 1;                 // next to another one, or leaves q
      variation.add(i); break;
    }
    out.push(d);
  });
  return out;
}

// Notes of two devices together; of the same note, the one changed last
export function joinNotes(a = [], b = []) {
  const all = new Map(), key = e => e.id || 'v1 ' + JSON.stringify([e.game, e.start, e.sans]);
  for (const e of [...a, ...b]) { const old = all.get(key(e)); if (!old || e.at > old.at) all.set(key(e), e); }
  return [...all.values()];
}
