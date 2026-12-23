// A book scanned with Bookscan, opened on the board: index.html?lesson=<lesson.json>&id=<book>&pages=<page photo address>
import { store } from './store.js';
import { pushSegs } from './extract.js';
import { posKey } from './parser.js';

// lesson.json (written by bookscan/chess.py) -> the blocks the parser reads
export function lessonBlocks(lesson) {
  const out = [];
  for (const b of lesson.blocks) {
    const extra = { page: b.page, key: b.key };
    if (b.src) {
      out.push({ t: b.t, text: b.fen ? 'Diagram' : '', bold: [], fen: b.fen, src: b.src, check: b.check, flipped: b.flipped, scanned: true, ...extra });
    } else pushSegs(out, b.t, b.segs, {}, extra);
  }
  return out;
}

// The stored copy if the scan hasn't changed, otherwise a new one that keeps what was set by hand.
export async function openLesson(q, { parse }) {
  const url = new URL(q.get('lesson'), location.href);
  if (url.origin !== location.origin) throw new Error('that address is not on this device');
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('its lesson file is missing. Digitize the book again');
  const lesson = await res.json();
  if (lesson.format !== 'bookscan-lesson') throw new Error('its lesson file is not readable');
  const id = 'scan-' + q.get('id');
  const old = await store.get(id).catch(() => null);
  const where = { title: lesson.title, base: new URL('.', url).pathname, pages: q.get('pages') || '' };
  if (old && old.version === lesson.version) return { rec: Object.assign(old, where), fresh: false };
  const blocks = lessonBlocks(lesson);
  const rec = { id, author: '', kind: 'scan', version: lesson.version, blocks, settings: { lang: '', custom: {}, overrides: {} }, added: Date.now(), ...where };
  if (old) {
    // positions set by hand follow their diagram (page and place on the page), not its number in the book
    const at = new Map(blocks.map((b, i) => [b.key, i]));
    for (const [i, fen] of Object.entries(old.settings.overrides)) {
      const j = at.get(old.blocks[i]?.key);
      if (j !== undefined && blocks[j].src) rec.settings.overrides[j] = fen;
    }
    rec.settings.lang = old.settings.lang; rec.settings.custom = old.settings.custom; rec.added = old.added;
    rec.moved = parse(old);
  }
  return { rec, fresh: true };
}

// Training records are kept per game and move number, which shift when a page or a diagram is
// corrected. Carry them over to the same position in the new reading.
export function moveProgress(before, after, progress) {
  const find = key => {
    const [g, n] = String(key).split(':').map(Number);
    const node = before.games[g]?.byId.get(n); if (!node) return null;
    const hits = after.index.get(posKey(node.fen)) || [];
    const title = before.games[g].title;
    const hit = hits.find(([gi]) => after.games[gi].title === title) || hits[0];
    return hit ? hit.join(':') : null;
  };
  for (const kind of ['ex', 'drill']) {
    const next = {};
    for (const [k, v] of Object.entries(progress[kind] || {})) { const to = find(k); if (to && !next[to]) next[to] = v; }
    progress[kind] = next;
  }
  const guess = {};
  for (const [g, v] of Object.entries(progress.guess || {})) {
    const title = before.games[g]?.title;
    const hit = after.games[g]?.title === title ? after.games[g] : after.games.find(x => x.title === title);
    if (hit) guess[hit.id] = v;
  }
  progress.guess = guess;
}
