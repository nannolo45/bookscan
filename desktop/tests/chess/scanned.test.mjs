// Books scanned with Bookscan: what a photographed page brings that a clean EPUB doesn't.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBook, normalize, mainline, bookToPgn, makeExercises } from '../../bookscan/chess_app/js/parser.js';
import { moveProgress } from '../../bookscan/chess_app/js/lesson.js';

const P = text => ({ t: 'p', text: normalize(text), bold: [] });
const D = (fen, extra = {}) => ({ t: 'diagram', text: 'Diagram', fen, scanned: true, bold: [], ...extra });
const line = g => mainline(g).slice(1).map(n => n.san).join(' ');
const RUY = '1.e4 e5 2.Nf3 Nc6 3.Bb5 a6';
const AFTER = 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R';

test('a diagram that matches the game keeps the game going', () => {
  const b = parseBook([P(RUY), D(AFTER + ' w KQkq - 0 1'), P('4.Ba4 Nf6 5.O-O Be7')]);
  assert.equal(b.games.length, 1); assert.equal(b.unlinked, 0);
  assert.equal(b.links[1][0].corrected, false);
});

test('a diagram read with one wrong square is corrected from the moves', () => {
  const wrong = AFTER.replace('1B2p3', '1P2p3');            // the bishop on b5 taken for a pawn
  const b = parseBook([P(RUY), D(wrong + ' w KQkq - 0 1'), P('4.Ba4 Nf6 5.O-O Be7')]);
  assert.equal(b.games.length, 1); assert.equal(b.unlinked, 0);
  assert.equal(b.links[1][0].corrected, true);
  assert.equal(line(b.games[0]), 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7');
});

test('a position one move away is a different position, not a misreading', () => {
  const next = 'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R'; // after 4.Ba4, not in the text
  const b = parseBook([P(RUY), D(next + ' b KQkq - 0 1'), P('4...Nf6 5.O-O Be7')]);
  assert.equal(b.links[1].length, 0);
  assert.equal(b.unlinked, 0);
  assert.equal(b.games.length, 2);
});

test('a position set by hand is never second-guessed', () => {
  const mine = AFTER.replace('1B2p3', '1P2p3') + ' w KQkq - 0 1';
  const b = parseBook([P(RUY), D(null), P('4.d4 exd4')], { overrides: { 1: mine } });
  assert.equal(b.games.length, 2);
});

test('headings that hold moves are placed', () => {
  const b = parseBook([P('1.e4 c5 2.Nf3 d6 3.d4 cxd4 4.Nxd4 Nf6 5.Nc3 a6'),
    { t: 'h3', text: 'A) 6.Be3', bold: [[0, 8]] }, P('6...e5 7.Nb3 Be6'),
    { t: 'h3', text: 'B) 6.Bg5', bold: [[0, 8]] }, P('6...e6 7.f4')]);
  assert.equal(b.unlinked, 0);
  assert.equal(b.games.length, 1);
  const tabiya = mainline(b.games[0])[10];
  assert.deepEqual(tabiya.kids.map(k => k.san), ['Be3', 'Bg5']);
});

test('castling after a diagram, as Bookscan writes the FEN', () => {
  const b = parseBook([{ t: 'h2', text: 'Exercise 1' }, D(AFTER + ' w KQkq - 0 1'), P('1.O-O Nf6')]);
  assert.equal(line(b.games[0]), 'O-O Nf6');
  assert.match(bookToPgn(b, 'x'), /\[SetUp "1"\]/);
});

test('training records follow their position when the book is read again', () => {
  const before = parseBook([P(RUY)]);
  const after = parseBook([P('1.d4 d5'), { t: 'h2', text: 'Game 2' }, P(RUY)]);
  const n = mainline(before.games[0])[4];
  const progress = { ex: { [`0:${n.id}`]: { box: 3 } }, drill: {}, guess: {} };
  moveProgress(before, after, progress);
  const [g, id] = Object.keys(progress.ex)[0].split(':').map(Number);
  assert.equal(after.games[g].byId.get(id).fen, n.fen);
  assert.equal(progress.ex[`${g}:${id}`].box, 3);
});

test('solutions printed after the exercises find their diagram by number', () => {
  const one = '6k1/5ppp/8/8/8/2n5/5PPP/1q2R1K1 b - - 0 1', two = 'r3k3/pp4pp/8/1N6/8/8/PP4PP/4K3 w q - 0 1';
  const H = text => ({ t: 'h3', text, bold: [] });
  const heads = [{ t: 'h2', text: 'Exercises' }, H('Exercise 1'), D(one), P('Black to move'), H('Exercise 2'), D(two), P('White to move'), { t: 'h2', text: 'Solutions' }];
  for (const solutions of [
    [H('Exercise 1'), P('1...Qxe1#'), H('Exercise 2'), P('1.Nc7+ Kd7 2.Nxa8')],
    [P('Exercise 1: 1...Qxe1#'), P('Exercise 2: 1.Nc7+ Kd7 2.Nxa8')],
    [P('2) 1.Nc7+ Kd7 2.Nxa8'), P('1) 1...Qxe1#')],
  ]) {
    const b = parseBook([...heads, ...solutions]);
    assert.equal(b.unlinked, 0);
    assert.deepEqual(b.games.map(line).sort(), ['Nc7+ Kd7 Nxa8', 'Qxe1#']);
    assert.equal(makeExercises(b).length, 2);
  }
});

test('diagrams numbered underneath', () => {
  const b = parseBook([{ t: 'h2', text: 'Test positions' }, D('6k1/5ppp/8/8/8/2n5/5PPP/1q2R1K1 b - - 0 1'), P('17'), D('r3k3/pp4pp/8/1N6/8/8/PP4PP/4K3 w q - 0 1'), P('18'),
    { t: 'h2', text: 'Solutions' }, P('17. 1...Qxe1#'), P('18. 1.Nc7+ Kd7 2.Nxa8')]);
  assert.equal(b.games.length, 2); assert.equal(b.unlinked, 0);
});
