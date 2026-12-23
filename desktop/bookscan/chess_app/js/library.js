// All books as one .zip, and back: to move them to another device or app, or to have them as files.
//   PGN/…, PDF/…     the books' own files, readable by any other program
//   books/<id>/…     text and pictures of the other books, and every book's training record
//   repertoires/…    the opening repertoires (repertoire.js), and as PGN in PGN/Repertoires
//   manifest.json    what belongs to which book, with the reader's folders and views
import { store } from './store.js';
import { mergeShelf } from './shelf.js';
import { repToPgn, mergeRep, checkRep } from './repertoire.js';
import { mergeRecord, checkRecord } from './schedule.js';
import { joinNotes } from './notes.js';
import { ZipWriter, openZip } from './zip.js';

export const FORMAT = 'chess-book-lessons-library';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/webp': 'webp' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
// a path every system accepts
export const safePath = path => path.split('/').map(s => s.replace(/[<>:"\\|?*\x00-\x1f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120)).filter(Boolean).join('/') || 'book';

// sink: { write(Uint8Array) } (platform.saveStream). shelf: the reader's folders and views (shelf.js)
export async function exportLibrary(sink, onProgress = () => { }, shelf = null) {
  const zip = new ZipWriter(sink), metas = await store.list();
  const manifest = { format: FORMAT, version: 2, exported: new Date().toISOString(), shelf, books: [], repertoires: [], training: [] };
  const file = async (path, data) => { const free = zip.free(path); await zip.add(free, data); return free; };
  for (let i = 0; i < metas.length; i++) {
    onProgress(i / metas.length, `${i + 1} of ${metas.length}: ${metas[i].title}`);
    const rec = await store.get(metas[i].id); if (!rec) continue;
    const { blocks, pdfData, pgn, ...meta } = rec, dir = `books/${rec.id}/`, files = {};
    if (rec.kind === 'pgn') files.pgn = await file('PGN/' + safePath(rec.nas?.path || rec.title + '.pgn'), pgn);  // its text is made from the PGN again
    else {
      const out = [];
      let n = 0;
      for (const b of blocks) {
        // pictures of a scanned book stay with the scan: fetch them, so the export is complete
        const pic = b.img || (b.src && rec.base && await fetch(rec.base + b.src).then(r => r.ok ? r.blob() : null).catch(() => null));
        if (!pic) { out.push(b); continue; }
        const { img, src, ...rest } = b, path = `${dir}img/${++n}.${EXT[pic.type] || 'bin'}`;
        await zip.add(path, pic); out.push({ ...rest, img: path });
      }
      files.blocks = await file(dir + 'blocks.json', JSON.stringify(out));
      if (pdfData) files.pdf = await file('PDF/' + safePath(rec.title + '.pdf'), pdfData);
    }
    files.progress = await file(dir + 'progress.json', JSON.stringify(await store.progress(rec.id)));
    manifest.books.push({ ...meta, files });
  }
  for (const rep of await store.reps()) {
    manifest.repertoires.push(await file(`repertoires/${safePath(rep.id)}.json`, JSON.stringify(rep)));
    if (Object.keys(rep.pos).length) await file('PGN/Repertoires/' + safePath(rep.name.replace(/\//g, '-') + '.pgn'), repToPgn(rep));
  }
  for (const rec of await store.trainings()) manifest.training.push(await file(`repertoires/${safePath(rec.id)}.training.json`, JSON.stringify(rec)));
  await zip.add('manifest.json', JSON.stringify(manifest));
  await zip.close();
  onProgress(1, 'Saving…');
}

export const isLibrary = zip => zip.has('manifest.json');

// -> { books, repertoires: how many, shelf: the one given with the imported folders and views added }
export async function importLibrary(zip, onProgress = () => { }, shelf = null) {
  const manifest = isLibrary(zip) ? JSON.parse(await zip.text('manifest.json')) : null;
  if (manifest?.format !== FORMAT) throw new Error('This .zip is not a library export');
  let done = 0;
  for (const m of manifest.books) {
    onProgress(done / manifest.books.length, `${done + 1} of ${manifest.books.length}: ${m.title}`);
    const { files, ...meta } = m, rec = { ...meta, blocks: files.blocks ? JSON.parse(await zip.text(files.blocks)) : [] };
    for (const b of rec.blocks) if (typeof b.img === 'string')
      b.img = zip.has(b.img) ? new Blob([await zip.bytes(b.img)], { type: MIME[b.img.split('.').pop()] || 'application/octet-stream' }) : undefined;
    if (files.pdf && zip.has(files.pdf)) rec.pdfData = await zip.bytes(files.pdf);
    if (files.pgn) rec.pgn = await zip.text(files.pgn);
    await store.put(rec);
    if (files.progress && zip.has(files.progress)) {
      const p = JSON.parse(await zip.text(files.progress)), notes = joinNotes((await store.progress(m.id)).notes, p.notes);
      await store.saveProgress({ ...p, id: m.id, ...(notes.length ? { notes } : {}) });
    }
    done++;
  }
  const here = new Map((await store.reps()).map(r => [r.id, r]));
  let reps = 0;
  for (const path of manifest.repertoires || []) {
    const rep = JSON.parse(await zip.text(path)); if (!checkRep(rep)) continue;
    // the main repertoire of this device stays the main one
    if (!here.has(rep.id) && [...here.values()].some(r => r.color === rep.color)) rep.home = rep.active = false;
    const joined = mergeRep(here.get(rep.id), rep); joined.updated = Date.now(); here.set(rep.id, joined); await store.saveRep(joined); reps++;
  }
  const trained = new Map((await store.trainings()).map(r => [r.id, r]));
  for (const path of manifest.training || []) {
    const rec = JSON.parse(await zip.text(path));
    if (checkRecord(rec) && here.has(rec.id)) await store.saveTraining({ ...mergeRecord(trained.get(rec.id), rec), updated: Date.now() });
  }
  return { books: done, repertoires: reps, shelf: manifest.shelf ? mergeShelf(shelf, manifest.shelf) : shelf };
}
