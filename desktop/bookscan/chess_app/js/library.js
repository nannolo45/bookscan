// Library export / import as one .zip, so books and training progress can move
// between browsers, devices or a new host app. Format documented in PORTING.md.
import { store } from './store.js';
import { mergeShelf } from './shelf.js';

export const FORMAT = 'chess-book-lessons-library';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/webp': 'webp' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

// shelf: the reader's folders and views (shelf.js)
export async function exportLibrary(onProgress = () => { }, shelf = null) {
  const zip = new self.JSZip();
  const metas = await store.list();
  const manifest = { format: FORMAT, version: 1, exported: new Date().toISOString(), shelf, books: [] };
  for (let i = 0; i < metas.length; i++) {
    onProgress(i / metas.length, `Packing ${metas[i].title}`);
    const rec = await store.get(metas[i].id); if (!rec) continue;
    const dir = `books/${rec.id}/`;
    let n = 0;
    const blocks = [];
    for (const b of rec.blocks) {
      // pictures of a scanned book stay with the scan: fetch them, so the export is complete
      const pic = b.img || (b.src && rec.base && await fetch(rec.base + b.src).then(r => r.ok ? r.blob() : null).catch(() => null));
      if (!pic) { blocks.push(b); continue; }
      const path = `${dir}img/${++n}.${EXT[pic.type] || 'bin'}`;
      zip.file(path, pic);
      const { img, src, ...rest } = b; blocks.push({ ...rest, img: path });
    }
    zip.file(dir + 'blocks.json', JSON.stringify(blocks));
    if (rec.pdfData) zip.file(dir + 'book.pdf', rec.pdfData);
    const progress = await store.progress(rec.id);
    zip.file(dir + 'progress.json', JSON.stringify(progress));
    const { blocks: _b, pdfData: _p, ...meta } = rec;
    manifest.books.push({ ...meta, files: { blocks: dir + 'blocks.json', pdf: rec.pdfData ? dir + 'book.pdf' : null, progress: dir + 'progress.json' } });
  }
  zip.file('manifest.json', JSON.stringify(manifest, null, 1));
  onProgress(1, 'Compressing…');
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

// -> { books: how many, shelf: the one given with the imported folders and views added }
export async function importLibrary(file, onProgress = () => { }, shelf = null) {
  const zip = await self.JSZip.loadAsync(file);
  const mf = zip.file('manifest.json');
  if (!mf) throw new Error('This .zip is not a library export (no manifest.json)');
  const manifest = JSON.parse(await mf.async('text'));
  if (manifest.format !== FORMAT) throw new Error('This .zip is not a library export');
  let done = 0;
  for (const m of manifest.books) {
    onProgress(done / manifest.books.length, `Unpacking ${m.title}`);
    const blocks = JSON.parse(await zip.file(m.files.blocks).async('text'));
    for (const b of blocks) {
      if (typeof b.img === 'string') {
        const f = zip.file(b.img);
        b.img = f ? new Blob([await f.async('uint8array')], { type: MIME[b.img.split('.').pop()] || 'application/octet-stream' }) : undefined;
      }
    }
    const pdfData = m.files.pdf && zip.file(m.files.pdf) ? await zip.file(m.files.pdf).async('uint8array') : undefined;
    const { files, ...meta } = m;
    await store.put({ ...meta, blocks, ...(pdfData ? { pdfData } : {}) });
    const pf = m.files.progress && zip.file(m.files.progress);
    if (pf) await store.saveProgress({ ...JSON.parse(await pf.async('text')), id: m.id });
    done++;
  }
  return { books: done, shelf: manifest.shelf ? mergeShelf(shelf, manifest.shelf) : shelf };
}
