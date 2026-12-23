// Parser tests: run with `node --test tests/unit` (no browser needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBook, tokenize, normalize, bookToPgn, makeExercises, mainline } from '../../bookscan/chess_app/js/parser.js';
import { SAMPLE, textToBlocks } from '../../bookscan/chess_app/js/sample.js';

const P = (text, bold = []) => ({ t: 'p', text: normalize(text), bold });
const sans = nodes => nodes.slice(1).map(n => n.san).join(' ');

test('figurines, castling with zeros and dashes are normalised', () => {
  assert.equal(normalize('1.e4 e5 2.♘f3 ♘c6 3.♗c4 … 0-0'), '1.e4 e5 2.Nf3 Nc6 3.Bc4 ... O-O');
});

test('a run must start with a move number; prose squares are ignored', () => {
  const runs = tokenize('The pawn on e4 is strong. 12.Nf3 Nc6 13.Bb5 a6 and the e-file opens.').filter(r => r.k === 'run');
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].moves.map(m => m.san), ['Nf3', 'Nc6', 'Bb5', 'a6']);
  assert.equal(runs[0].ply0, 22);
});

test('Batsford style numbering without dots', () => {
  const runs = tokenize('1 e4 c5 2 Nf3 d6 3 d4').filter(r => r.k === 'run');
  assert.equal(runs[0].moves.length, 5);
});

test('main game with variations in the commentary', () => {
  const book = parseBook([
    { t: 'h1', text: 'Chapter 1' },
    P('1.e4 e5 2.♘f3 d6 3.d4 ♗g4?! This pin is premature. 3...exd4 4.♘xd4 ♘f6 is the modern choice.'),
    P('4.dxe5 ♗xf3 5.♕xf3 dxe5 6.♗c4 ♘f6? 6...♕f6 was necessary (6...♕d7? 7.♗xf7+! wins).'),
    P('7.♕b3! ♕e7 8.♘c3 c6')
  ]);
  assert.equal(book.games.length, 1);
  assert.equal(book.unlinked, 0);
  const g = book.games[0];
  assert.equal(sans(mainline(g)), 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6');
  const afterBc4 = mainline(g)[11];
  assert.deepEqual(afterBc4.kids.map(k => k.san), ['Nf6', 'Qf6', 'Qd7']);
  assert.deepEqual(afterBc4.kids[2].kids[0].nags, [1]); // 7.Bxf7+!
});

test('bold marks the main line even when a variation comes first', () => {
  const t1 = '1.e4 e5 2.Nf3 Nc6';
  const t2 = 'Here 3.Bc4 is the Italian.';
  const t3 = '3.Bb5 a6';
  const book = parseBook([
    { t: 'p', text: t1, bold: [[0, t1.length]] },
    { t: 'p', text: t2, bold: [] },
    { t: 'p', text: t3, bold: [[0, t3.length]] }
  ]);
  assert.equal(sans(mainline(book.games[0])), 'e4 e5 Nf3 Nc6 Bb5 a6');
});

test('threats are linked as ideas, not moves', () => {
  const book = parseBook([P('1.e4 e5 2.Bc4 Nc6 3.Qh5 threatening 4.Qxf7#.')]);
  assert.equal(book.unlinked, 0);
  assert.ok(book.links[0].some(l => l.threat));
});

test('German piece letters', () => {
  const book = parseBook([P('1.e4 e5 2.Sf3 Sc6 3.Lb5 a6 4.La4 Sf6 5.O-O Le7 6.Te1')], { lang: 'de' });
  assert.equal(sans(mainline(book.games[0])), 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1');
});

test('a diagram FEN starts a new game numbered like the text', () => {
  const book = parseBook([
    { t: 'h2', text: 'Exercise 1' },
    { t: 'diagram', text: 'Diagram', fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4' },
    P('1.Qxf7#')
  ]);
  assert.equal(book.games.length, 1);
  assert.equal(book.games[0].root.kids[0].san, 'Qxf7#');
  const ex = makeExercises(book);
  assert.equal(ex[0].kind, 'Book exercise');
});

test('the built-in sample parses fully and exports PGN', () => {
  const book = parseBook(textToBlocks(SAMPLE));
  assert.equal(book.games.length, 6);
  assert.equal(book.unlinked, 0);
  assert.ok(makeExercises(book).length >= 8);
  const pgn = bookToPgn(book, 'Sample');
  assert.match(pgn, /16\. Qb8\+ \$3 Nxb8 17\. Rd8#/);
});
