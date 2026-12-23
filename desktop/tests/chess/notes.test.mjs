import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from '../../bookscan/chess_app/lib/chess.js';
import { readPgn } from '../../bookscan/chess_app/js/pgn.js';
import { gameToPgn, sideLines, bookLine } from '../../bookscan/chess_app/js/parser.js';
import * as N from '../../bookscan/chess_app/js/notes.js';

const PGN = '[White "A"]\n[Black "B"]\n\n1. e4 {Best. 1.d4 d5 is fine too.} e5 2. Nf3 (2. f4 exf4) Nc6 *';
let uid = 0;
const add = (g, parent, san) => {
  const c = new Chess(parent.fen); let m; try { m = c.move(san); } catch { return null; }
  const n = { id: 'u' + ++uid, parent, san: m.san, fen: c.fen(), ply: parent.ply + 1, nags: [], comment: '', kids: [], user: true, refs: [] };
  parent.kids.push(n); g.byId.set(n.id, n); return n;
};
const read = () => { const P = readPgn(PGN, 'x').book; return { P, g: P.games[0] }; };
const go = (g, ...sans) => sans.reduce((n, s) => n.kids.find(k => k.san === s) || add(g, n, s), g.root);
const moves = g => gameToPgn(g).split('\n\n')[1].replace(/\s+/g, ' ').trim();

test('a tried line is not in the PGN nor in training until it is kept, and comes back when the book is opened again', () => {
  const { g } = read(), plain = moves(read().g);
  const n = go(g, 'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6');
  assert.equal(moves(g), plain); assert.equal(bookLine(g.root).at(-1).san, 'Nc6');
  assert.equal(sideLines(g).length, 2);
  let list = N.keep([], g, n.parent);                       // kept to its end, also from a move before
  assert.deepEqual(list.map(e => e.sans.join(' ')), ['e4 e5 Nf3 Nc6 Bb5 a6']);
  list = N.write(list, g, n.parent, ' The Spanish ');
  const again = read(), placed = N.placeNotes(again.P, JSON.parse(JSON.stringify(list)), add);
  assert.equal(placed.length, 2); assert.equal(go(again.g, 'e4', 'e5', 'Nf3', 'Nc6', 'Bb5').own, 'The Spanish');
  assert.match(moves(again.g), /Nc6 3\. Bb5 \{The Spanish\} 3\.\.\. a6 \*$/);
  assert.equal(bookLine(again.g.root).at(-1).san, 'Nc6');   // guessing the moves still ends with the book
  assert.deepEqual(sideLines(again.g).map(b => bookLine(b).map(x => x.san).join(' ')).sort(), ['Bb5 a6', 'd4 d5', 'f4 exf4']);
});
test('discard and remove', () => {
  const { g } = read(), n = go(g, 'e4', 'c5', 'Nf3', 'd6');
  let r = N.drop([], g, n); assert.equal(r.back.san, 'e4'); assert.ok(!r.back.kids.some(k => k.san === 'c5'));
  const m = go(g, 'e4', 'c5', 'Nf3', 'd6'), list = N.keep([], g, m);
  r = N.drop(list, g, m); assert.equal(r.back.san, 'Nf3'); assert.deepEqual(r.list.map(e => e.sans.join(' ')), ['e4 c5 Nf3']);
  assert.deepEqual(N.drop(r.list, g, go(g, 'e4', 'c5')).list, []);
});
test('a note on a move of the book, and a line that hangs on a move from a comment', () => {
  const { g } = read(); let list = N.write([], g, go(g, 'e4', 'e5'), 'Solid');
  assert.match(moves(g), /e5 \{Solid\}/);
  list = N.write(list, g, go(g, 'e4', 'e5'), ''); assert.deepEqual(list, []);
  const d = g.root.kids.find(k => k.san === 'd4').kids[0]; assert.equal(d.san, 'd5');
  list = N.keep(list, g, add(g, d, 'c4'));
  assert.match(moves(g), /\(1\. d4 d5 2\. c4\)/);
  assert.doesNotThrow(() => readPgn(gameToPgn(g), 'y'));
});
test('joins the notes of two devices', () => {
  const e = (text, at, sans = ['e4']) => ({ game: 'x', start: 's', sans, text, at });
  assert.deepEqual(N.joinNotes([e('old', 1), e('', 5, ['d4'])], [e('new', 2), e('', 9)]).map(x => x.text), ['new', '']);
});
