// The PGN files in a folder on the NAS (bookscan/pgns.py), listed in the library (shelf.js). A file is fetched when it is
// opened and then stays in the library, so it also opens without the NAS. The chess app answers the same two addresses
// with a folder on the phone.

export const MAX_SIZE = 40 * 1024 * 1024;

async function get(url) {
  let r;
  try { r = await fetch(url, { cache: 'no-store' }); } catch { throw new Error('Bookscan did not answer.'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The server answered ${r.status}.`);
  return r;
}
// -> { server: is one paired, folder: does it have a PGN folder, files: [{ path, size, changed, added }] }
export const listFiles = fresh => get('/api/pgns' + (fresh ? '?fresh=1' : '')).then(r => r.json());
export const readFile = path => get('/api/pgns/file?path=' + encodeURIComponent(path)).then(async r => new Uint8Array(await r.arrayBuffer()));

// file names can't hold a colon: "The Fundamentals 1_ Build up" was "The Fundamentals 1: Build up"
export const cleanTitle = name => name.replace(/([^\s_])_ +(?=\S)/g, '$1: ').replace(/_+/g, ' ').replace(/ {2,}/g, ' ').trim();
export const titleOf = path => cleanTitle(path.split('/').pop().replace(/\.pgn$/i, '')) || path;
export const isSame = (rec, file) => rec?.nas && rec.nas.size === file.size && rec.nas.changed === file.changed;
