// Opening repertoires, as data. What the reader plays is kept by position, not by line: two move orders that meet
// in the same position share one answer.
//
//   { id, name, color: 'white' | 'black', home, active, created, updated,
//     chapters?: { [name]: { label?, off? } },
//     games?: the last check of the reader's own games (games.js)
//     skip?: { [posKey]: 1 }                      gaps the reader does not want to fill
//     roots: [fen], pos: { [posKey]: { fen, play?, open?, moves: { [san]: { fen, nags, src: [{ book, title, game, note }], ev? } } } } }
//
// ev: what Stockfish says of the reader's move: { cp: after it, from their side, lost: winning chances lost in %, best, keep? }
//
// play: the move the reader plays, where it is their turn; the other moves there are alternatives.
// open: a move from another book that the reader still has to decide about.
// home: the main repertoire of its colour. active: the one being trained, which another one can be for a while.
import { START, posKey, mkNode, nextOf, pathTo, plyOfFen, gameToPgn, tryMove } from './parser.js';

const turnOf = fen => fen.split(' ')[1] === 'w' ? 'white' : 'black';
export const isMine = (rep, fen) => turnOf(fen) === rep.color;
const BAD = [2, 4, 6];      // ? ?? ?!: a book shows such a move to warn, not to recommend it
const NOTE = 1200;

export function newRep(name, color, id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)) {
  const now = Date.now();
  return { id, name, color, home: false, active: false, created: now, updated: now, roots: [START], pos: {} };
}

// ---------- main and secondary ones ----------
const same = (list, rep) => list.filter(r => r.color === rep.color);
export function setHome(list, rep) { for (const r of same(list, rep)) r.home = r.active = r === rep; }
export function setActive(list, rep) { for (const r of same(list, rep)) r.active = r === rep; }
// One main and one active repertoire per colour, whatever was deleted or imported. -> the ones that changed
export function tidyReps(list) {
  const changed = new Set();
  for (const color of ['white', 'black']) {
    const l = list.filter(r => r.color === color).sort((a, b) => a.created - b.created); if (!l.length) continue;
    const home = l.find(r => r.home) || l[0], active = l.find(r => r.active) || home;
    for (const r of l) for (const [k, on] of [['home', r === home], ['active', r === active]]) if (!!r[k] !== on) { r[k] = on; changed.add(r); }
  }
  return [...changed];
}

// ---------- what of a book goes in ----------
// The moves of a book as nodes of its game tree, each after the move before it. scope:
//   to: up to node n · line: on to the end of its line · tree: with every side line after it · games: these whole games
export function nodesOf(rep, scope, { n, games = [] }) {
  const out = [];
  const tree = p => {
    for (const k of [nextOf(p), ...p.kids.filter(k => k !== nextOf(p))]) {
      if (!k || (k.note && !p.note) || (isMine(rep, p.fen) && k.nags.some(x => BAD.includes(x)))) continue;
      out.push(k); tree(k);
    }
  };
  if (scope === 'games') { for (const g of games) tree(g.root); return out; }
  out.push(...pathTo(n).slice(1));
  if (scope === 'line') for (let x = nextOf(n); x; x = nextOf(x)) out.push(x);
  if (scope === 'tree') tree(n);
  return out;
}
const rootOf = n => { while (n.parent) n = n.parent; return n; };

