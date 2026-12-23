// Local library in IndexedDB: books never leave this device.
const DB = 'chess-book-lessons', VER = 3;
let dbp = null;
function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    let r;
    try { r = indexedDB.open(DB, VER); } catch (e) { rej(e); return; }
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('progress')) d.createObjectStore('progress', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('repertoires')) d.createObjectStore('repertoires', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('training')) d.createObjectStore('training', { keyPath: 'id' });
    };
    // a newer version in another tab may need to change the database
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; res(r.result); };
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const store = {
  ok: async () => { try { await open(); return true; } catch { return false; } },
  // light list (no blocks) kept separately so the library opens fast
  list: () => tx('meta', 'readonly', s => s.getAll()),
  get: id => tx('books', 'readonly', s => s.get(id)),
  put: async (book) => {
    const { blocks, pdfData, pgn, tidy, ...meta } = book;
    meta.blockCount = blocks.length;
    await tx('books', 'readwrite', s => s.put(book));
    await tx('meta', 'readwrite', s => s.put(meta));
  },
  putMeta: meta => tx('meta', 'readwrite', s => s.put(meta)),
  del: async id => { await tx('books', 'readwrite', s => s.delete(id)); await tx('meta', 'readwrite', s => s.delete(id)); await tx('progress', 'readwrite', s => s.delete(id)); },
  progress: async id => (await tx('progress', 'readonly', s => s.get(id))) || { id, ex: {}, drill: {}, guess: {} },
  saveProgress: p => tx('progress', 'readwrite', s => s.put(p)),
  reps: () => tx('repertoires', 'readonly', s => s.getAll()),
  saveRep: r => tx('repertoires', 'readwrite', s => s.put(r)),
  delRep: id => Promise.all([tx('repertoires', 'readwrite', s => s.delete(id)), tx('training', 'readwrite', s => s.delete(id))]),
  trainings: () => tx('training', 'readonly', s => s.getAll()),
  saveTraining: r => tx('training', 'readwrite', s => s.put(r))
};
