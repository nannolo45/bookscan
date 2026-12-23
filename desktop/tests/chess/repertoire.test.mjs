import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPgn } from '../../bookscan/chess_app/js/pgn.js';
import { posKey, START, mainline } from '../../bookscan/chess_app/js/parser.js';
import * as R from '../../bookscan/chess_app/js/repertoire.js';

const book = moves => readPgn(`[Event "B"]\n[White "Ch"]\n[Black "L"]\n\n${moves} *\n`, 'B').book;
const add = (rep, moves, title = 'B', scope = 'games') => { const P = book(moves); return R.addNodes(rep, R.nodesOf(rep, scope, { games: P.games }), { book: title, title, game: () => 'L' }); };
const at = (rep, moves) => { const m = mainline(book(moves).games[0]); return rep.pos[posKey(m.at(-1).fen)]; };
const texts = rep => R.linesOf(rep).map(l => R.lineText(l.root, l.sans));

test('a game goes in: every reply of the opponent, one own move, no moves the book warns of', () => {
  const r = R.newRep('W', 'white');
  const got = add(r, '1.e4 {Best.} e5 (1...c5 2.Nf3 (2.c3 d5)) 2.Nf3 (2.Qh5? Nc6) Nc6 {A note} 3.Bb5');
  assert.deepEqual(got, { added: 9, conflicts: [] });
  assert.deepEqual(texts(r), ['1.e4 e5 2.Nf3 Nc6 3.Bb5', '1.e4 c5 2.Nf3']);
  assert.equal(at(r, '1.e4 e5').moves.Qh5, undefined);
  assert.equal(at(r, '1.e4 c5').play, 'Nf3'); assert.ok(at(r, '1.e4 c5').moves.c3);
  assert.equal(r.pos[posKey(START)].moves.e4.src[0].note, 'Best.');
  assert.deepEqual(R.statsOf(r), { mine: 4, open: 0 });
  assert.deepEqual(add(r, '1.e4 e5 2.Nf3'), { added: 0, conflicts: [] });
});
test('up to a move, to the end of the line, or with the side lines', () => {
  const g = book('1.e4 e5 2.Nf3 Nc6 (2...d6 3.d4) 3.Bb5 a6').games[0], n = mainline(g)[3], r = R.newRep('W', 'white');
  assert.deepEqual(['to', 'line', 'tree'].map(s => R.nodesOf(r, s, { n }).map(x => x.san).join(' ')), ['e4 e5 Nf3', 'e4 e5 Nf3 Nc6 Bb5 a6', 'e4 e5 Nf3 Nc6 Bb5 a6 d6 d4']);
});
test('two books that disagree: the old move stays until the reader decides', () => {
  const r = R.newRep('W', 'white'); add(r, '1.e4 e5 2.Nf3', 'A');
  const dry = R.addNodes(r, R.nodesOf(r, 'games', { games: book('1.e4 e5 2.Nc3 Nf6 3.f4').games }), {}, true);
  assert.equal(dry.added, 3); assert.equal(dry.conflicts.length, 1); assert.equal(at(r, '1.e4 e5').moves.Nc3, undefined);
  const { conflicts: [key] } = add(r, '1.e4 e5 2.Nc3 Nf6 3.f4', 'Other');
  assert.equal(r.pos[key].play, 'Nf3'); assert.equal(r.pos[key].open, 'Nc3'); assert.equal(R.statsOf(r).open, 1);
  assert.deepEqual(texts(r), ['1.e4 e5 2.Nf3']);
  R.choose(r, key, 'Nc3');
  assert.deepEqual(texts(r), ['1.e4 e5 2.Nc3 Nf6 3.f4']); assert.equal(R.statsOf(r).open, 0);
  assert.equal(add(r, '1.e4 e5 2.Nf3').conflicts.length, 0);      // an alternative already decided about
});
test('Black, transpositions, repetition, en passant and castling rights', () => {
  const r = R.newRep('B', 'black');
  add(r, '1.d4 Nf6 2.c4 e6 3.Nc3 Bb4'); add(r, '1.c4 Nf6 2.d4');
  assert.equal(at(r, '1.c4 Nf6 2.d4').play, 'e6');
  assert.deepEqual(texts(r), ['1.d4 Nf6 2.c4 e6 3.Nc3 Bb4', '1.c4 Nf6 2.d4']); assert.ok(R.linesOf(r)[1].joins);
  const w = R.newRep('W', 'white'); add(w, '1.Nf3 Nf6 2.Ng1 Ng8'); assert.equal(texts(w).length, 1);
  assert.notEqual(posKey(mainline(book('1.e4 a6 2.e5 d5').games[0]).at(-1).fen), posKey(mainline(book('1.e4 d6 2.e5 a6 3.Nf3 d5 4.Ng1').games[0]).at(-1).fen));
  assert.notEqual(posKey(mainline(book('1.e4 e5 2.Ke2 Ke7 3.Ke1 Ke8').games[0]).at(-1).fen), posKey(mainline(book('1.e4 e5').games[0]).at(-1).fen));
});
test('by hand, and taking moves out again', () => {
  const r = R.newRep('W', 'white');
  assert.equal(R.addMove(r, START, 'Ke2'), null); assert.equal(R.addMove(r, START, 'd4').added, 1); assert.equal(R.addMove(r, START, 'e4').conflicts.length, 1);
  R.choose(r, posKey(START), 'e4'); add(r, '1.e4 e5 2.Nf3 Nc6');
  R.removeMove(r, posKey(START), 'e4');
  assert.equal(r.pos[posKey(START)].play, 'd4'); assert.equal(Object.keys(r.pos).length, 1);
  R.removeMove(r, posKey(START), 'd4'); assert.deepEqual(r.pos, {}); assert.deepEqual(r.roots, [START]);
});
test('PGN out and in again gives the same repertoire', () => {
  const r = R.newRep('My "White"', 'white'), end = '4k3/8/4K3/4P3/8/8/8/8 w - - 0 1';
  add(r, '1.e4 {Best.} e5 (1...c5 2.Nf3 (2.c3 d5)) 2.Nf3! Nc6 3.Bb5'); add(r, '1.e4 Nc6 2.Nf3 e5');
  const P = readPgn(`[Event "E"]\n[White "a"]\n[Black "b"]\n[SetUp "1"]\n[FEN "${end}"]\n\n1.Kd6 Kd8 2.e6 *\n`, 'E').book;
  R.addNodes(r, R.nodesOf(r, 'games', { games: P.games }), { title: 'E' });
  assert.equal(r.roots.length, 2);
  const pgn = R.repToPgn(r), back = R.newRep('x', 'white');
  assert.match(pgn, /Transposes/); assert.match(pgn, /\{Best\.\}/);
  R.addNodes(back, R.nodesOf(back, 'games', { games: readPgn(pgn, 'x').book.games }), { title: 'x' });
  assert.deepEqual(texts(back).sort(), texts(r).sort()); assert.deepEqual(back.roots, r.roots);
  assert.deepEqual(Object.keys(back.pos).sort(), Object.keys(r.pos).sort());
});
test('one main repertoire a colour, another can stand in for it', () => {
  const [a, b, c] = [R.newRep('a', 'white'), R.newRep('b', 'white'), R.newRep('c', 'black')], l = [a, b, c]; b.created++;
  R.tidyReps(l); assert.ok(a.home && a.active && c.home && !b.home);
  R.setActive(l, b); assert.ok(a.home && !a.active && b.active && c.active);
  R.tidyReps([b, c]); assert.ok(b.home && b.active);
  R.setHome(l, a); assert.ok(a.active && !b.active && !b.home);
});
test('the same repertoire from two devices is joined', () => {
  const a = R.newRep('a', 'white', 'x'); add(a, '1.e4 e5'); a.home = true; const b = structuredClone(a); b.home = false;
  add(a, '1.e4 e5 2.Nf3'); add(b, '1.e4 e5 2.Nc3'); add(b, '1.e4 c5'); b.updated = a.updated + 5;
  const m = R.mergeRep(a, b); assert.ok(m.home); assert.equal(at(m, '1.e4 e5').play, 'Nc3'); assert.ok(at(m, '1.e4 e5').moves.Nf3); assert.ok(at(m, '1.e4').moves.c5);
  assert.ok(R.checkRep(m)); assert.ok(!R.checkRep({ ...m, pos: { x: {} } })); assert.ok(!R.checkRep(null));
});