// Adds them. src: { book, title, game(node) }. dry: only count.
// -> { added: new moves, conflicts: [posKey] where another move was played already }
export function addNodes(rep, nodes, src = {}, dry = false) {
  const conflicts = new Set(), before = new Set(Object.keys(rep.pos).filter(k => rep.pos[k].play)), fresh = new Set(), first = new Set();
  let added = 0;
  for (const n of nodes) {
    const p = n.parent, key = posKey(p.fen), at = rep.pos[key], mine = isMine(rep, p.fen);
    if (!at?.moves[n.san] && !fresh.has(key + n.san)) { fresh.add(key + n.san); added++; }
    // only the first move given here is this book's advice, the others are its side lines
    const advice = mine && !first.has(key); if (advice) first.add(key);
    const clash = advice && before.has(key) && at.play !== n.san && !at.moves[n.san];
    if (clash) conflicts.add(key);
    if (dry) continue;
    const pos = at || (rep.pos[key] = { fen: p.fen, moves: {} });
    const m = pos.moves[n.san] ||= { fen: n.fen, nags: [], src: [] };
    for (const x of n.nags) if (!m.nags.includes(x)) m.nags.push(x);
    if (src.title) {
      const s = { book: src.book, title: src.title, game: src.game?.(n) || '', note: (n.comment || '').trim().slice(0, NOTE) };
      const old = m.src.find(x => x.book === s.book && x.game === s.game);
      if (old) old.note ||= s.note; else if (m.src.length < 6) m.src.push(s);
    }
    if (mine && !pos.play) pos.play = n.san;
    if (clash) pos.open = n.san;
  }
  if (!dry && nodes.length) {
    for (const r of new Set(nodes.map(rootOf))) if (!rep.roots.some(f => posKey(f) === posKey(r.fen)) && !reach(rep).has(posKey(r.fen))) rep.roots.push(r.fen);
    rep.updated = Date.now();
  }
  return { added, conflicts: [...conflicts] };
}
// One move played on the board
export function addMove(rep, fen, san) {
  const m = tryMove(fen, san); if (!m) return null;
  const parent = { fen, parent: null };
  return addNodes(rep, [{ san: m.san, fen: m.fen, nags: [], comment: '', parent }]);
}
export function choose(rep, key, san) {
  const p = rep.pos[key]; if (!p?.moves[san]) return;
  p.play = san; delete p.open; rep.updated = Date.now();
}
// Takes a move out, with everything that can then no longer come up
export function removeMove(rep, key, san) {
  const p = rep.pos[key]; if (!p) return;
  delete p.moves[san];
  if (p.open === san) delete p.open;
  const left = Object.keys(p.moves);
  if (!left.length) delete rep.pos[key]; else if (p.play === san) { p.play = p.open || left[0]; delete p.open; }
  const keep = reach(rep, true);
  for (const k of Object.keys(rep.pos)) if (!keep.has(k)) delete rep.pos[k];
  rep.roots = rep.roots.filter(f => posKey(f) === posKey(START) || rep.pos[posKey(f)]);
  rep.updated = Date.now();
}

// ---------- looking through it ----------
const answers = (rep, p, all) => !p ? [] : all || !isMine(rep, p.fen) ? Object.keys(p.moves) : p.play ? [p.play] : [];
// The positions that can come up: all the opponent's moves, and the reader's own (all: the alternatives too)
export function reach(rep, all = false) {
  const seen = new Set(rep.roots.map(posKey)), todo = [...seen];
  while (todo.length) {
    const p = rep.pos[todo.pop()];
    for (const san of answers(rep, p, all)) { const k = posKey(p.moves[san].fen); if (!seen.has(k)) { seen.add(k); todo.push(k); } }
  }
  return seen;
}
// Positions where the reader is to move and has no answer yet, shortest line first: [{ key, fen, root, sans }]
export function gapsOf(rep) {
  const out = [], seen = new Set(), todo = rep.roots.map(r => ({ root: r, fen: r, sans: [] }));
  for (const x of todo) {
    const key = posKey(x.fen); if (seen.has(key)) continue; seen.add(key);
    const p = rep.pos[key];
    if (!p) { if (x.sans.length && isMine(rep, x.fen) && !rep.skip?.[key]) out.push({ key, ...x }); continue; }
    for (const san of answers(rep, p)) todo.push({ root: x.root, fen: p.moves[san].fen, sans: [...x.sans, san] });
  }
  return out;
}
export function skipGap(rep, key) { rep.skip = { ...rep.skip, [key]: 1 }; rep.updated = Date.now(); }

// ---------- Stockfish's opinion of the reader's moves ----------
const LOST = 10;        // from here on the move gets a warning
// Winning chances in %, from a score in centipawns. line: { cp, mate } from White's side
export const scoreFor = (rep, line) => (line.mate != null ? (line.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, line.cp))) * (rep.color === 'white' ? 1 : -1);
export const chances = cp => 100 / (1 + Math.exp(-.00368208 * cp));
export const lostBy = (best, cp) => Math.max(0, Math.round(chances(best) - chances(cp)));
// The reader's moves that come up and were not checked yet
export const unchecked = rep => [...reach(rep)].filter(k => { const p = rep.pos[k]; return p?.play && isMine(rep, p.fen) && !p.moves[p.play].ev; });
export const isWarning = m => !!m?.ev && m.ev.lost >= LOST && !m.ev.keep;
export const warningsOf = rep => [...reach(rep)].filter(k => { const p = rep.pos[k]; return p?.play && isMine(rep, p.fen) && isWarning(p.moves[p.play]); });

