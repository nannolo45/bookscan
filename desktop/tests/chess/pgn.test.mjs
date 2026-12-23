import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPgn, looksLikePgn, decodePgn, splitPgn } from '../../bookscan/chess_app/js/pgn.js';
import { mainline, bookToPgn, makeExercises } from '../../bookscan/chess_app/js/parser.js';
import { sameContent } from '../../bookscan/chess_app/js/comments.js';
import { batches, tidyBatches } from '../../bookscan/chess_app/js/tidy.js';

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
  book.links.forEach((ls, i) => { for (const l of ls) if (!l.diagram) assert.ok(blocks[i].text.slice(l.s, l.e).startsWith(book.games[l.g].byId.get(l.n).san)); });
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

// The way online courses are exported: White is the chapter, Black the page, and side lines sit in the comments
const COURSE = `[White "Mates"]
[Black "Mates"]
[Result "*"]

{ @@HeaderStart@@Chapter 1: Mates@@HeaderEnd@@  (Tactics 1)   First, some text.  Then a second paragraph  (with a remark)  that goes on.  ✔ one  ✔ two }
1. -- *

[White "Mates"]
[Black "The Pin 1-1"]
[Result "*"]

{ A. Bee – C. Dee, ZÃ¼rich 1990  White wins. } 1. e4 e5 2. Nf3 { If  2.f4  , then  2...exf4  3.Bc4 !  is sharp.   Or  2.Nc3  Nf6 ?!  }
2... Nc6 { @@StartBlockQuote@@Develop!@@EndBlockQuote@@  A.   2...d6  3.d4   B.  2...Nf6  3.Nxe5  and there is a threat of  4.Nxf7  } 3. Bb5 { 1 point } *

[White "Endings"]
[Black "Exercise 2-1"]
[Result "*"]
[SetUp "1"]
[FEN "8/P6k/8/8/8/1K6/p7/8 w - - 0 1"]

1. Kb2 { Better was  41.a8Qa1Q  42.Qxa1 } *

[White "Endings"]
[Black "Scoring"]
[Result "*"]

{ @@HeaderStart@@Scoring@@HeaderEnd@@  Well done. } 1. -- *
`;
const text = (b, l) => b.text.slice(l.s, l.e);

test('a course: chapters, laid-out text, and moves inside comments', () => {
  const { book, blocks } = readPgn(COURSE, 'Course');
  assert.ok(book.course); assert.equal(book.unlinked, 0);
  assert.deepEqual(blocks.filter(b => b.t === 'h1').map(b => b.text), ['Chapter 1: Mates', 'Endings']);
  assert.deepEqual(blocks.slice(0, 6).map(b => [b.t, b.cls, b.text]), [
    ['h1', undefined, 'Chapter 1: Mates'], ['p', undefined, '(Tactics 1)'], ['p', undefined, 'First, some text.'],
    ['p', undefined, 'Then a second paragraph (with a remark) that goes on.'], ['p', 'li', 'one'], ['p', 'li', 'two']]);
  assert.ok(!blocks.some(b => /@@|Ã|--/.test(b.text)));
  assert.ok(blocks.some(b => b.text === 'If 2.f4, then 2...exf4 3.Bc4! is sharp.'));
  assert.ok(blocks.some(b => b.cls === 'quote' && b.text === 'Develop!'));
  const g = book.games[1], root = g.root;
  assert.equal(line(g), 'e4 e5 Nf3 Nc6 Bb5');            // the comments' lines don't become the game
  const sharp = blocks.findIndex(b => b.text.startsWith('If 2.f4'));
  const at = book.links[sharp].map(l => [text(blocks[sharp], l), g.byId.get(l.n)]);
  assert.deepEqual(at.map(([t, n]) => [t, n.san, n.note]), [['f4', 'f4', true], ['exf4', 'exf4', true], ['Bc4!', 'Bc4', true]]);
  assert.equal(at[0][1].parent, mainline(g)[2]);
  const b = blocks.findIndex(x => x.text.startsWith('B. 2...Nf6'));
  assert.ok(book.links[b].some(l => l.threat || g.byId.get(l.n).san === 'Nxf7'));
  assert.equal(book.games[2].fromDiagram != null, true);
  assert.ok(makeExercises(book).some(e => e.kind === 'Book exercise'));
  assert.equal(root.kids.length, 1);
  // the comments hold the side lines already, so the export doesn't write them twice
  assert.equal(bookToPgn(book).match(/exf4/g).length, 1);
});

test('comments that count as in the whole game', () => {
  const { book } = readPgn(COURSE);
  const g = book.games[2], shown = book.links.flat().filter(l => l.g === g.id && l.n && !l.diagram).map(l => g.byId.get(l.n).san);
  assert.deepEqual(shown, ['Kb2', 'a8=Q', 'a1=Q', 'Qxa1']);
});

test('null moves, and a move after the last one', () => {
  const { book } = readPgn('1. e4 -- 2. d4 {Then 2...d5 3.exd5 is good.} *');
  assert.equal(line(book.games[0]), 'e4 -- d4'); assert.equal(book.unlinked, 0);
  assert.equal(line(readPgn(bookToPgn(book)).book.games[0]), 'e4 -- d4');
});

test('Claude may change the layout of a comment, not its moves or words', async () => {
  const raw = ' If  5.Nxe5 ?  then  5...Nxe5  wins a piece.  ';
  assert.ok(sameContent(raw, 'If 5.Nxe5? then\n\n5...Nxe5 wins a piece.'));
  assert.ok(!sameContent(raw, 'If 5.Nxe5? then 5...Nxe4 wins a piece.'));
  assert.ok(!sameContent(raw, 'If 5.Nxe5? then 5...Nxe5 and Black is much better here.'));
  const { comments } = readPgn(COURSE, '', { collect: true });
  const list = batches(comments); let calls = 0; const tidy = {};
  await tidyBatches(list, async items => {
    if (!calls++) throw new Error('once');                  // a batch is tried twice
    return items.map((c, i) => ({ id: c.id, text: i ? 'Something else' : c.text.replace('First, some text.', 'First, some text.\n\n## Middle\n\n') }));
  }, { onBatch: t => Object.assign(tidy, t) });
  assert.equal(Object.keys(tidy).length, comments.length);
  const texts = readPgn(COURSE, '', { tidy }).blocks.map(b => b.text);
  assert.ok(!texts.includes('Something else'));
  await assert.rejects(tidyBatches(list, async () => { throw new Error('no'); }, { onBatch() { } }), /no/);
});

test('a book with a title in White has clean page titles', () => {
  const g = (w, b) => `[Event "100 Endgames"]\n[White "${w}"]\n[Black "${b}"]\n[Result "*"]\n\n1. e4 *\n\n`;
  const { book, blocks } = readPgn(g('Foreword', '?') + g('The relative importance', 'of the endgame') + g('Step by step', '?') + g('Position I.1', '?'), '100 Endgames');
  assert.deepEqual(book.games.map(x => x.title), ['Foreword', 'The relative importance of the endgame', 'Step by step', 'Position I.1']);
  assert.equal(blocks[book.games[3].head].text, 'Position I.1');
});
