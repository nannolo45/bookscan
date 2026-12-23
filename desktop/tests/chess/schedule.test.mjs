import test from 'node:test';
import assert from 'node:assert/strict';
import { readPgn } from '../../bookscan/chess_app/js/pgn.js';
import * as R from '../../bookscan/chess_app/js/repertoire.js';
import * as T from '../../bookscan/chess_app/js/schedule.js';
import { OPENINGS } from '../../bookscan/chess_app/lib/openings.js';

const DAY = 86400000, NOON = new Date(2026, 5, 10, 12).getTime();
const make = (pgn, color = 'white') => {
  const r = R.newRep('x', color, 'x'), { book } = readPgn(pgn, 'x');
  R.addNodes(r, R.nodesOf(r, 'games', { games: book.games }), { book: 'b', title: 'B' }); return r;
};
const WHITE = '1. e4 e5 (1... c5 2. Nf3 d6 3. d4) (1... c6 2. d4 d5 3. e5) 2. Nf3 Nc6 3. Bb5 *';

test('new moves come in the order of the lines, ten a day', () => {
  const r = make(WHITE), m = T.movesOf(r, OPENINGS), rec = T.newRecord('x');
  assert.deepEqual(m.map(x => x.san), ['e4', 'Nf3', 'Bb5', 'Nf3', 'd4', 'd4', 'e5']);
  const t = T.todayOf(r, m, rec, { now: NOON, freshLeft: 3 });
  assert.equal(t.due.length, 0); assert.deepEqual(t.fresh.map(x => x.san), ['e4', 'Nf3', 'Bb5']); assert.equal(t.unseen, 7);
  for (const x of t.fresh) T.answer(rec, x.id, true, NOON);
  assert.equal(T.freshToday([rec], NOON), 3);
  assert.equal(T.freshToday([rec], NOON + DAY), 0);
});
test('right answers move a card further away, a wrong one brings it back', () => {
  const rec = T.newRecord('x'); let now = NOON, gap = 0;
  for (let i = 0; i < 4; i++) { const c = T.answer(rec, 'k', true, now); assert.ok(c.due - now > gap); gap = c.due - now; now = c.due; }
  const far = gap, c = T.answer(rec, 'k', false, now);
  assert.ok(c.due - now < far / 4); assert.ok(c.due > now); assert.equal(c.lapses, 1); assert.deepEqual(c.log.map(x => x[1]), [3, 3, 3, 3, 1]);
  assert.ok(T.checkRecord(JSON.parse(JSON.stringify(rec))));
});
test('what is due counts by day, and a session has a limit', () => {
  const r = make(WHITE), m = T.movesOf(r), rec = T.newRecord('x');
  for (const x of m) T.answer(rec, x.id, true, NOON);
  assert.equal(T.todayOf(r, m, rec, { now: NOON + 3600000 }).due.length, 0);
  assert.ok(T.todayOf(r, m, rec, { now: NOON }).later > NOON);
  const t = T.todayOf(r, m, rec, { now: NOON + 30 * DAY, most: 4 });
  assert.equal(t.due.length, 4); assert.equal(t.waiting, 3); assert.equal(t.fresh.length, 0);
});
test('the hours after midnight belong to the day before', () => {
  assert.equal(T.dayOf(new Date(2026, 0, 2, 1).getTime()), '2026-01-01');
  assert.equal(T.dayOf(new Date(2026, 0, 2, 5).getTime()), '2026-01-02');
});
test('another move played instead is a new one, and the old record waits for it', () => {
  const r = make(WHITE), rec = T.newRecord('x'), m = T.movesOf(r), bb5 = m.find(x => x.san === 'Bb5');
  T.answer(rec, bb5.id, true, NOON);
  R.addMove(r, r.pos[bb5.key].fen, 'Bc4'); R.choose(r, bb5.key, 'Bc4');
  const after = T.movesOf(r); assert.ok(after.some(x => x.san === 'Bc4' && !rec.cards[x.id])); assert.ok(!after.some(x => x.san === 'Bb5'));
  assert.ok(rec.cards[bb5.id]);
});
test('chapters are openings, can be renamed and switched off', () => {
  const r = make(WHITE), rec = T.newRecord('x'), m = T.movesOf(r, OPENINGS), c = T.chaptersOf(r, m, rec);
  const ck = c.find(x => /Caro-Kann Defense: Advance/.test(x.name)); assert.ok(ck, c.map(x => x.name).join());
  assert.equal(c.reduce((n, x) => n + x.total, 0), 7);
  T.setChapter(r, ck.name, { off: true, label: 'My Caro' });
  assert.equal(T.chaptersOf(r, m, rec).find(x => x.name === ck.name).label, 'My Caro');
  assert.equal(T.todayOf(r, m, rec, { now: NOON }).unseen, 7 - ck.total);
  T.setChapter(r, ck.name, { off: false, label: '' }); assert.deepEqual(r.chapters, {});
});
test('a session plays lines until every wanted move came up', () => {
  const r = make(WHITE), lines = T.trainingLines(r), want = new Map(T.movesOf(r).map(m => [m.id, 1]));
  let rounds = 0;
  while (want.size) { const l = T.pickLine(lines, want); assert.ok(l); assert.ok(l.steps.at(-1).mine); for (const s of l.steps) want.delete(s.id); assert.ok(++rounds < 5); }
  assert.equal(rounds, 3);
  assert.equal(T.pickLine(lines, want), null);
});
test('a line that joins another one is still trained behind the join', () => {
  const r = make('1. d4 d5 (1... Nf6 2. c4 e6 3. Nc3 d5 4. Bg5) 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 *');
  const lines = T.trainingLines(r); for (const m of T.movesOf(r)) assert.ok(T.pickLine(lines, new Map([[m.id, 1]])), m.san);
});
test('two devices: the last answer counts, no answer is lost', () => {
  const a = T.newRecord('x'), b = T.newRecord('x');
  T.answer(a, 'k', true, NOON); T.answer(b, 'k', false, NOON + DAY); T.answer(b, 'l', true, NOON);
  const m = T.mergeRecord(a, b); assert.equal(m.cards.k.last, NOON + DAY); assert.equal(m.cards.k.log.length, 2); assert.ok(m.cards.l);
  assert.deepEqual(T.mergeRecord(m, b), m);
});
test('the first moves towards several openings are one chapter', () => {
  const r = make(WHITE), c = T.chaptersOf(r, T.movesOf(r, OPENINGS), T.newRecord('x'));
  assert.ok(c.find(x => x.name === 'First moves').total >= 2, JSON.stringify(c));
  assert.ok(!c.some(x => x.name === "King's Pawn Game"));
});
