// The library as one list: books on this device and PGN files on the NAS (or in a folder of the phone), wherever they lie there.
// The reader's own folders, saved views and order are kept here, apart from the books themselves.
import { commentKey } from './comments.js';
import { titleOf, cleanTitle } from './collection.js';

const TYPES = { pgn: 'PGN', epub: 'EPUB', pdf: 'PDF', scan: 'Scanned book', text: 'Text' };
// what can be sorted by, and the direction that is the usual one
export const FIELDS = {
  added: { name: 'Date added', dir: -1, ways: ['newest first', 'oldest first'], date: true, none: 'No date' },
  opened: { name: 'Last opened', dir: -1, ways: ['newest first', 'oldest first'], date: true, none: 'Not opened yet' },
  title: { name: 'Title', dir: 1, ways: ['A to Z', 'Z to A'] },
  type: { name: 'Type', dir: 1, ways: ['A to Z', 'Z to A'] },
  author: { name: 'Author', dir: 1, ways: ['A to Z', 'Z to A'], none: 'No author' },
  place: { name: 'Folder it lies in', dir: 1, ways: ['A to Z', 'Z to A'], none: 'Not in a folder' },
  size: { name: 'Size', dir: -1, ways: ['largest first', 'smallest first'], none: 'No size' }
};
export const ALL = { folder: '', type: '', state: '', sort: [['added', -1], ['title', 1]], headings: false };
export const newShelf = () => ({ folders: [], in: {}, views: [], now: { ...ALL } });
// what was saved by another version, or by hand, must not break the library
export function checkShelf(s) {
  const list = v => Array.isArray(v) ? v.filter(x => x && x.id && x.name) : [];
  const view = v => ({ ...ALL, ...v, sort: (Array.isArray(v?.sort) ? v.sort : []).filter(x => FIELDS[x?.[0]]).map(([f, d]) => [f, d < 0 ? -1 : 1]) });
  if (!s || typeof s !== 'object') return newShelf();
  const folders = list(s.folders), now = view(s.now || ALL);
  if (now.folder && !folders.some(f => f.id === now.folder)) now.folder = '';
  return { folders, in: s.in && typeof s.in === 'object' ? s.in : {}, views: list(s.views).map(view), now };
}
// folders and views of an imported library are added to the ones here; those with the same name are joined
export function mergeShelf(here, other) {
  const a = checkShelf(here), b = checkShelf(other), same = {};
  for (const f of b.folders) {
    const old = a.folders.find(x => x.id === f.id || x.name === f.name);
    if (old) same[f.id] = old.id; else { a.folders.push(f); same[f.id] = f.id; }
  }
  for (const [book, l] of Object.entries(b.in)) a.in[book] = [...new Set([...(a.in[book] || []), ...l.map(id => same[id]).filter(Boolean)])];
  for (const v of b.views) if (!a.views.some(x => x.id === v.id || x.name === v.name)) a.views.push({ ...v, folder: same[v.folder] || '' });
  return a;
}

// a PGN opened from a file has the file's name as its title
export const shownTitle = b => (b.kind === 'pgn' && cleanTitle(b.title)) || b.title;
export const nasId = path => 'nas-' + commentKey(path);
export function allBooks(books, files) {
  const left = new Map(books.map(b => [b.id, b])), out = [];
  const item = (b, f) => ({
    id: b?.id || nasId(f.path), title: b ? shownTitle(b) : titleOf(f.path), author: b?.author || '', type: b ? TYPES[b.kind] || 'Text' : 'PGN',
    added: f ? (f.added || f.changed) * 1000 : b.added, opened: b?.opened || 0, size: f?.size || b?.nas?.size || 0,
    place: (f || b.nas)?.path?.split('/').slice(0, -1).join(' › ') || '', book: b, file: f
  });
  for (const f of files) { const id = nasId(f.path); out.push(item(left.get(id), f)); left.delete(id); }
  for (const b of left.values()) out.push(item(b));
  return out;
}

const plain = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/_+/g, ' ');
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const day = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export function dayName(t, now = Date.now()) {
  const ago = Math.round((day(now) - day(t)) / 864e5);
  return ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}
function headingOf(x, field, now) {
  const v = x[field], F = FIELDS[field];
  if (!v) return F.none || '';
  if (F.date) return dayName(v, now);
  if (field === 'title') { const c = plain(v).match(/[\p{L}\p{N}]/u)?.[0] || '#'; return /\p{N}/u.test(c) ? '0–9' : c.toUpperCase(); }
  if (field === 'size') return v >= 1e6 ? 'Over 1 MB' : v >= 1e5 ? '100 KB to 1 MB' : 'Under 100 KB';
  return v;
}
// -> [[heading, books], ...]; one group with an empty heading when there are no headings.
// Dates count by the day while something else decides after them, or the later ones would never matter.
export function arrange(items, view, shelf, find = '', now = Date.now()) {
  const words = plain(find).split(/\s+/).filter(Boolean);
  const list = items.filter(x => {
    if (view.folder && !(shelf.in[x.id] || []).includes(view.folder)) return false;
    if (view.type && x.type !== view.type) return false;
    if (view.state && (view.state === 'opened') !== !!x.opened) return false;
    if (!words.length) return true;
    const text = plain(`${x.title} ${x.author} ${x.place}`);
    return words.every(w => text.includes(w));
  });
  const keys = view.sort.map(([f, d], i) => [f, d, FIELDS[f].date && i < view.sort.length - 1]);
  const value = (x, [f, , byDay]) => byDay && x[f] ? day(x[f]) : x[f];
  list.sort((a, b) => {
    for (const k of keys) {
      const p = value(a, k), q = value(b, k);
      if (!p !== !q) return p ? -1 : 1;              // what is not known goes last either way
      const c = typeof p === 'string' ? order.compare(p, q) : p - q;
      if (c) return c * k[1];
    }
    return order.compare(a.title, b.title) || order.compare(a.id, b.id);
  });
  if (!view.headings || !keys.length) return list.length ? [['', list]] : [];
  const groups = new Map();
  for (const x of list) { const h = headingOf(x, keys[0][0], now); if (!groups.has(h)) groups.set(h, []); groups.get(h).push(x); }
  return [...groups];
}
