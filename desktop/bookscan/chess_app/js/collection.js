// The PGN files in a folder on the NAS (bookscan/pgns.py), listed by folder. A file is fetched when it is
// opened and then stays in the library, so it also opens without the NAS.

export const MAX_SIZE = 40 * 1024 * 1024;

async function get(url) {
  let r;
  try { r = await fetch(url, { cache: 'no-store' }); } catch { throw new Error('Bookscan did not answer.'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The server answered ${r.status}.`);
  return r;
}
// -> { server: is one paired, folder: does it have a PGN folder, files: [{ path, size, changed }] }
export const listFiles = fresh => get('/api/pgns' + (fresh ? '?fresh=1' : '')).then(r => r.json());
export const readFile = path => get('/api/pgns/file?path=' + encodeURIComponent(path)).then(async r => new Uint8Array(await r.arrayBuffer()));

export const titleOf = path => path.split('/').pop().replace(/\.pgn$/i, '').replace(/_+/g, ' ').trim() || path;
export const isSame = (rec, file) => rec?.nas && rec.nas.size === file.size && rec.nas.changed === file.changed;

// Every word must be somewhere in the path; -> [[folder, files], ...], the main folder first
export function byFolder(files, search = '') {
  const plain = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/_+/g, ' ');
  const words = plain(search).split(/\s+/).filter(Boolean), groups = new Map();
  for (const f of files) {
    const p = plain(f.path); if (!words.every(w => p.includes(w))) continue;
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(f);
  }
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...groups].sort((a, b) => order.compare(a[0], b[0])).map(([d, l]) => [d, l.sort((a, b) => order.compare(titleOf(a.path), titleOf(b.path)))]);
}
