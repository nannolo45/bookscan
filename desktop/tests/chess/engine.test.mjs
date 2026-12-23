import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../../bookscan/chess_app/js/engine.js';
import { cloudEval, readCloud } from '../../bookscan/chess_app/js/lichess.js';
import { START } from '../../bookscan/chess_app/js/parser.js';

// A stand-in for the program: thinks until it is told to stop
function fake() {
  const f = { sent: [], start: async (line, exit) => { f.line = line; f.exit = exit; }, send: l => {
    f.sent.push(l);
    if (l === 'uci') { f.line('id name Stockfish 16'); f.line('uciok'); }
    if (l === 'stop') f.line('bestmove e2e4');
  } };
  return f;
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('a new position replaces the running one, and gets its own answer', async () => {
  const f = fake(), e = new Engine(f), got = [];
  e.options = { threads: 4, hash: 64 };
  const one = e.analyse(START, { movetime: 1000 }); await wait(5);
  const two = e.analyse('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', { multipv: 2, onInfo: x => got.push(x) });
  await one; await wait(5);
  f.line('info depth 9 multipv 1 score cp 30 nps 100 pv e7e5 g1f3'); f.line('info depth 9 multipv 2 score mate 3 nps 100 pv c7c5');
  f.line('info depth 10 multipv 1 score cp 99 lowerbound nps 100 pv e7e6');
  f.line('bestmove e7e5');
  const r = await two;
  assert.equal(e.flavor, 'Stockfish 16');
  assert.deepEqual(r.lines.map(l => [l.cp, l.mate, l.pv]), [[-30, null, ['e5', 'Nf3']], [null, -3, ['c5']]]);
  assert.equal(got.at(-1).depth, 9);
  assert.equal(f.sent.filter(l => l === 'setoption name Threads value 4').length, 1);
});

test('reads what Lichess has stored, also castling written as king takes rook', async () => {
  const fen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
  assert.deepEqual(readCloud(fen, { depth: 40, pvs: [{ moves: 'e1h1 g8f6 d2d3 e8h8', cp: 12 }] }).lines[0].pv, ['O-O', 'Nf6', 'd3', 'O-O']);
  assert.equal(readCloud(fen, { depth: 40, pvs: [] }), null);
  // a rook that goes from h1 to e1 is not castling
  assert.deepEqual(readCloud('4k3/8/8/8/8/8/4K3/4R3 w - - 0 1', { depth: 9, pvs: [{ moves: 'e1h1', cp: 500 }] }).lines[0].uci, ['e1h1']);
});

test('asks for one line where Lichess has no more, once for each position', async () => {
  const asked = [], get = async url => { asked.push(url); return url.endsWith('multiPv=3') ? { status: 404 } : { ok: true, status: 200, json: async () => ({ depth: 30, pvs: [{ moves: 'e2e4', cp: 20 }] }) }; };
  assert.equal((await cloudEval(START, 3, get)).lines.length, 1); await cloudEval(START, 3, get);
  assert.equal(asked.length, 2);
});
