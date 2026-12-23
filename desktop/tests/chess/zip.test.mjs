import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ZipWriter, openZip, crc32 } from '../../bookscan/chess_app/js/zip.js';
import { safePath } from '../../bookscan/chess_app/js/library.js';

const JSZip = createRequire(import.meta.url)('../../bookscan/chess_app/lib/jszip.min.js');
const sink = () => { const parts = []; return { parts, write: b => { parts.push(b.slice()); }, blob: () => new Blob(parts) }; };
const pgn = '[Event "José – ½"]\n\n1.e4 e5 *\n'.repeat(200), noise = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) >>> 3);

test('what is written can be read here and by other programs', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  const to = sink(), zip = new ZipWriter(to);
  await zip.add('PGN/José.pgn', pgn);
  assert.equal(zip.free('PGN/josé.pgn'), 'PGN/josé (2).pgn'); assert.equal(zip.free('a.b/c'), 'a.b/c');
  await zip.add('noise.bin', noise); await zip.add('p.png', new Blob([noise])); await zip.add('empty', '');
  await zip.close();
  const blob = to.blob(); assert.ok(blob.size < pgn.length + 11000);
  const mine = await openZip(blob);
  assert.deepEqual(mine.names, ['PGN/José.pgn', 'noise.bin', 'p.png', 'empty']);
  assert.equal(await mine.text('PGN/José.pgn'), pgn); assert.deepEqual(await mine.bytes('p.png'), noise); assert.equal(await mine.text('empty'), '');
  await assert.rejects(async () => mine.bytes('gone'), /missing/);
  const other = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });
  assert.equal(await other.file('PGN/José.pgn').async('text'), pgn); assert.deepEqual(await other.file('noise.bin').async('uint8array'), noise);
});
test('a .zip from another program, and a broken one', async () => {
  const z = new JSZip(); z.folder('Openings').file('a.pgn', pgn); z.file('b.txt', 'x');
  for (const compression of ['STORE', 'DEFLATE']) for (const streamFiles of [false, true]) {
    const zip = await openZip(new Blob([await z.generateAsync({ type: 'uint8array', compression, streamFiles })]));
    assert.deepEqual(zip.names, ['Openings/a.pgn', 'b.txt']); assert.equal(await zip.text('Openings/a.pgn'), pgn);
  }
  await assert.rejects(openZip(new Blob(['no zip at all, but long enough to look'])), /not a .zip/);
  const to = sink(), w = new ZipWriter(to); await w.add('a', 'hello'); await w.close();
  to.parts[1][0] ^= 1;
  await assert.rejects(async () => (await openZip(to.blob())).bytes('a'), /damaged/);
});
test('names of files are ones every system accepts', () => {
  assert.equal(safePath('Openings/../../What: a "gambit"?.pgn'), 'Openings/What_ a _gambit__.pgn');
  assert.equal(safePath('...'), 'book');
});