export const openKeys = rep => Object.keys(rep.pos).filter(k => rep.pos[k].open);
export function statsOf(rep) {
  let mine = 0; for (const k of reach(rep)) if (rep.pos[k] && isMine(rep, rep.pos[k].fen)) mine++;
  return { mine, open: openKeys(rep).length };
}
// Every line to its end: [{ root, sans, fen, joins }]. joins: it goes on in a position an earlier line went through
export function linesOf(rep) {
  const out = [], done = new Set();
  const go = (root, fen, sans) => {
    const key = posKey(fen), next = answers(rep, rep.pos[key]);
    if (!next.length || done.has(key)) { if (sans.length) out.push({ root, sans, fen, joins: next.length > 0 }); return; }
    done.add(key);
    for (const san of next) go(root, rep.pos[key].moves[san].fen, [...sans, san]);
  };
  for (const r of rep.roots) go(r, r, []);
  return out;
}
export function lineText(root, sans) {
  let p = plyOfFen(root);
  return sans.map((s, i) => { const n = Math.floor(p / 2) + 1, w = p++ % 2 === 0; return (w ? n + '.' : i ? '' : n + '...') + s; }).join(' ');
}

// ---------- to and from files ----------
// One game per starting position. The move the reader plays comes first, alternatives follow as side lines.
export function repToPgn(rep) {
  return rep.roots.filter(r => rep.pos[posKey(r)]).map((r, i) => {
    const root = mkNode(null, null, r), done = new Set(); root.ply = plyOfFen(r);
    const go = n => {
      const key = posKey(n.fen), p = rep.pos[key]; if (!p) return;
      if (done.has(key)) { n.comment = `${n.comment} Transposes to a line above.`.trim(); return; }
      done.add(key);
      const sans = Object.keys(p.moves).sort((a, b) => (b === p.play) - (a === p.play));
      for (const san of sans) {
        const m = p.moves[san], k = mkNode(n, san, m.fen, [...m.nags]);
        k.comment = m.src.map(s => s.note).filter(Boolean)[0] || '';
        n.kids.push(k); go(k);
      }
    };
    go(root);
    const tags = { Event: rep.name, White: rep.name, Black: i ? `Position ${i + 1}` : 'Repertoire', Orientation: rep.color };
    return gameToPgn({ title: rep.name, chapter: '', startFen: r, root, tags });
  }).join('\n');
}
// The same repertoire from another device: what either has is kept, and the one changed last decides between two moves
export function mergeRep(here, other) {
  if (!here) return other;
  const [a, b] = here.updated >= other.updated ? [here, other] : [other, here], out = structuredClone(a);
  for (const [k, p] of Object.entries(b.pos)) {
    const q = out.pos[k]; if (!q) { out.pos[k] = structuredClone(p); continue; }
    for (const [san, m] of Object.entries(p.moves)) q.moves[san] ||= structuredClone(m);
    q.play ||= p.play;
  }
  for (const r of b.roots) if (!out.roots.some(x => posKey(x) === posKey(r))) out.roots.push(r);
  if (a.games || b.games) out.games = a.games || b.games;
  if (a.skip || b.skip) out.skip = { ...b.skip, ...a.skip };
  if (a.chapters || b.chapters) out.chapters = { ...b.chapters, ...a.chapters };
  out.home = here.home; out.active = here.active;
  return out;
}
export function checkRep(r) {
  return !!r && typeof r.id === 'string' && typeof r.name === 'string' && /^(white|black)$/.test(r.color) && Array.isArray(r.roots) && !!r.pos && typeof r.pos === 'object'
    && Object.values(r.pos).every(p => typeof p?.fen === 'string' && p.moves && Object.values(p.moves).every(m => typeof m?.fen === 'string' && Array.isArray(m.nags) && Array.isArray(m.src)));
}
