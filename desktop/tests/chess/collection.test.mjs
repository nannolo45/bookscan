import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byFolder, titleOf, isSame } from '../../bookscan/chess_app/js/collection.js';

const files = ['Openings/b10.pgn', 'z.pgn', 'Openings/b2.pgn', 'Endgames/Capablanca_José.PGN'].map(path => ({ path, size: 1, changed: 2 }));

test('files by folder, found by name or folder', () => {
  assert.deepEqual(byFolder(files).map(([d, l]) => [d, l.map(f => titleOf(f.path))]),
    [['', ['z']], ['Endgames', ['Capablanca José']], ['Openings', ['b2', 'b10']]]);
  assert.deepEqual(byFolder(files, 'jose end').flatMap(g => g[1]).length, 1);
  assert.equal(byFolder(files, 'nothing').length, 0);
  assert.ok(isSame({ nas: { size: 1, changed: 2 } }, files[0])); assert.ok(!isSame({ nas: { size: 1, changed: 3 } }, files[0])); assert.ok(!isSame(null, files[0]));
});
