import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleOf, isSame } from '../../bookscan/chess_app/js/collection.js';
import { allBooks, arrange, checkShelf, mergeShelf, newShelf, nasId, ALL } from '../../bookscan/chess_app/js/shelf.js';

const at = (d, h = 12) => new Date(2026, 11, d, h).getTime() / 1000;
const files = [['Openings/b10.pgn', 20, 9], ['z.pgn', 20, 15], ['Openings/b2.pgn', 21, 8], ['Endgames/Capablanca_José.PGN', 20, 11]]
  .map(([path, d, h], i) => ({ path, size: (i + 1) * 1000, changed: 2, added: at(d, h) }));
const books = [{ id: 'e1', title: 'An EPUB', author: 'Euwe', kind: 'epub', added: at(20, 10) * 1000, opened: at(22) * 1000 },
  { id: nasId('z.pgn'), title: 'Zugzwang', kind: 'pgn', added: 5, opened: at(21) * 1000, nas: { path: 'z.pgn', size: 2000, changed: 2 } }];
const all = allBooks(books, files);
const titles = (view, shelf = newShelf(), find) => arrange(all, { ...ALL, ...view }, shelf, find).flatMap(g => g[1].map(x => x.title));

test('every book once, wherever its file lies', () => {
  assert.deepEqual(all.map(x => x.title).sort(), ['An EPUB', 'Capablanca José', 'Zugzwang', 'b10', 'b2']);
  assert.equal(titleOf('a/b_c.PGN'), 'b c');
  assert.ok(isSame(books[1], files[1])); assert.ok(!isSame({ nas: { size: 1, changed: 3 } }, files[0])); assert.ok(!isSame(null, files[0]));
});
test('sorted by several things in turn, dates by the day', () => {
  assert.deepEqual(titles({ sort: [['added', -1], ['type', 1], ['title', 1]] }), ['b2', 'An EPUB', 'b10', 'Capablanca José', 'Zugzwang']);
  assert.deepEqual(titles({ sort: [['added', -1], ['type', -1], ['title', -1]] }), ['b2', 'Zugzwang', 'Capablanca José', 'b10', 'An EPUB']);
  assert.deepEqual(titles({ sort: [['title', 1], ['added', 1]] }).slice(1, 3), ['b2', 'b10']);
  assert.deepEqual(titles({ sort: [['added', 1]] }), ['b10', 'An EPUB', 'Capablanca José', 'Zugzwang', 'b2']);
  for (const d of [1, -1]) assert.deepEqual(titles({ sort: [['opened', d]] }).slice(2).length, 3);
  assert.equal(titles({ sort: [['opened', 1]] })[0], 'Zugzwang');
});
test('headings, filters, search and own folders', () => {
  const g = arrange(all, { ...ALL, sort: [['added', -1], ['title', 1]], headings: true }, newShelf(), '', at(21) * 1000);
  assert.deepEqual(g.map(([h, l]) => [h, l.length]), [['Today', 1], ['Yesterday', 4]]);
  assert.deepEqual(titles({ state: 'opened', type: 'PGN' }), ['Zugzwang']);
  assert.deepEqual(titles({}, newShelf(), 'jose end'), ['Capablanca José']);
  const s = { ...newShelf(), folders: [{ id: 'f', name: 'F' }], in: { e1: ['f'] } };
  assert.deepEqual(titles({ folder: 'f' }, s), ['An EPUB']);
});
test('a saved shelf is repaired, an imported one is joined', () => {
  assert.deepEqual(checkShelf('x'), newShelf());
  const c = checkShelf({ now: { folder: 'gone', sort: [['nonsense', 1], ['type', -1]] }, views: [{}, { id: 'v', name: 'V' }] });
  assert.equal(c.now.folder, ''); assert.deepEqual(c.now.sort, [['type', -1]]); assert.equal(c.views.length, 1);
  const m = mergeShelf({ folders: [{ id: 'a', name: 'Endings' }], in: { x: ['a'] } }, { folders: [{ id: 'b', name: 'Endings' }, { id: 'c', name: 'New' }], in: { x: ['c'], y: ['b'] }, views: [{ id: 'v', name: 'V', folder: 'b' }] });
  assert.deepEqual(m.folders.map(f => f.id), ['a', 'c']); assert.deepEqual(m.in, { x: ['a', 'c'], y: ['a'] }); assert.equal(m.views[0].folder, 'a');
});
test('a file name reads as a title', () => {
  assert.equal(titleOf('a/The Fundamentals 1_ Build Up Your Chess.pgn'), 'The Fundamentals 1: Build Up Your Chess');
  assert.equal(titleOf('My_Best_Games_.pgn'), 'My Best Games');
  assert.equal(allBooks([{ id: 'x', kind: 'pgn', title: 'One_ Two', added: 1 }], [])[0].title, 'One: Two');
});
