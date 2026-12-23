// The reader's own notes on a book: lines tried on the board and kept, and words on any move, theirs or the book's.
// Kept with the book's training record (progress.notes) as moves, not as numbers of moves, so they find their place
// again when the book is read anew: [{ game, start, sans: from the start of the game, text, at }]
// On the board, a move the reader tried has user: true, and mine: true once it is kept. A note is n.own.
import { pathTo } from './parser.js';

const path = n => pathTo(n).slice(1).map(x => x.san);
const starts = (long, short) => short.every((s, i) => long[i] === s);
const same = (a, b) => a.length === b.length && starts(a, b);
const isBook = n => !n.user;

export const tried = n => !!n?.user && !n.mine;
// The last move of the book on the way to n
export function bookMove(n) { while (n.user) n = n.parent; return n; }

export function findGame(P, e) {
  const fits = g => g.startFen === e.start && g.title === e.game;
  const of = P.games.filter(fits);
  if (of.length < 2) return of[0] || null;
  // games can share a name: the one that knows most of the moves
  const known = g => { let n = g.root, i = 0; while (n && i < e.sans.length) { n = n.kids.find(k => isBook(k) && k.san === e.sans[i]); if (n) i++; } return i; };
  return of.reduce((a, b) => known(b) > known(a) ? b : a);
}

// Puts the notes on the book's moves. add(parent, san) -> a new move of the reader's, or null if it is not legal
// -> [{ e, g, n }] of those that found their place
export function placeNotes(P, list, add) {
  const out = [];
  for (const e of list || []) {
    const g = findGame(P, e); if (!g) continue;
    let n = g.root;
    for (const san of e.sans) { n = n.kids.find(k => k.san === san) || add(g, n, san); if (!n) break; if (n.user) n.mine = true; }
    if (!n) continue;
    if (e.text) n.own = e.text;
    out.push({ e, g, n });
  }
  return out;
}

const entry = (g, n) => ({ game: g.title, start: g.startFen, sans: path(n), text: n.own || '', at: Date.now() });
const inGame = (g, e) => e.game === g.title && e.start === g.startFen;

// Keeps the line to n and on to its end
export function keep(list, g, n) {
  let end = n; while (end.kids.find(k => k.user)) end = end.kids.find(k => k.user);
  for (let x = end; x?.user; x = x.parent) x.mine = true;
  const sans = path(end);
  if (list.some(e => inGame(g, e) && starts(e.sans, sans))) return list;
  // a shorter line without words is part of this one
  return [...list.filter(e => e.text || !inGame(g, e) || !starts(sans, e.sans)), entry(g, end)];
}
export function write(list, g, n, text) {
  text = text.trim(); n.own = text || undefined;
  if (tried(n)) list = keep(list, g, n);
  const sans = path(n), rest = list.filter(e => !(inGame(g, e) && same(e.sans, sans)));
  if (text) return [...rest, { ...entry(g, n), at: list.find(e => inGame(g, e) && same(e.sans, sans))?.at || Date.now() }];
  // without words, the line itself stays kept
  return n.user && !rest.some(e => inGame(g, e) && starts(e.sans, sans)) ? [...rest, entry(g, n)] : rest;
}
// Takes away what the reader tried: a line that isn't kept from its first move, a kept one from this move on.
// -> { list, back: where the board goes }
export function drop(list, g, n) {
  if (tried(n)) while (tried(n.parent)) n = n.parent;
  const back = n.parent, sans = path(n);
  back.kids.splice(back.kids.indexOf(n), 1);
  const gone = x => { g.byId.delete(x.id); x.kids.forEach(gone); }; gone(n);
  if (!n.mine) return { list, back };
  list = list.filter(e => !(inGame(g, e) && starts(e.sans, sans)));
  if (back.mine && !list.some(e => inGame(g, e) && starts(e.sans, path(back)))) list = [...list, entry(g, back)];
  return { list, back };
}

// Notes of two devices together; words written later win
export function joinNotes(a = [], b = []) {
  const all = new Map(), key = e => JSON.stringify([e.game, e.start, e.sans]);
  for (const e of [...a, ...b]) { const old = all.get(key(e)); if (!old || (!old.text && e.text) || (e.text && e.at > old.at)) all.set(key(e), e); }
  return [...all.values()];
}
