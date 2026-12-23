import test from 'node:test';
import assert from 'node:assert/strict';
import { readPgn, splitPgn } from '../../bookscan/chess_app/js/pgn.js';
import * as R from '../../bookscan/chess_app/js/repertoire.js';
import { checkGames, playersOf } from '../../bookscan/chess_app/js/games.js';

const rep = R.newRep('x', 'white', 'x');
R.addNodes(rep, R.nodesOf(rep, 'games', { games: readPgn('1. d4 d5 (1... Nf6 2. c4 e6 3. Nc3) 2. c4 e6 3. Nc3 Nf6 4. Bg5 *', 'x').book.games }));
const game = (moves, w = 'Me', b = 'You', more = '') => `[White "${w}"]\n[Black "${b}"]\n[Date "2026.01.02"]\n${more}\n${moves}\n\n`;
const check = (...g) => checkGames(rep, splitPgn(g.join('')), 'Me');

test('finds where the reader left the repertoire, and counts', () => {
  const r = check(game('1. d4 d5 2. Nf3 Nf6 1-0'), game('1. d4 {[%clk 0:10]} d5 2. Nf3?! (2. c4) e6 0-1'), game('1. e4 e5 *', 'You', 'Me'));
  assert.equal(r.games, 2); assert.equal(r.items.length, 1);
  assert.deepEqual([r.items[0].kind, r.items[0].san, r.items[0].play, r.items[0].n, r.items[0].sans.join(' ')], ['left', 'Nf3', 'c4', 2, 'd4 d5']);
  assert.equal(r.items[0].last, '2026.01.02, You');
});
test('finds what the opponent played that is not covered', () => {
  const r = check(game('1. d4 d5 2. c4 c6 3. Nc3 *'));
  assert.deepEqual([r.items[0].kind, r.items[0].san], ['new', 'c6']);
});
test('another move order that comes back is no departure', () => {
  const r = check(game('1. c4 d5 2. d4 e6 3. Nc3 Nf6 4. Bg5 *'), game('1. d4 e6 2. c4 d5 3. Nc3 Nf6 4. Bg5 Be7 5. e3 *'));
  assert.equal(r.items.length, 0); assert.equal(r.kept, 2);
});
test('games from a set-up position or of other people do not count', () => {
  assert.equal(check(game('1. e4 *', 'Me', 'x', '[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]'), game('1. e4 *', 'Someone')).games, 0);
});
test('the player with the most games comes first', () => {
  assert.equal(playersOf(splitPgn(game('1. e4 *') + game('1. e4 *', '?', 'Me')))[0][0], 'Me');
});
