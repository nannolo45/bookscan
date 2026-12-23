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

const placed = (P, list) => { list = N.modernNotes(P, JSON.parse(JSON.stringify(list))); N.liftNotes(P); return N.placeNotes(P, list, add); };

const record = (from, ...sans) => { let parts = [''], at = 0; const here = [...from]; for (const x of sans) { ({ parts, at } = N.playInto(parts, at, [...here], x)); here.push(x); } return parts; };

test('a tried line is nowhere until it is in a note, and the note comes back when the book is opened again', () => {
  const { P, g } = read(), plain = moves(read().g); go(g, 'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6');
  assert.equal(moves(g), plain); assert.equal(bookLine(g.root).at(-1).san, 'Nc6'); assert.equal(sideLines(g).length, 2);
  N.forget(g); const end = go(g, 'e4', 'e5', 'Nf3', 'Nc6'); assert.equal(end.kids.length, 0);
  const list = [N.newNote(g, end, record(['e4', 'e5', 'Nf3', 'Nc6'], 'Bb5', 'a6'))];
  assert.deepEqual(list[0].parts, ['', { from: ['e4', 'e5', 'Nf3', 'Nc6'], sans: ['Bb5', 'a6'] }, '']);
  placed(P, list); N.forget(g); assert.ok(end.kids[0].mine);
  const again = read(); placed(again.P, list);
  assert.match(moves(again.g), /Nc6 3\. Bb5 a6 \*$/);
  assert.equal(bookLine(again.g.root).at(-1).san, 'Nc6');   // guessing the moves still ends with the book
  assert.deepEqual(sideLines(again.g).map(b => bookLine(b).map(x => x.san).join(' ')).sort(), ['Bb5 a6', 'd4 d5', 'f4 exf4']);
});
test('a variation inside a variation stands after the move it replaces, and a line can be split for words', () => {
  const { P, g } = read(), at = ['e4', 'e5'], text = p => p.map(x => typeof x === 'string' ? x : x.sans.join(' ') + '@' + x.from.length);
  let parts = record(at, 'Bc4', 'Nf6', 'd3', 'Be7');
  let r = N.playInto(parts, 1, [...at, 'Bc4'], 'Bc5');
  assert.deepEqual(text(r.parts), ['', 'Bc4 Nf6@2', '', 'Bc5@3', '', 'd3 Be7@4', '']); assert.equal(r.at, 3);
  r = N.playInto(r.parts, r.at, [...at, 'Bc4', 'Bc5'], 'c3');
  r = N.playInto(r.parts, r.at, [...at, 'Bc4'], 'd6');                                  // a second one goes behind the first
  r = N.playInto(r.parts, r.at, [...at, 'Bc4', 'Bc5'], 'Qh5');                          // and one inside the first
  assert.deepEqual(text(r.parts), ['', 'Bc4 Nf6@2', '', 'Bc5 c3@3', '', 'Qh5@4', '', 'd6@3', '', 'd3 Be7@4', '']);
  assert.deepEqual(N.depths(r.parts).filter((_, i) => i % 2), [0, 1, 2, 1, 0]);
  r = N.playInto(r.parts, r.at, [...at, 'Bc4', 'Nf6', 'd3', 'Be7'], 'O-O'); assert.equal(text(r.parts)[9], 'd3 Be7 O-O@4');
  assert.equal(N.playInto(r.parts, 0, at, 'Bc4').parts, r.parts);                       // there already
  parts = N.splitLine(record(at, 'Bc4', 'Nf6', 'd3'), 1, 2);
  assert.deepEqual(text(N.tidyParts(parts)), ['', 'Bc4 Nf6 d3@2', '']);                 // split for nothing
  parts[2] = 'Solid'; assert.deepEqual(text(N.tidyParts(parts)), ['', 'Bc4 Nf6@2', 'Solid', 'd3@4', '']);
  parts[0] = 'First';
  const note = N.newNote(g, go(g, ...at), parts, 'red'), [x] = placed(P, [note]);
  assert.deepEqual(x.lines[3].map(n => n.san), ['d3']); assert.equal(x.n.own, 'First');
  assert.match(moves(g), /e5 \{First\} 2\. Nf3 .*\(2\. Bc4 Nf6 \{Solid\} 3\. d3\)/);
  placed(P, [{ ...note, parts: note.parts.slice(0, 3) }]);                              // edited: the rest is gone from the board
  assert.equal(go(g, 'e4', 'e5', 'Bc4', 'Nf6').kids.length, 0);
});
test('notes of the first version carry over', () => {
  const { P, g } = read(), old = (sans, text) => ({ game: g.title, start: g.startFen, sans, text, at: 1 });
  const [a, b] = N.modernNotes(P, [old(['e4', 'e5'], 'Solid'), old(['e4', 'c5', 'Nf3'], 'Mine')]);
  assert.deepEqual([a.sans, a.parts], [['e4', 'e5'], ['Solid']]);
  assert.deepEqual([b.sans, b.parts], [['e4'], ['', { from: ['e4'], sans: ['c5', 'Nf3'] }, 'Mine']]);
  assert.equal(N.joinNotes([old(['e4', 'e5'], 'Solid')], [a]).length, 1);
});
test('delete, and a line that hangs on a move from a comment', () => {
  const { P, g } = read(), d = go(g, 'd4', 'd5'), list = [N.newNote(g, d, record(['d4', 'd5'], 'c4'))];
  placed(P, list); assert.match(moves(g), /\(1\. d4 d5 2\. c4\)/); assert.doesNotThrow(() => readPgn(gameToPgn(g), 'y'));
  assert.deepEqual(N.put(list, { ...list[0], parts: [''] }), []);
});
test('joins the notes of two devices: the last change wins', () => {
  const e = (id, at, t) => ({ id, at, parts: [t] });
  assert.deepEqual(N.joinNotes([e('a', 1, 'old'), e('b', 5, 'x')], [e('a', 2, 'new')]).map(x => x.parts[0]), ['new', 'x']);
});
