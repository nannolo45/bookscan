// The reader's own games against the repertoire: where they left it, and where an opponent played something it
// doesn't cover. Works on the games as splitPgn() of pgn.js returns them.
import { START, posKey, tryMove } from './parser.js';
import { isMine, reach } from './repertoire.js';

const DEEP = 40;        // half-moves looked at
const AHEAD = 6;        // this soon a game can come back into the repertoire by another move order

const known = v => v && !/^[?.\s-]*$/.test(v);
// Who is in the file, most games first: [[name, games]]
export function playersOf(games) {
  const n = new Map();
  for (const { tags } of games) for (const p of [tags.White, tags.Black]) if (known(p)) n.set(p, (n.get(p) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
}
// The moves played, without side lines: [{ san, before, fen }]
export function movesPlayed(tokens, max = DEEP) {
  const out = []; let depth = 0, fen = START;
  for (const t of tokens) {
    if (t.k === '(') depth++; else if (t.k === ')') depth--;
    if (t.k !== 'move' || depth) continue;
    const m = tryMove(fen, t.v.replace(/[!?]+$/, '')); if (!m) break;
    out.push({ san: m.san, before: fen, fen: m.fen }); fen = m.fen;
    if (out.length === max) break;
  }
  return out;
}
// -> { kind: 'left' the reader played another move · 'new' the opponent did · 'end' it was followed to its end, at: index of the move }
export function checkGame(rep, moves, inside = reach(rep)) {
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i], key = posKey(m.before), p = rep.pos[key];
    if (!p) return { kind: 'end', at: i };
    const mine = isMine(rep, m.before);
    if (mine ? !p.play || p.play === m.san : p.moves[m.san]) { if (mine && !p.play) return { kind: 'end', at: i }; continue; }
    let j = i; while (j < moves.length && j < i + AHEAD && !(inside.has(posKey(moves[j].fen)) && rep.pos[posKey(moves[j].fen)])) j++;
    if (j < moves.length && j < i + AHEAD) { i = j; continue; }
    return { kind: mine ? 'left' : 'new', at: i };
  }
  return { kind: 'end', at: moves.length };
}
// -> { name, games, kept: followed to the end, items: [{ kind, key, fen, sans, san, play?, n, last }] }, the most frequent first
export function checkGames(rep, games, name) {
  const inside = reach(rep), by = new Map(), side = rep.color === 'white' ? 'White' : 'Black';
  let n = 0, kept = 0;
  for (const { tags, moves } of games) {
    if (tags[side] !== name || tags.FEN) continue;
    const played = movesPlayed(moves); if (!played.length) continue;
    n++;
    const r = checkGame(rep, played, inside); if (r.kind === 'end') { kept++; continue; }
    const m = played[r.at], key = posKey(m.before), id = key + m.san, x = by.get(id);
    const last = `${known(tags.Date) ? tags.Date.replace(/\.\?\?/g, '') + ', ' : ''}${tags[side === 'White' ? 'Black' : 'White'] || '?'}`;
    if (x) { x.n++; x.last = last; } else by.set(id, { kind: r.kind, key, fen: m.before, sans: played.slice(0, r.at).map(y => y.san), san: m.san, ...(r.kind === 'left' && { play: rep.pos[key].play }), n: 1, last });
  }
  return { name, games: n, kept, items: [...by.values()].sort((a, b) => b.n - a.n || a.sans.length - b.sans.length) };
}
