import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPgn, looksLikePgn, decodePgn, splitPgn } from '../../bookscan/chess_app/js/pgn.js';
import { mainline, bookToPgn, makeExercises } from '../../bookscan/chess_app/js/parser.js';

const line = g => mainline(g).slice(1).map(n => n.san).join(' ');
const PGN = `[Event "Club \\"A\\""]
[Site "?"]
[Date "2024.05.01"]
[White "Rossi, Anna"]
[Black "Bianchi"]
[Result "1-0"]
[ECO "C60"]

{A quiet start.} 1. e4 {[%clk 0:10:00]} e5 2. Nf3 $1 Nc6 3. Bb5 a6
(3... Nf6 {Berlin} 4. O-O (4. d3 Bc5) 4... Nxe4) (3... f5?! ; Schliemann
4. d3) 4. Ba4! {Keeps the pin.} 4... Nf6 5. 0-0 1-0

[White "?"]
[Black "?"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/2n5/5PPP/1q2R1K1 b - - 0 1"]

1... Qxe1# *
`;

test('games, variations, comments, marks and start positions', () => {
  const { book, blocks } = readPgn(PGN, 'Club');
  assert.equal(book.games.length, 2); assert.equal(book.unlinked, 0);
  const [a, b] = book.games;
  assert.equal(a.title, 'Rossi, Anna - Bianchi, Club "A" 2024');
  assert.equal(line(a), 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O');
  const m = mainline(a);
  assert.deepEqual(m[5].kids.map(k => k.san), ['a6', 'Nf6', 'f5']);
  assert.deepEqual(m[5].kids[1].kids.map(k => k.san), ['O-O', 'd3']);
  assert.equal(m[5].kids[1].comment, 'Berlin');
  assert.equal(m[1].comment, '');
  assert.deepEqual(m[3].nags, [1]); assert.deepEqual(m[7].nags, [1]); assert.equal(a.root.comment, 'A quiet start.');
  assert.equal(line(b), 'Qxe1#'); assert.equal(b.title, 'Game 2');
  assert.ok(makeExercises(book).length >= 2);
  assert.ok(blocks.some(b => b.text.includes('2.Nf3! Nc6')));
  // every link covers the move it names
  book.links.forEach((ls, i) => { for (const l of ls) assert.ok(blocks[i].text.slice(l.s, l.e).startsWith(book.games[l.g].byId.get(l.n).san)); });
});

test('exporting and reading again gives the same games', () => {
  const one = readPgn(PGN).book, out = bookToPgn(one, 'x'), two = readPgn(out).book;
  assert.match(out, /\[ECO "C60"\]/); assert.match(out, /O-O 1-0/);
  assert.equal(bookToPgn(two, 'x'), out);
});

test('an illegal move stops only its own line', () => {
  const { book } = readPgn('1. e4 e5 (1... Ke4 2. d4) 2. Nf3 Nc6 *\n\n1. d4 d5 2. Qh8 e6 *\n\n1. c4 *');
  assert.equal(line(book.games[0]), 'e4 e5 Nf3 Nc6');
  assert.equal(line(book.games[1]), 'd4 d5');
  assert.equal(book.games.length, 3); assert.equal(book.unlinked, 2);
});

test('recognising and decoding files', () => {
  assert.ok(looksLikePgn('\uFEFF\n[Event "x"]')); assert.ok(!looksLikePgn('1.e4 is best [see page 3]'));
  assert.equal(decodePgn(new Uint8Array([0x4d, 0xfc])), 'Mü');
  assert.equal(splitPgn('[White "a"]\r\n[Black "b"]\r\n\r\n1-0\r\n\r\n[White "c"]\r\n\r\n*').length, 2);
});
