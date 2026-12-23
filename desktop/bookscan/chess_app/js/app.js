import { Chessground } from '../lib/chessground.js';
import { Chess } from '../lib/chess.js';
import { parseBook, makeExercises, mainline, nextOf, pathTo, posKey, NAG_TEXT, bookToPgn, gameToPgn, LANGS, START } from './parser.js';
import { readEpub, readPdf, suspectFigurines, fenInText } from './extract.js';
import { Engine } from './engine.js';
import { Analysis } from './analysis.js';
import { store } from './store.js';
import { SAMPLE, SAMPLE_TITLE, textToBlocks } from './sample.js';
import { Trainer } from './trainer.js';
import { platform } from './platform.js';
import * as notes from './notes.js';
import { Composer } from './composer.js';
import { exportLibrary, importLibrary, isLibrary } from './library.js';
import { openZip } from './zip.js';
import { openLesson, moveProgress } from './lesson.js';
import { commentKey } from './comments.js';
import { splitPgn, readPgn, decodePgn, looksLikePgn, MAX_GAMES } from './pgn.js';
import { batches, tidyBatches } from './tidy.js';
import { listFiles, readFile, titleOf as fileTitle, isSame, MAX_SIZE } from './collection.js';
import { RepView } from './repview.js';
import { openHelp, closeHelp } from './help.js';
import { FIELDS, ALL, checkShelf, allBooks, shownTitle, arrange, dayName, nasId } from './shelf.js';

{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } } };
if (self.pdfjsLib) self.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

const S = { rec: null, P: null, ex: [], g: null, node: null, orient: 'white', tab: 'book', sec: 0, sections: [], urls: [], engineOn: false, uid: 0, pdf: null };
let engine = null;
const trainer = new Trainer({ get S() { return S; }, setBoard, toast, esc, ls, contents: (...a) => contentsDialog(...a), goTo: (g, n) => { switchTab('book'); goTo(g, n, { follow: true }); }, getEngine, saveProgress: () => store.saveProgress(S.progress) });

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); }
function getEngine() { if (!engine) engine = new Engine(platform.engine); return engine; }

// ---------- capabilities (downloads, asking Claude) ----------
const syncPlatform = () => {
  $('#dlPgn').hidden = !platform.canSave;
  for (const el of document.querySelectorAll('[data-needs-save]')) el.hidden = !platform.canSave;
  $('#tidyRow').hidden = !platform.tidy; $('#tidyHint').hidden = !!platform.tidy || !platform.inBookscan;
  if (S.rec && platform.readDiagram) renderSection();
};
platform.onChange(syncPlatform);
queueMicrotask(syncPlatform);

// ---------- board ----------
const cg = Chessground($('#board'), {
  coordinates: true, animation: { enabled: true, duration: 180 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, events: { after: onBoardMove } },
  premovable: { enabled: false }, drawable: { enabled: true }
});
new ResizeObserver(() => cg.redrawAll()).observe($('#board'));
document.addEventListener('cb-shapes', e => cg.setAutoShapes(e.detail));
function dests(c) { const m = new Map(); for (const mv of c.moves({ verbose: true })) { if (!m.has(mv.from)) m.set(mv.from, []); m.get(mv.from).push(mv.to); } return m; }
function setBoard(fen, { last, shapes = [], movable = 'turn', orient } = {}) {
  let c; try { c = new Chess(fen); } catch { return; }
  const turn = c.turn() === 'w' ? 'white' : 'black';
  if (orient) S.orient = orient;
  const color = movable === 'turn' ? turn : movable;
  cg.set({ fen, turnColor: turn, lastMove: last, check: c.inCheck() ? turn : false, orientation: S.orient, movable: { color: color || undefined, dests: color ? dests(c) : new Map() } });
  cg.setAutoShapes(shapes);
}
function lastOf(n) {
  if (!n || !n.parent) return undefined;
  if (!n.ft) { try { const c = new Chess(n.parent.fen); const m = c.move(n.san); n.ft = [m.from, m.to]; } catch { n.ft = []; } }
  return n.ft.length ? n.ft : undefined;
}
function onBoardMove(orig, dest) {
  if (S.tab === 'train' && trainer.active) { trainer.onMove(orig, dest); return; }
  if (!S.node) return;
  const c = new Chess(S.node.fen);
  let m; try { m = c.move({ from: orig, to: dest, promotion: 'q' }); } catch { setBoard(S.node.fen, { last: lastOf(S.node) }); return; }
  playMove(m.san);
}
// Played on the board, or tapped in a line of the engine
function playMove(san) {
  const from = S.node, n = from.kids.find(k => k.san === san) || addMove(S.g, from, san); if (!n) return false;
  if (composer.open) composer.played(notes.pathOf(from), n.san);
  goTo(S.g, n, { follow: true });
  return true;
}
// A move of the reader's own. It is gone with the page unless it is kept (notes.js)
function addMove(g, parent, san) {
  const c = new Chess(parent.fen); let m; try { m = c.move(san); } catch { return null; }
  const n = { id: 'u' + (++S.uid), parent, san: m.san, fen: c.fen(), ply: parent.ply + 1, nags: [], comment: '', kids: [], user: true, refs: [], ft: [m.from, m.to] };
  parent.kids.push(n); g.byId.set(n.id, n);
  return n;
}
const nodeId = v => /^u/.test(v) ? v : +v;

// ---------- repertoires ----------
const reps = new RepView({
  S, $, esc, ls, toast, openDialog, closeDialog, getEngine, miniBoard, showView,
  sync: platform.sync,
  save: (...a) => platform.save(...a), keepAwake: on => platform.keepAwake(on),
  // a PGN file whose games go straight into a repertoire
  readGames: async f => {
    const title = f.name.replace(/\.(pgn|txt)$/i, ''), { book } = readPgn(decodePgn(new Uint8Array(await f.arrayBuffer())), title);
    if (!book.linked) throw new Error('There are no chess moves in it');
    return { title, games: book.games };
  },
  splitGames: async f => splitPgn(decodePgn(new Uint8Array(await f.arrayBuffer()))).filter(g => g.moves.some(t => t.k === 'move')),
  openInBook: async (src, fen, san) => {
    const rec = src.book && await store.get(src.book).catch(() => null);
    if (!rec) return toast(`${src.title} is not on this device`);
    await openStored(rec.id, rec); switchTab('book');
    const hits = (S.P.index.get(posKey(fen)) || []).map(([g, n]) => [S.P.games[g], S.P.games[g].byId.get(n).kids.find(k => k.san === san)]).filter(h => h[1]);
    const hit = hits.find(([g]) => g.title === src.game) || hits[0];
    if (hit) goTo(hit[0], hit[1]);
    S.fromRep = true;      // Back returns to the repertoire
  }
});

// ---------- the bar between board and text (phones and small windows) ----------
// Pulled up the text gets more room, pulled down the board does. Kept as a share of the window's height.
{
  const root = document.documentElement, bars = document.querySelectorAll('.splitter');
  const set = (v, keep) => { if (v) root.style.setProperty('--split', v * 100 + 'dvh'); else root.style.removeProperty('--split'); if (keep) ls.set('split', v); };
  set(ls.get('split', null));
  for (const bar of bars) {
    const box = bar.parentElement.querySelector('.boardBox'), text = bar.parentElement.querySelector('.sideCol');
    const size = h => {      // the board can't get wider than the window, and the text keeps its first lines
      const most = Math.min(box.parentElement.clientWidth, box.offsetWidth + text.offsetHeight - 110);
      return Math.max(120, Math.min(most, h)) / innerHeight;
    };
    let from = null;
    bar.addEventListener('pointerdown', e => { from = { y: e.clientY, h: box.offsetWidth }; bar.setPointerCapture(e.pointerId); e.preventDefault(); });
    bar.addEventListener('pointermove', e => { if (from) { from.v = size(from.h + e.clientY - from.y); set(from.v); } });
    const end = () => { if (from?.v) ls.set('split', from.v); from = null; };
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
    bar.addEventListener('dblclick', () => set(null, true));
    bar.addEventListener('keydown', e => { const d = { ArrowUp: -24, ArrowDown: 24 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); set(size(box.offsetWidth + d), true); } });
  }
}

// ---------- hero board on the library page ----------
const hero = Chessground($('#heroBoard'), { viewOnly: true, coordinates: false, fen: 'r1b1kb1r/p2nqppp/2p2n2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR3R b kq - 1 11' });
new ResizeObserver(() => hero.redrawAll()).observe($('#heroBoard'));

// ---------- library ----------
let shelf = checkShelf(ls.get('shelf', null)), nasFiles = platform.source ? ls.get('nasFiles', null) || [] : [], nasAsked = 0, nasThere = false;
let items = [], shown = [], limit = 0, picked = null;      // picked: the ids ticked while choosing several books
const saveShelf = () => ls.set('shelf', shelf);
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const kb = n => n < 1e6 ? Math.max(1, Math.round(n / 1000)) + ' KB' : (n / 1e6).toFixed(1) + ' MB';
const PIECES = [[/endgame|ending|endspiel|finale?s?\b/i, 'king'], [/tactic|combination|mate|puzzle|attack|taktik|tattic/i, 'queen'], [/strateg|positional|pawn structure|middlegame/i, 'bishop'],
  [/opening|repertoire|gambit|defen[cs]e|sicilian|indian|french|caro|english|italian|spanish|lopez/i, 'pawn']];
function cover(title) {
  let h = 0; for (const c of title) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<span class="cover cg-wrap" style="--h:${h % 360}" aria-hidden="true"><piece class="${PIECES.find(([re]) => re.test(title))?.[1] || ['knight', 'rook'][h % 2]} white"></piece></span>`;
}
const PAGE = 120;
async function renderLibrary() {
  items = allBooks((await store.list().catch(() => [])) || [], nasFiles);
  $('#shelf').hidden = !items.length && !nasThere;
  $('#add').hidden = items.length > 0 && $('#addBtn').getAttribute('aria-expanded') !== 'true';
  const last = items.filter(x => x.opened).sort((a, b) => b.opened - a.opened)[0];
  $('#resume').hidden = !last;
  if (last) { $('#resume').dataset.id = last.id; $('#resume').innerHTML = `${cover(last.title)}<span class="bookText"><small>Carry on with</small><b>${esc(last.title)}</b><small>${esc(ls.get('pos:' + last.id, null)?.title || '')}</small></span><span class="go" aria-hidden="true">›</span>`; }
  await reps.load(); reps.renderList();
  renderKeep();
  renderShelf();
}
const sortText = v => v.sort.map(([f]) => FIELDS[f].name).join(', then ') || 'Title';
function renderShelf(more) {
  const v = shelf.now, find = $('#find').value, count = id => items.filter(x => (shelf.in[x.id] || []).includes(id)).length;
  const chip = (kind, id, name, on, n = '') => `<button type="button" class="chipBtn" data-${kind}="${esc(id)}" aria-pressed="${!!on}">${esc(name)}${n === '' ? '' : ` <span>${n}</span>`}</button>`;
  $('#chips').innerHTML = chip('folder', '', 'All books', !v.folder && !v.id, items.length)
    + shelf.folders.map(f => chip('folder', f.id, f.name, !v.id && v.folder === f.id, count(f.id))).join('')
    + shelf.views.map(w => chip('view', w.id, '★ ' + w.name, v.id === w.id)).join('')
    + '<button type="button" class="chipBtn new" data-new>+ New folder</button>';
  const on = $('#chips [aria-pressed=true]'); if (on && !more) $('#chips').scrollLeft = on.offsetLeft - $('#chips').offsetLeft - 60;
  $('#sortBtn').textContent = 'Sort: ' + sortText(v) + (v.type || v.state ? ' · filtered' : '');
  $('#editBtn').hidden = !v.folder && !v.id; $('#editBtn').textContent = v.id ? 'Edit view' : 'Edit folder';
  if (!more) limit = PAGE;
  const groups = arrange(items, v, shelf, find);
  shown = groups.flatMap(g => g[1]);
  let left = limit;
  $('#books').innerHTML = groups.map(([h, l]) => {
    const part = l.slice(0, Math.max(0, left)); left -= part.length;
    return part.length ? `${h ? `<h3 class="shelfGroup">${esc(h)} <span>${l.length}</span></h3>` : ''}<div class="books">${part.map(x => bookRow(x, v)).join('')}</div>` : '';
  }).join('') || `<div class="empty">${find ? 'Nothing found.' : v.folder && !v.id ? 'This folder is empty. Go to All books, tap Select, tick the books you want and put them in here.' : items.length ? 'No books match this view.' : 'No books yet.'}</div>`;
  $('#pickBtn').setAttribute('aria-pressed', String(!!picked)); $('#pickBtn').textContent = picked ? 'Done' : 'Select';
  $('#pickBar').hidden = !picked;
  if (picked) { $('#pickNum').textContent = `${picked.size} selected`; $('#pickFile').disabled = !picked.size; }
}
function bookRow(x, v) {
  const main = v.sort[0]?.[0], facts = [x.type];
  if (x.author) facts.push(x.author);
  if (main === 'opened' ? x.opened : x.added) facts.push(main === 'opened' ? 'opened ' + dayName(x.opened).replace(/^[TY]/, c => c.toLowerCase()) : 'added ' + dayName(x.added).replace(/^[TY]/, c => c.toLowerCase()));
  if (main === 'size' && x.size) facts.push(kb(x.size));
  if (main === 'place' && x.place && !v.headings) facts.push(x.place);
  const state = x.book && x.file && !isSame(x.book, x.file) ? `Changed ${platform.source?.away ? 'on ' : 'in '}${platform.source?.where}` : '';
  return `<div class="book${picked?.has(x.id) ? ' picked' : ''}" data-id="${esc(x.id)}">
    <button type="button" class="bookOpen" ${picked ? `aria-pressed="${picked.has(x.id)}"` : ''}>${cover(x.title)}<span class="bookText"><b>${esc(x.title)}</b><small>${esc(facts.join(' · '))}</small>${state ? `<small class="warn">${state}</small>` : ''}</span></button>
    ${picked ? `<span class="tick" aria-hidden="true">${picked.has(x.id) ? '✓' : ''}</span>` : '<button type="button" class="bookMenu" aria-label="Folders and more">⋮</button>'}</div>`;
}
const openItem = x => { if (x) x.file ? openNas(x.file) : openStored(x.id); };
$('#books').addEventListener('click', e => {
  const el = e.target.closest('.book'), x = el && items.find(b => b.id === el.dataset.id); if (!x) return;
  if (picked) { if (!picked.delete(x.id)) picked.add(x.id); renderShelf(true); }
  else if (e.target.closest('.bookMenu')) bookMenu([x]);
  else openItem(x);
});
$('#resume').onclick = () => openItem(items.find(x => x.id === $('#resume').dataset.id));
new IntersectionObserver(l => { if (l.some(x => x.isIntersecting) && shown.length > limit) { limit += PAGE; renderShelf(true); } }, { rootMargin: '600px' }).observe($('#booksEnd'));
$('#find').addEventListener('input', () => { clearTimeout(renderShelf.wait); renderShelf.wait = setTimeout(renderShelf, 150); });
$('#addBtn').onclick = () => { const on = $('#addBtn').getAttribute('aria-expanded') !== 'true'; $('#addBtn').setAttribute('aria-expanded', String(on)); $('#add').hidden = !on; if (on) scrollTo({ top: 0 }); };
$('#chips').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if ('new' in b.dataset) return nameDialog('New folder', '', name => { shelf.now = { ...shelf.now, id: undefined, folder: addFolder(name) }; });
  if (b.dataset.view) shelf.now = structuredClone(shelf.views.find(w => w.id === b.dataset.view));
  else { const { id, name, ...now } = shelf.now; shelf.now = id ? { ...ALL, folder: b.dataset.folder } : { ...now, folder: b.dataset.folder }; }
  saveShelf(); renderShelf();
});
function addFolder(name) {
  const old = shelf.folders.find(f => f.name.toLowerCase() === name.toLowerCase()); if (old) return old.id;
  const f = { id: newId('f'), name }; shelf.folders.push(f); return f.id;
}
function nameDialog(title, value, done, extra = '') {
  openDialog(`<h2>${esc(title)}</h2><form id="nameForm"><input id="nameIn" type="text" maxlength="60" value="${esc(value)}" placeholder="Name" aria-label="Name"><div class="row"><button class="btn primary" type="submit">Save</button>${extra}<button class="btn" data-close type="button">Cancel</button></div></form>`);
  $('#nameForm').onsubmit = e => { e.preventDefault(); const n = $('#nameIn').value.trim(); if (!n) return; closeDialog(); done(n); saveShelf(); renderShelf(); };
}
$('#editBtn').onclick = () => {
  const v = shelf.now, view = !!v.id, id = v.id || v.folder, list = view ? shelf.views : shelf.folders, it = list.find(x => x.id === id); if (!it) return;
  nameDialog(view ? 'Edit view' : 'Edit folder', it.name, n => { it.name = n; if (view) v.name = n; }, `<button id="delIt" class="btn" type="button">Delete ${view ? 'view' : 'folder'}</button>`);
  $('#delIt').onclick = () => {
    list.splice(list.indexOf(it), 1);
    if (!view) { for (const k of Object.keys(shelf.in)) { shelf.in[k] = shelf.in[k].filter(f => f !== id); if (!shelf.in[k].length) delete shelf.in[k]; } for (const w of shelf.views) if (w.folder === id) w.folder = ''; }
    shelf.now = { ...ALL }; saveShelf(); closeDialog(); renderShelf(); toast(view ? 'View deleted' : 'Folder deleted. Its books are still in All books.');
  };
};
// Which folders one or more books are in, and for one book what else can be done with it
function bookMenu(list) {
  const one = list.length === 1 && !picked ? list[0] : null, inAll = id => list.every(x => (shelf.in[x.id] || []).includes(id));
  openDialog(`<h2>${one ? esc(one.title) : `${list.length} book${list.length === 1 ? '' : 's'}`}</h2>
    ${one ? `<p class="muted small">${esc([one.type, one.book?.stats && `${one.book.stats.games} games, ${one.book.stats.moves} moves`, one.size && kb(one.size), one.file ? `${platform.source.tag}: ` + one.file.path : 'On this device'].filter(Boolean).join(' · '))}</p>` : ''}
    <form id="inForm"><b>Folders</b>${shelf.folders.map(f => `<label class="check"><input type="checkbox" value="${esc(f.id)}" ${inAll(f.id) ? 'checked' : ''}> ${esc(f.name)}</label>`).join('')}
    <input id="inNew" type="text" maxlength="60" placeholder="New folder" aria-label="New folder">
    <div class="row"><button class="btn primary" type="submit">Save</button><button class="btn" data-close type="button">Cancel</button>${one?.book ? `<button id="delBook" class="btn" type="button">${one.file ? 'Remove the copy on this device' : 'Remove'}</button>` : ''}</div></form>`, { focus: false });
  $('#inForm').onsubmit = e => {
    e.preventDefault();
    const boxes = [...document.querySelectorAll('#inForm input[type=checkbox]')], name = $('#inNew').value.trim();
    const changed = boxes.filter(b => b.checked !== b.defaultChecked).map(b => [b.value, b.checked]);
    if (name) changed.push([addFolder(name), true]);
    for (const x of list) {
      const s = new Set(shelf.in[x.id]); for (const [id, on] of changed) if (on) s.add(id); else s.delete(id);
      if (s.size) shelf.in[x.id] = [...s]; else delete shelf.in[x.id];
    }
    picked = null; saveShelf(); closeDialog(); renderShelf(true);
  };
  if ($('#delBook')) $('#delBook').onclick = async e => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'Tap again: training progress is lost too'; return; }
    await store.del(one.id); if (!one.file) { delete shelf.in[one.id]; saveShelf(); }
    closeDialog(); toast('Removed from this device'); renderLibrary();
  };
}
$('#pickBtn').onclick = () => { picked = picked ? null : new Set(); renderShelf(true); };
$('#pickAll').onclick = () => { picked = new Set(shown.map(x => x.id)); renderShelf(true); };
$('#pickFile').onclick = () => bookMenu(items.filter(x => picked.has(x.id)));
// The order: any number of steps, the first one counts most. With a filter it can be kept as a view.
$('#sortBtn').onclick = () => {
  const d = structuredClone(shelf.now); if (!d.sort.length) d.sort = [['title', 1]];
  const types = [...new Set(items.map(x => x.type))].sort();
  const option = (v, t, on) => `<option value="${esc(v)}" ${on ? 'selected' : ''}>${esc(t)}</option>`;
  const draw = () => {
    openDialog(`<h2>Sort and filter</h2><div class="steps">${d.sort.map(([f, dir], i) => `<div class="sortStep" data-i="${i}"><span class="muted">${i ? 'then by' : 'First by'}</span>
      <select data-field aria-label="Sort by">${Object.entries(FIELDS).filter(([k]) => k === f || !d.sort.some(s => s[0] === k)).map(([k, F]) => option(k, F.name, k === f)).join('')}</select>
      <button type="button" class="ghost" data-dir>${FIELDS[f].ways[dir === FIELDS[f].dir ? 0 : 1]}</button>
      <button type="button" class="ghost" data-up aria-label="Move up" ${i ? '' : 'disabled'}>↑</button><button type="button" class="ghost" data-drop aria-label="Remove" ${d.sort.length > 1 ? '' : 'disabled'}>✕</button></div>`).join('')}</div>
      ${d.sort.length < Object.keys(FIELDS).length ? '<div class="row"><button id="sMore" class="btn" type="button">+ Then by…</button></div>' : ''}
      <label class="check"><input id="sHead" type="checkbox" ${d.headings ? 'checked' : ''}> Show headings for the first one</label>
      <div class="row filters"><label>Show <select id="sState">${option('', 'all books', !d.state) + option('opened', 'opened books', d.state === 'opened') + option('new', 'books not opened yet', d.state === 'new')}</select></label>
      ${types.length > 1 || d.type ? `<label>Type <select id="sType">${option('', 'any', !d.type) + [...new Set([...types, d.type])].filter(Boolean).map(t => option(t, t, t === d.type)).join('')}</select></label>` : ''}</div>
      <div class="row"><button id="sOk" class="btn primary" type="button">${d.id ? 'Save view' : 'Apply'}</button><button id="sView" class="btn" type="button">Save as a new view</button><button class="btn" data-close type="button">Cancel</button></div>`, { focus: false });
    $('#sHead').onchange = e => { d.headings = e.target.checked; };
    $('#sState').onchange = e => { d.state = e.target.value; };
    if ($('#sType')) $('#sType').onchange = e => { d.type = e.target.value; };
    if ($('#sMore')) $('#sMore').onclick = () => { const k = Object.keys(FIELDS).find(f => !d.sort.some(s => s[0] === f)); d.sort.push([k, FIELDS[k].dir]); draw(); };
    for (const el of document.querySelectorAll('.sortStep')) {
      const i = +el.dataset.i;
      el.querySelector('[data-field]').onchange = e => { d.sort[i] = [e.target.value, FIELDS[e.target.value].dir]; draw(); };
      el.querySelector('[data-dir]').onclick = () => { d.sort[i][1] *= -1; draw(); };
      el.querySelector('[data-up]').onclick = () => { d.sort.splice(i - 1, 0, ...d.sort.splice(i, 1)); draw(); };
      el.querySelector('[data-drop]').onclick = () => { d.sort.splice(i, 1); draw(); };
    }
    $('#sOk').onclick = () => { shelf.now = d; if (d.id) shelf.views = shelf.views.map(w => w.id === d.id ? structuredClone(d) : w); saveShelf(); closeDialog(); renderShelf(); };
    $('#sView').onclick = () => nameDialog('Name this view', '', name => { shelf.now = { ...d, id: newId('v'), name }; shelf.views.push(structuredClone(shelf.now)); });
  };
  draw();
};

function showView(v) {
  if (v !== 'study') composer.close();
  document.body.classList.toggle('studying', v !== 'library');
  if (v !== 'study') setReading(false);
  $('#library').hidden = v !== 'library'; $('#study').hidden = v !== 'study'; $('#rep').hidden = v !== 'rep';
  $('#settingsBtn').hidden = v === 'library';
  if (v !== 'rep') reps.stopCheck();
  if (engine) engine.stop();
  if (v === 'study') { $('#bookTitle').textContent = S.rec?.title || ''; reps.mark(S.node); if (S.node) analyse(); }
  if (v === 'library') { picked = null; S.fromRep = false; reps.quit(); $('#bookTitle').textContent = ''; renderLibrary().then(() => reps.sync()); showNas(); }
  ls.set('view', v);
}
$('#homeBtn').onclick = () => showView('library');
// The phone's Back button: true if there was something to go back from in here
self.bookscanBack = () => {
  if (closeHelp()) return true;
  if (!$('#overlay').hidden) { if ($('#overlay').dataset.closable) closeDialog(); return true; }
  if (picked) { picked = null; renderShelf(true); return true; }
  if (composer.open) { composer.close(); return true; }
  if (closeReading()) return true;
  if (trainer.active && !$('#study').hidden) { trainer.quit(); return true; }
  if (!$('#rep').hidden) return reps.goBack();
  if ($('#study').hidden || new URLSearchParams(location.search).get('lesson')) return false;
  if (S.fromRep) { S.fromRep = false; showView('rep'); reps.render(); return true; }
  showView('library'); return true;
};

// ---------- import ----------
function progressDialog(title) {
  openDialog(`<h2>${esc(title)}</h2><div class="progress"><i id="pbar"></i></div><p id="pmsg" class="muted">Starting…</p>`, { closable: false });
  return (f, msg) => { const b = $('#pbar'); if (b) b.style.width = Math.round(f * 100) + '%'; const m = $('#pmsg'); if (m) m.textContent = msg; };
}
async function importFile(file) {
  if (/\.pgn(\.txt)?$/i.test(file.name) || /pgn/i.test(file.type) || (/\.txt$|^[^.]*$/i.test(file.name) && looksLikePgn(await file.slice(0, 4000).text()))) return importPgn(decodePgn(new Uint8Array(await file.arrayBuffer())), file.name.replace(/\.(pgn|txt)/gi, ''));
  if (/\.zip$/i.test(file.name) || file.type === 'application/zip') return openSaved(file);
  const kind = /\.pdf$/i.test(file.name) || file.type === 'application/pdf' ? 'pdf' : /\.epub$/i.test(file.name) || file.type === 'application/epub+zip' ? 'epub' : null;
  if (!kind) { toast(`${file.name}: only PGN, EPUB, PDF and .zip files can be opened`); return; }
  const prog = progressDialog(`Opening ${file.name}`);
  try {
    const res = kind === 'epub' ? await readEpub(file, { onProgress: prog }) : await readPdf(file, { onProgress: prog });
    prog(1, 'Finding the moves…');
    await new Promise(r => setTimeout(r, 30));
    const lang = detectLang(res.blocks);
    const rec = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), title: res.title, author: res.author, kind, blocks: res.blocks, pdfData: res.pdfData, settings: { lang, custom: {}, overrides: {} }, added: Date.now() };
    await saveRec(rec);
    closeDialog();
    await openBook(rec.id, rec);
    const sus = suspectFigurines(res.blocks);
    if (sus.length) { toast('Some piece symbols in this book use a special font. Map them in Book settings.', 6000); }
  } catch (err) {
    console.error(err);
    openDialog(`<h2>Could not open ${esc(file.name)}</h2><p>${esc(err.message || err)}</p><p class="muted">Scanned PDFs (pictures of pages, without a text layer) can't be read yet.</p><div class="row"><button class="btn" data-close type="button">Close</button></div>`);
  }
}
$('#tidyFirst').checked = ls.get('tidyFirst', false);
$('#tidyFirst').onchange = () => ls.set('tidyFirst', $('#tidyFirst').checked);
async function importPgn(text, name, nas) {
  const prog = progressDialog(`Opening ${name}`); prog(.5, 'Reading the games…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const { blocks, book, total } = readPgn(text, name);
    if (!book.linked && !book.games.some(g => g.tags.FEN)) throw new Error('There are no chess moves in it');
    const old = nas && await store.get(nas.id).catch(() => null);
    const before = old && parse(old);
    const rec = old ? Object.assign(old, { pgn: text, blocks, nas }) : { id: nas?.id || 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), title: name, author: '', kind: 'pgn', pgn: text, blocks, settings: { lang: 'en', custom: {}, overrides: {} }, added: Date.now(), ...(nas ? { nas } : {}) };
    if (before) { const p = await store.progress(rec.id); moveProgress(before, parse(rec), p); await store.saveProgress(p); }
    await saveRec(rec); closeDialog();
    if (platform.tidy && $('#tidyFirst').checked) await tidyBook(rec);
    await openBook(rec.id, rec);
    if (total > MAX_GAMES) toast(`This file has ${total} games. The first ${MAX_GAMES} were opened.`, 7000);
  } catch (err) {
    console.error(err);
    openDialog(`<h2>Could not open ${esc(name)}</h2><p>${esc(err.message || err)}</p><div class="row"><button class="btn" data-close type="button">Close</button></div>`);
  }
}
// Claude rewrites the comments, a batch at a time. Each batch is saved as it comes, so stopping loses nothing.
async function tidyBook(rec) {
  const { comments } = readPgn(rec.pgn, rec.title, { collect: true });
  const all = batches(comments), todo = batches(comments.filter(c => !(c.key in (rec.tidy || {}))));
  if (!todo.length) { toast('Claude has already tidied the text of this file'); return; }
  let stop = false, failed = null;
  openDialog(`<h2>Claude is tidying the text</h2><div class="progress"><i id="pbar"></i></div><p id="pmsg" class="muted">Starting…</p>
    <p class="muted small">Only the comments are sent, never the games. A whole course can take a while: keep this open. You can stop at any time and carry on later from the book's Settings.</p>
    <div class="row"><button id="tStop" class="btn" type="button">Stop and open the book</button></div>`, { closable: false });
  const stopped = new Promise(r => { $('#tStop').onclick = () => { stop = true; r(); }; });
  const show = left => { const d = all.length - left; if (stop || !$('#pbar')) return; $('#pbar').style.width = Math.round(d / all.length * 100) + '%'; $('#pmsg').textContent = `${d} of ${all.length} parts done`; };
  show(todo.length);
  rec.tidy = rec.tidy || {};
  const run = tidyBatches(todo, platform.tidy, {
    stopped: () => stop,
    onBatch: async (texts, left) => { Object.assign(rec.tidy, texts); await store.put(rec); show(left); }
  }).catch(err => { failed = err; });
  await Promise.race([run, stopped]);
  closeDialog();
  if (failed) toast('Claude could not tidy all of the text: ' + (failed.message || failed) + ' You can carry on from the book\'s Settings.', 9000);
}
// ---------- the PGN folder on the NAS ----------
async function showNas(fresh) {
  if (!platform.source) return;
  const { where, choose } = platform.source;
  const ask = ++nasAsked, info = $('#shelfInfo');
  const say = (text, again) => { info.textContent = text + ' '; if (again) { const b = document.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = 'Look again'; b.onclick = () => showNas(true); info.append(b); } };
  say(nasFiles.length && !fresh ? '' : `Looking for PGN files ${choose ? 'in' : 'on'} ${where}…`);
  try {
    const got = await listFiles(fresh); if (ask !== nasAsked) return;
    nasFiles = got.files; ls.set('nasFiles', got.files.length ? got.files : null);
    if (!got.server) say('');
    else if (choose && !got.folder) say('The folder you chose can no longer be read. Choose it again.');
    else if (!got.folder) say('To see the PGN files of a folder on your NAS here, add it to the NAS\'s docker-compose.yml under "volumes", for example "- /volume1/Chess:/pgn:ro", and recreate the container.');
    else say(nasFiles.length ? `${nasFiles.length} from ${where}.` : choose ? 'There are no PGN files in your folder.' : 'There are no PGN files in the folder on your NAS yet.', true);
    nasThere = got.server;
    if (choose) $('#folderBtn').textContent = got.server ? 'Choose another folder' : 'Choose a folder with PGN files';
  } catch (err) {
    if (ask !== nasAsked) return;
    say(err.message + (nasFiles.length ? ' Books you opened before still open.' : ''), true);
  }
  await renderLibrary();
  if (platform.source.away && nasFiles.length && notHere().length) { const b = document.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = 'Download all'; b.onclick = () => $('#keepAll').click(); info.append(' ', b); }
}
async function openNas(file) {
  if (!file) return;
  const id = nasId(file.path), name = fileTitle(file.path), old = await store.get(id).catch(() => null);
  if (isSame(old, file)) return openStored(id, old);
  if (file.size > MAX_SIZE) { toast('This file is too big to open here. Split it into files of up to 40 MB.', 6000); return; }
  progressDialog(`Opening ${name}`)(.2, 'Getting the file…');
  try {
    const text = decodePgn(await readFile(file.path));
    await importPgn(text, name, { id, path: file.path, size: file.size, changed: file.changed });
  } catch (err) {
    closeDialog();
    if (old) { toast(`${err.message} Opened the copy on this device.`, 5000); return openStored(id, old); }
    toast(err.message, 6000);
  }
}

function detectLang(blocks) {
  const sample = blocks.slice(0, 1500);
  let best = 'en', bestN = -1;
  for (const k of Object.keys(LANGS)) {
    let n = 0; try { n = parseBook(sample, { lang: k }).linked; } catch { }
    if (n > bestN * 1.15) { best = k; bestN = n; }
  }
  return best;
}
async function saveRec(rec, P = parse(rec)) {
  rec.stats = { games: P.games.length, moves: P.linked, ex: makeExercises(P).length, unlinked: P.unlinked };
  await store.put(rec);
}
function applyCustom(blocks, custom) {
  const keys = Object.keys(custom || {}).filter(k => custom[k] !== undefined && custom[k] !== '?');
  if (!keys.length) return blocks;
  return blocks.map(b => {
    if (!b.text || !keys.some(k => b.text.includes(k))) return b;
    let text = ''; const map = [];
    for (let i = 0; i < b.text.length; i++) { map[i] = text.length; const ch = b.text[i]; text += keys.includes(ch) ? custom[ch] : ch; }
    map[b.text.length] = text.length;
    return { ...b, text, bold: (b.bold || []).map(([s, e]) => [map[s], map[e]]) };
  });
}
function parse(rec) {
  if (rec.kind === 'pgn') { const r = readPgn(rec.pgn, rec.title, { tidy: rec.tidy }); rec.blocks = r.blocks; return r.book; }
  const blocks = applyCustom(rec.blocks, rec.settings.custom);
  return parseBook(blocks, { lang: rec.settings.lang, overrides: rec.settings.overrides, title: rec.title });
}

$('#fileIn').addEventListener('change', async e => { for (const f of e.target.files) await importFile(f); e.target.value = ''; });
let dragN = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragN++; document.body.classList.add('drag'); } });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; document.body.classList.remove('drag'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => { e.preventDefault(); dragN = 0; document.body.classList.remove('drag'); for (const f of e.dataTransfer.files) await importFile(f); });

// ---------- all books at once ----------
// Long work that can be stopped: work(show, stopped). What is done by then stays done.
async function longWork(title, work) {
  let stop = false;
  openDialog(`<h2>${esc(title)}</h2><div class="progress"><i id="pbar"></i></div><p id="pmsg" class="muted">Starting…</p><div class="row"><button id="lStop" class="btn" type="button">Stop</button></div>`, { closable: false });
  $('#lStop').onclick = e => { stop = true; e.target.disabled = true; e.target.textContent = 'Stopping…'; };
  platform.keepAwake(true);
  try { return await work((f, msg) => { if ($('#pbar')) { $('#pbar').style.width = Math.round(f * 100) + '%'; $('#pmsg').textContent = msg; } }, () => stop); }
  finally { platform.keepAwake(false); closeDialog(); }
}
const newRec = (id, title, pgn, more) => ({ id, title, author: '', kind: 'pgn', pgn, blocks: [], settings: { lang: 'en', custom: {}, overrides: {} }, added: Date.now(), ...more });
const notHere = () => items.filter(x => x.file && !isSame(x.book, x.file));
// Copies every PGN of the collection into this device's library, without opening them. A new file is only read when it
// is opened; for one that changed, the training record moves to the new version now.
async function keepAll(show, stopped) {
  const todo = notHere(), skipped = [];
  let done = 0, failed = 0;
  for (const [i, { file, title }] of todo.entries()) {
    if (stopped()) break;
    show(i / todo.length, `${i + 1} of ${todo.length}: ${title}`);
    if (file.size > MAX_SIZE) { skipped.push(`${title} (too big)`); continue; }
    try {
      const text = decodePgn(await readFile(file.path)), id = nasId(file.path), nas = { path: file.path, size: file.size, changed: file.changed };
      failed = 0;
      if (!looksLikePgn(text)) { skipped.push(`${title} (not a PGN)`); continue; }
      const old = await store.get(id).catch(() => null);
      if (old) {
        const before = parse(old), rec = Object.assign(old, { pgn: text, nas }), after = parse(rec), p = await store.progress(id);
        moveProgress(before, after, p); await store.saveProgress(p); await saveRec(rec, after);
      } else await store.put(newRec(id, fileTitle(file.path), text, { nas }));
      done++;
    } catch (err) {
      if (err?.name === 'QuotaExceededError') throw new Error('This device has no room left for more books.');
      skipped.push(`${title} (${err?.message || err})`);
      if (++failed === 3) throw new Error(`Stopped, because ${platform.source.where} did not answer: ${err?.message || err}`);
    }
  }
  return { done, skipped, left: stopped() ? todo.length - done - skipped.length : 0 };
}
const leftOut = l => l.length ? `<p>${l.length} left out:</p><ul class="small">${l.slice(0, 50).map(t => `<li>${esc(t)}</li>`).join('')}${l.length > 50 ? `<li>and ${l.length - 50} more</li>` : ''}</ul>` : '';
function tellSaved(file, skipped = []) {
  openDialog(`<h2>Your books are saved</h2><p>They are in the <b>Downloads</b> folder of this phone, in one file:</p><p><b>${esc(file.name)}</b></p><p class="muted small">Open the Files app (My Files on some phones) and choose Downloads. The Chess Books app opens this file as it is.</p>${leftOut(skipped)}<div class="row"><button id="savedShow" class="btn primary" type="button">Open Downloads</button><button id="savedShare" class="btn" type="button">Share</button><button class="btn" data-close type="button">Close</button></div>`);
  $('#savedShow').onclick = file.show; $('#savedShare').onclick = file.share;
}
function tellKept({ done, skipped, left }) {
  if (!skipped.length && left) return toast(`${done} books saved here, ${left} to go. Start it again to carry on.`, 5000);
  openDialog(`<h2>${done} book${done === 1 ? ' is' : 's are'} on this device</h2><p>You find ${done === 1 ? 'it' : 'them'} under <b>Your books</b>, also without a connection. They are kept inside the app, so there are no files to look for.</p>${leftOut(skipped)}<p class="muted small">Do you want files you can copy or share? Save them all as one .zip.</p><div class="row"><button class="btn primary" data-close type="button">OK</button><button id="keptZip" class="btn" type="button">Save all as files</button></div>`);
  $('#keptZip').onclick = () => { closeDialog(); $('#exportLib').click(); };
}
const failedDialog = (title, err) => openDialog(`<h2>${esc(title)}</h2><p>${esc(err?.message || err)}</p><div class="row"><button class="btn" data-close type="button">Close</button></div>`);
function renderKeep() {
  const n = notHere().length, all = nasFiles.length;
  $('#keepRow').hidden = !platform.source?.away || !all;
  $('#keepText').textContent = n ? `${all - n} of the ${all} PGN files on ${platform.source.where} are on this device. Get the rest to open them all without a connection. They are kept inside the app, under Your books.` : `All ${all} PGN files from ${platform.source?.where} are on this device, and open without a connection.`;
  $('#keepAll').hidden = !n; $('#keepAll').textContent = `Get ${n === all ? 'all' : 'the other'} ${n}`;
}
$('#keepAll').onclick = async () => {
  try { tellKept(await longWork('Downloading your books', keepAll)); } catch (err) { failedDialog('Not all books were downloaded', err); }
  renderLibrary();
};
$('#exportLib').onclick = async () => {
  let saved;
  try {
    const kept = await longWork('Saving all your books', async (show, stopped) => {
      const got = notHere().length ? await keepAll((f, m) => show(f / 2, m), stopped) : null;
      if (stopped()) return got;
      const to = await platform.saveStream(`chess-books-${new Date().toLocaleDateString('sv')}.zip`, 'application/zip');
      const sink = { write: b => { if (stopped()) throw new Error('Stopped'); return to.write(b); } };
      await exportLibrary(sink, (f, m) => show(got ? .5 + f / 2 : f, m), shelf);
      saved = await to.close();
      return got;
    });
    if (saved) tellSaved(saved, kept?.skipped);
    else if (kept?.skipped.length) tellKept(kept);
  } catch (err) { if (err?.message !== 'Stopped') failedDialog('Your books were not saved', err); }
  renderLibrary();
};
// A .zip: a library saved above, or just some PGN files packed together
async function openSaved(file) {
  try {
    const n = await longWork(`Opening ${file.name}`, async (show, stopped) => {
      const zip = await openZip(file);
      if (isLibrary(zip)) { const r = await importLibrary(zip, show, shelf); shelf = checkShelf(r.shelf); saveShelf(); return r.books || r.repertoires; }
      const pgns = zip.names.filter(x => /\.pgn$/i.test(x) && !/(^|\/)(\.|__MACOSX)/.test(x));
      if (!pgns.length) throw new Error('There are no PGN files in it');
      let n = 0;
      for (const [i, name] of pgns.entries()) {
        if (stopped()) break;
        show(i / pgns.length, `${i + 1} of ${pgns.length}: ${fileTitle(name)}`);
        const text = decodePgn(await zip.bytes(name)), id = 'zip-' + commentKey(name + '\n' + text);   // opened twice, it is still one book
        if (!looksLikePgn(text) || items.some(x => x.id === id)) continue;
        await store.put(newRec(id, fileTitle(name), text)); n++;
      }
      return n;
    });
    showView('library'); toast(n ? `${n} book${n === 1 ? '' : 's'} added` : 'These books were already here', 4000);
  } catch (err) { failedDialog(`Could not open ${file.name}`, err); renderLibrary(); }
}
$('#importLib').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) openSaved(f); });

// ---------- the chess app: its folder, files opened from other apps, updates ----------
if (platform.source?.choose) {
  $('#folderRow').hidden = false;
  $('#folderBtn').onclick = () => platform.source.choose();
  self.chessFolder = () => { nasFiles = []; showView('library'); showNas(true); };
}
if (platform.app) {
  const app = platform.app;
  document.title = $('#brandName').textContent = app.name;
  $('#about').hidden = false;
  $('#aboutText').textContent = `${app.name} ${app.version}. Everything works offline, and your books stay on this phone.`;
  $('#aboutSource').textContent = app.source;
  $('#shareApp').onclick = () => app.share();
  $('#helpBtn').hidden = $('#tutorialBtn').hidden = false;
  $('#tutorialBtn').onclick = () => openHelp('start');
  $('#helpBtn').onclick = () => openHelp(!$('#rep').hidden ? (reps.train || reps.tab === 'train' ? 'train' : 'look')
    : $('#study').hidden ? (items.length ? 'library' : 'start')
    : S.tab === 'moves' ? 'moves' : S.tab === 'train' ? 'exercises' : S.engineOn ? 'engine' : 'read');
  // Optional: a Bookscan server, for its PGN folder and to keep repertoires in step with other devices
  $('#nas').hidden = false; $('#nasForm').hidden = !!app.nas; $('#nasOff').hidden = !app.nas;
  $('#nas summary').textContent = app.nas ? 'Your NAS is connected' : 'Connect your NAS';
  $('#nasText').textContent = app.nas ? `${app.nas}. Its PGN files are in your books, and your repertoires and training stay in step with the other devices that use it. Everything also works without a connection.`
    : 'Not needed, everything works on this phone alone. If you run the Bookscan server on a NAS, its PGN folder can appear here, and your repertoires and training stay in step between your devices. Scan the QR code of the server with the camera app, or type the address and the token.';
  const connect = async (url, token) => {
    const b = $('#nasForm [type=submit]'); b.disabled = true; b.textContent = 'Connecting…';
    try { await app.connect(url, token); ls.set('nasFiles', null); location.reload(); }
    catch (err) { failedDialog('Not connected', err); }
    b.disabled = false; b.textContent = 'Connect';
  };
  $('#nasForm').onsubmit = e => { e.preventDefault(); connect($('#nasUrl').value, $('#nasToken').value); };
  $('#nasOff').onclick = e => {
    if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'Tap again to disconnect. Your books and repertoires stay here.'; return; }
    app.disconnect(); ls.set('nasFiles', null); location.reload();
  };
  $('#updates').hidden = false;
  const version = $('#updText').textContent = `You have version ${app.version}.`;
  let asked = false, offered = false;      // asked: by hand, so a failure is news. offered: there is a newer version
  $('#updCheck').onclick = () => { asked = true; app.check(); };
  for (const b of ['#updGo', '#updHead', '#updNow']) $(b).onclick = () => { asked = true; app.install(); };
  // called by the app: { state, version, percent, message }
  self.chessUpdate = u => {
    const busy = u.state === 'downloading' || u.state === 'installing', failed = u.state === 'failed';
    if (u.state === 'available') offered = true; else if (u.state === 'none') offered = false;
    const text = { checking: 'Looking for an update…', none: `${version} It is the latest.`, available: `Version ${u.version} is available.`, downloading: `Downloading version ${u.version}… ${u.percent}%`, installing: 'Installing…', failed: u.message }[u.state] || '';
    // without a connection the check at the start fails: that is no news
    $('#updText').textContent = failed && !asked ? version : u.state === 'available' ? `${version} ${text}` : text;
    $('#updBar').hidden = !offered; if (!(failed && !asked) && u.state !== 'checking') $('#updBarText').textContent = text;
    $('#updHead').hidden = !offered; $('#updHead').disabled = busy;      // also seen while a book is open
    $('#updHead').textContent = u.state === 'downloading' ? `${u.percent}%` : u.state === 'installing' ? 'Installing…' : 'Update';
    $('#updGo').hidden = busy; $('#updNow').hidden = !offered || busy; $('#updCheck').hidden = offered || busy;
    if (failed && asked && $('#library').hidden) toast(u.message, 6000);
  };
  // Files another app hands over ("Open with", "Share")
  self.chessIncoming = async () => {
    const link = self.ChessApp.pairingLink();
    if (link) {
      const url = new URL(link).searchParams.get('url') || '';
      openDialog(`<h2>Connect this server?</h2><p><b>${esc(url)}</b></p><p class="muted small">${app.nas ? `It takes the place of ${esc(app.nas)}. ` : ''}Only connect a server of your own: your repertoires and training are copied to it.</p><div class="row"><button id="nasYes" class="btn primary" type="button">Connect</button><button class="btn" data-close type="button">Cancel</button></div>`);
      $('#nasYes').onclick = () => { closeDialog(); connect(link, ''); };
    }
    for (const f of JSON.parse(self.ChessApp.incoming())) {
      try {
        const r = await fetch(f.url); if (!r.ok) throw new Error('The other app did not hand it over.');
        await importFile(new File([await r.blob()], f.name, { type: f.type }));
      } catch (err) { failedDialog(`Could not open ${f.name}`, err); }
    }
  };
}
$('#sampleBtn').onclick = () => openSample();
async function openSample() {
  const list = await store.list().catch(() => []);
  const ex = list?.find(b => b.sample);
  if (ex) return openBook(ex.id);
  const rec = { id: 'sample', sample: true, title: SAMPLE_TITLE, author: 'Written for this app', kind: 'text', blocks: textToBlocks(SAMPLE), settings: { lang: 'en', custom: {}, overrides: {} }, added: Date.now() };
  try { await saveRec(rec); } catch { }
  openBook(rec.id, rec);
}
$('#pasteBtn').onclick = () => {
  openDialog(`<h2>Paste text from a book</h2>
  <p class="muted small">Blank lines separate paragraphs. Lines starting with # or ## become chapter headings, **double stars** mark main-line moves, and a line "FEN: …" adds a diagram. A pasted PGN is recognised by its [Event "…"] lines.</p>
  <input id="pTitle" type="text" placeholder="Title" aria-label="Title">
  <textarea id="pText" aria-label="Text" placeholder="1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O …"></textarea>
  <div class="row"><button id="pGo" class="btn primary" type="button">Make lesson</button><button class="btn" data-close type="button">Cancel</button></div>`);
  $('#pGo').onclick = async () => {
    const text = $('#pText').value; if (!text.trim()) return;
    if (looksLikePgn(text)) return importPgn(text, $('#pTitle').value.trim() || 'Pasted games');
    const blocks = textToBlocks(text);
    const rec = { id: 'b' + Date.now().toString(36), title: $('#pTitle').value.trim() || 'Pasted text', author: '', kind: 'text', blocks, settings: { lang: detectLang(blocks), custom: {}, overrides: {} }, added: Date.now() };
    await saveRec(rec); closeDialog(); openBook(rec.id, rec);
  };
};

// ---------- dialogs ----------
function openDialog(html, { closable = true, focus = true } = {}) {
  $('#dialog').innerHTML = html; $('#overlay').hidden = false; $('#overlay').dataset.closable = closable ? '1' : '';
  if (focus) $('#dialog').querySelector('input,textarea,button')?.focus(); else $('#dialog').focus();
}
function closeDialog() { $('#overlay').hidden = true; $('#dialog').innerHTML = ''; }
$('#overlay').addEventListener('click', e => { if (e.target.closest('[data-close]') || (e.target.id === 'overlay' && $('#overlay').dataset.closable)) closeDialog(); });

// ---------- open a book ----------
// A whole course takes a few seconds on a phone: say so first
async function openStored(id, rec) {
  progressDialog('Opening')(.6, 'Setting up the moves…');
  await new Promise(r => setTimeout(r, 30));
  try { await openBook(id, rec); } finally { if (!$('#pbar')) return; closeDialog(); }
}
async function openBook(id, rec, P) {
  composer.close();
  rec = rec || await store.get(id);
  if (!rec) { toast('That book is no longer on this device'); return; }
  for (const u of S.urls) URL.revokeObjectURL(u); S.urls = [];
  S.rec = rec; S.pdf = null;
  S.P = P || parse(rec);
  S.ex = makeExercises(S.P);
  S.progress = await store.progress(rec.id).catch(() => ({ id: rec.id, ex: {}, drill: {}, guess: {} }));
  placeNotes();
  S.sections = buildSections(rec.blocks, rec.kind === 'pgn');
  rec.opened = Date.now();
  store.putMeta((({ blocks, pdfData, pgn, tidy, ...m }) => ({ ...m, blockCount: blocks.length }))(rec)).catch(() => { });
  $('#bookTitle').textContent = shownTitle(rec);
  $('#pageBtn').hidden = rec.kind !== 'pdf' && !rec.pages;
  showView('study');
  const st = S.P; $('#quality').textContent = `${st.games.length} games · ${st.linked} moves${st.unlinked ? ` · ${st.unlinked} unplaced` : ''}`;
  $('#quality').title = st.unlinked ? 'Unplaced moves are underlined with dots. They usually follow a diagram the app could not read: set its position to place them.' : '';
  const last = ls.get('pos:' + rec.id, null);
  S.sec = last?.sec ?? 0;
  renderSection();
  const g = (last && S.P.games[last.g]) || S.P.games[0];
  if (g) { const n = (last && g.byId.get(last.n)) || g.root; goTo(g, n, { follow: false }); if (last && n.parent) markText(true); }
  else { S.g = null; S.node = null; setBoard(START, { movable: false }); }
  trainer.reset();
  if (S.tab === 'train') trainer.render();
  ls.set('lastBook', rec.id);
}

// The contents of the book as a list to choose from: [[heading, [[value, title], ...]], ...]
function contentsDialog(title, groups, current, choose) {
  const all = groups.reduce((n, g) => n + g[1].length, 0);
  const rows = q => groups.map(([h, l]) => {
    const hit = l.filter(([, t]) => !q || `${h} ${t}`.toLowerCase().includes(q));
    return hit.length ? `${h ? `<h3>${esc(h)}</h3>` : ''}${hit.map(([v, t]) => `<button type="button" data-v="${v}" ${v === current ? 'aria-current="true"' : ''}>${esc(t)}</button>`).join('')}` : '';
  }).join('') || '<p class="muted">Nothing found.</p>';
  openDialog(`<div class="contentsHead"><h2>${esc(title)}</h2><button class="ghost" data-close type="button" aria-label="Close">✕</button></div>${all > 12 ? '<input id="cFind" type="search" placeholder="Search" aria-label="Search the contents">' : ''}<div id="cList" class="contentsList">${rows('')}</div>`, { focus: false });
  $('#cList').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
  if ($('#cFind')) $('#cFind').oninput = e => { $('#cList').innerHTML = rows(e.target.value.trim().toLowerCase()); };
  $('#cList').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { closeDialog(); choose(+b.dataset.v); } };
}
function gameGroups() {
  const groups = [];
  for (const g of S.P.games) { const h = S.P.course ? g.chapter : ''; if (groups.at(-1)?.[0] !== h) groups.push([h, []]); groups.at(-1)[1].push([g.id, g.title]); }
  return groups;
}
// Go to a section, or to one heading in it. In a PGN the board goes along to the game that starts there.
function toSection(i, block) {
  if (!S.sections[i]) return;
  S.sec = i; renderSection();
  const { start, end } = S.sections[i], g = S.rec.kind === 'pgn' && S.P.games.find(x => x.head >= (block ?? start) && x.head < end);
  if (g) goTo(g, g.root, { follow: false });
  const pane = $('#pane-book'), el = block > start && $(`#text [data-b="${block}"]`);
  pane.scrollTop = el ? pane.scrollTop + el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 70 : 0;
  savePos();
}

function buildSections(blocks, perGame) {
  let cuts = [];
  blocks.forEach((b, i) => { if (b.t === 'h1' || b.t === 'h2') cuts.push(i); });
  if (cuts.length > 80 && !perGame) cuts = cuts.filter(i => blocks[i].t === 'h1');
  if (!cuts.length || cuts[0] !== 0) cuts.unshift(0);
  const secs = [];
  for (let k = 0; k < cuts.length; k++) {
    const s = cuts[k], e = k + 1 < cuts.length ? cuts[k + 1] : blocks.length;
    const size = perGame ? 1000 : 300;
    for (let a = s; a < e; a += size) secs.push({ start: a, end: Math.min(e, a + size) });
  }
  // merge tiny sections into the next one
  const out = [];
  for (const s of secs) { const l = out[out.length - 1]; if (l && l.end - l.start < 2 && !perGame) l.end = s.end; else out.push({ ...s }); }
  for (const s of out) {
    const h = blocks.slice(s.start, s.end).find(b => /^h[1-3]$/.test(b.t));
    const pg = blocks[s.start]?.page;
    s.title = (h ? h.text : (blocks[s.start]?.text || 'Section')).slice(0, 80) + (pg ? ` (p. ${pg})` : '');
  }
  return out;
}

// ---------- book text ----------
function miniBoard(fen, extra = '') {
  const board = fen.split(' ')[0]; const rows = board.split('/');
  const names = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  let pcs = '';
  rows.forEach((r, y) => { let x = 0; for (const ch of r) { if (/\d/.test(ch)) x += +ch; else { pcs += `<piece class="${names[ch.toLowerCase()]} ${ch === ch.toUpperCase() ? 'white' : 'black'}" style="left:${x * 12.5}%;top:${y * 12.5}%"></piece>`; x++; } } });
  return `<div class="mini cg-wrap" ${extra}><cg-board></cg-board>${pcs}</div>`;
}
function blockHtml(b, bi) {
  const links = S.P.links[bi] || [];
  const fen = S.rec.settings.overrides[bi] || b.fen;
  if (b.t === 'img' || b.t === 'diagram') {
    const anchor = links.find(l => l.diagram);
    // a PGN has no printed diagrams, only positions its games start from: those belong on the board, not in the text
    if (S.rec.kind === 'pgn' && anchor) return `<p data-b="${bi}"><button type="button" class="ghost small toBoard" data-g="${anchor.g}" data-n="${anchor.n}">Show the position on the board</button></p>`;
    let img = '';
    if (b.img || (b.src && S.rec.base)) { let u = b.src && S.rec.base + b.src; if (b.img) { u = URL.createObjectURL(b.img); S.urls.push(u); } img = `<img src="${u}" alt="${esc(b.text || 'Diagram')}" loading="lazy">`; }
    // a scanned diagram that the moves don't confirm and that was hard to read is shown next to its photo
    const doubt = b.check && !anchor && !S.rec.settings.overrides[bi];
    const note = anchor?.corrected ? 'Read with a wrong square; corrected from the moves.' : doubt ? `Compare with the photo: ${b.check}.` : '';
    const mini = fen ? miniBoard(anchor?.corrected ? S.P.games[anchor.g].byId.get(anchor.n).fen : fen, `data-fen="${esc(fen)}" ${anchor ? `data-g="${anchor.g}" data-n="${anchor.n}"` : ''} role="button" tabindex="0" aria-label="Diagram: show on board"`) : '';
    const tools = `<div class="row">${fen ? '' : `<button class="ghost small" data-setfen="${bi}" type="button">Set position</button>`}${(!fen && img && platform.readDiagram) ? `<button class="ghost small" data-claude="${bi}" type="button">Read with ${esc(platform.diagramReaderName)}</button>` : ''}${fen && (b.src || S.rec.settings.overrides[bi]) ? `<button class="ghost small" data-setfen="${bi}" type="button">Change position</button>` : ''}</div>`;
    return `<figure data-b="${bi}" class="${doubt ? 'doubt' : ''}">${mini && doubt ? mini + img : mini || img}${note ? `<p class="small muted">${esc(note)}</p>` : ''}${tools}</figure>`;
  }
  const t = b.text; let h = '', at = 0;
  const sorted = links.filter(l => l.e > l.s).sort((a, c) => a.s - c.s);
  for (const l of sorted) {
    if (l.s < at) continue;
    h += esc(t.slice(at, l.s));
    const txt = esc(t.slice(l.s, l.e));
    if (l.bad) h += `<span class="mv bad" title="Not placed: the position before it is unknown">${txt}</span>`;
    else if (l.threat) h += `<span class="mv threat" data-g="${l.g}" data-n="${l.n}" data-threat='${esc(JSON.stringify(l.threat))}' title="A threat or idea, not a move played">${txt}</span>`;
    else { const n = S.P.games[l.g]?.byId.get(l.n); h += `<span class="mv${n && isMain(n) ? ' ml' : ''}" data-g="${l.g}" data-n="${l.n}">${txt}</span>`; }
    at = l.e;
  }
  h += esc(t.slice(at));
  const tag = /^h[1-3]$/.test(b.t) ? b.t : 'p';
  return `<${tag} data-b="${bi}"${b.cls ? ` class="${b.cls}"` : ''}>${h}</${tag}>`;
}
function isMain(n) { while (n.parent) { if (n.note || nextOf(n.parent) !== n) return false; n = n.parent; } return true; }
function renderSection() {
  if (!S.rec) return;
  const s = S.sections[S.sec] || S.sections[0]; if (!s) { $('#text').innerHTML = ''; return; }
  let h = '';
  for (let i = s.start; i < s.end; i++) h += blockHtml(S.rec.blocks[i], i) + notesHtml(i);
  $('#text').innerHTML = h;
  $('#secSel').textContent = s.title;
  $('#secPrev').disabled = $('#secStepPrev').disabled = S.sec === 0; $('#secNext').disabled = $('#secStepNext').disabled = S.sec >= S.sections.length - 1;
  markText(false);
}
function sectionOfBlock(bi) { return S.sections.findIndex(s => bi >= s.start && bi < s.end); }
function markText(scroll) {
  for (const el of document.querySelectorAll('#text .on')) el.classList.remove('on');
  if (!S.g || !S.node) return;
  const sel = `#text [data-g="${S.g.id}"][data-n="${S.node.id}"]:not(.threat)`;
  let els = document.querySelectorAll(sel);
  if (!els.length && scroll && S.node.refs?.length) {
    const si = sectionOfBlock(S.node.refs[0]);
    if (si >= 0 && si !== S.sec) { S.sec = si; renderSection(); els = document.querySelectorAll(sel); }
  }
  els.forEach(e => e.classList.add('on'));
  if (scroll && els[0] && S.tab === 'book') {
    const pane = $('#pane-book'); const r = els[0].getBoundingClientRect(), pr = pane.getBoundingClientRect();
    if (r.top < pr.top + 60 || r.bottom > pr.bottom - 20) pane.scrollTo({ top: pane.scrollTop + r.top - pr.top - pr.height / 3, behavior: 'smooth' });
  }
}
$('#text').addEventListener('click', async e => {
  const mv = e.target.closest('.mv[data-n]');
  if (mv) {
    const g = S.P.games[+mv.dataset.g]; const n = g?.byId.get(nodeId(mv.dataset.n)); if (!n) return;
    goTo(g, n, { follow: false }); peek(mv);
    if (mv.dataset.threat) { const th = JSON.parse(mv.dataset.threat); cg.setAutoShapes(th.map(([o, d], i) => ({ orig: o, dest: d, brush: i ? 'paleRed' : 'red' }))); setStatus(`Idea: <b>${esc(mv.textContent)}</b> (a threat, not a move played)`); }
    return;
  }
  const mini = e.target.closest('.mini,.toBoard');
  if (mini) {
    if (mini.dataset.n) { const g = S.P.games[+mini.dataset.g]; goTo(g, g.byId.get(+mini.dataset.n), { follow: false }); }
    else loosePosition(mini.dataset.fen);
    peek(mini);
    return;
  }
  const sf = e.target.closest('[data-setfen]'); if (sf) { setFenDialog(+sf.dataset.setfen); return; }
  const cl = e.target.closest('[data-claude]'); if (cl) { readDiagramWithClaude(+cl.dataset.claude, cl); return; }
});
$('#text').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('mini')) { e.preventDefault(); e.target.click(); } });
$('#secSel').onclick = () => {
  if (!S.P.course) return contentsDialog('Contents', [['', S.sections.map((x, i) => [i, x.title])]], S.sec, i => toSection(i));
  const here = S.g && sectionOfBlock(S.g.head) === S.sec ? S.g.id : S.P.games.find(g => sectionOfBlock(g.head) === S.sec)?.id;
  contentsDialog('Contents', gameGroups(), here, id => { const { head } = S.P.games[id]; toSection(sectionOfBlock(head), head); });
};
$('#secPrev').onclick = $('#secStepPrev').onclick = () => toSection(S.sec - 1);
$('#secNext').onclick = $('#secStepNext').onclick = () => toSection(S.sec + 1);

// ---------- reading view ----------
// The text fills the window. A tapped move brings up a small board under it, until that is closed.
const reading = () => document.body.classList.contains('reading');
function setReading(on) {
  if (on === reading()) return;
  // the line at the top stays at the top, though every line breaks elsewhere
  const pane = $('#pane-book'), top = () => pane.getBoundingClientRect().top + 60;
  const at = [...document.querySelectorAll('#text [data-b]')].find(e => e.getBoundingClientRect().bottom > top());
  const r = at?.getBoundingClientRect(), part = r ? Math.max(0, (top() - r.top) / r.height) : 0, start = pane.scrollTop < 10;
  document.body.classList.toggle('reading', on); document.body.classList.remove('peek');
  $('#readBtn').setAttribute('aria-pressed', String(on));
  const name = on ? 'Back to the board' : 'Large reading view'; $('#readBtn').title = name; $('#readBtn').setAttribute('aria-label', name);
  if (start) pane.scrollTop = 0; else if (at) { const n = at.getBoundingClientRect(); pane.scrollTop += n.top + part * n.height - top(); }
}
function peek(el) {
  if (!reading()) return;
  document.body.classList.add('peek');
  const pane = $('#pane-book'), p = pane.getBoundingClientRect(), r = el.getBoundingClientRect();
  if (r.bottom > p.bottom - 24) pane.scrollTop += r.bottom - p.bottom + p.height / 3;
}
function closeReading() {
  if (document.body.classList.contains('peek')) document.body.classList.remove('peek');
  else if (reading()) setReading(false); else return false;
  return true;
}
const setSize = n => { const v = Math.min(30, Math.max(15, n)); ls.set('textSize', v); $('#text').style.setProperty('--size', v + 'px'); };
setSize(+ls.get('textSize', 19) || 19);
$('#textSize').onclick = e => { const b = e.target.closest('[data-size]'); if (b) setSize(ls.get('textSize', 19) + 1.5 * b.dataset.size); };
$('#readBtn').onclick = () => setReading(!reading());
$('#peekClose').onclick = () => document.body.classList.remove('peek');
addEventListener('keydown', e => { if (e.key === 'Escape' && $('#overlay').hidden) closeReading(); });

function loosePosition(fen) {
  const root = { id: 1, parent: null, san: null, fen, ply: 0, nags: [], comment: '', kids: [], refs: [] };
  const g = { id: -1, title: 'Position from the book', chapter: '', startFen: fen, root, nodes: [root], byId: new Map([[1, root]]) };
  goTo(g, root, { follow: false });
}

// diagram positions set by hand or by Claude
function setFenDialog(bi) {
  const cur = S.rec.settings.overrides[bi] || S.rec.blocks[bi].fen || '';
  const mine = !!S.rec.settings.overrides[bi];
  openDialog(`<h2>Set the diagram's position</h2>
    <p class="muted small">Paste the position as FEN. You can build one on any board editor; the moves after this diagram will then be placed on the board.</p>
    <input id="fenIn" type="text" value="${esc(cur)}" placeholder="e.g. r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3" aria-label="FEN">
    <p id="fenErr" class="small" style="color:var(--bad)"></p>
    <div class="row"><button id="fenOk" class="btn primary" type="button">Save</button>${mine ? '<button id="fenClear" class="btn" type="button">Clear</button>' : ''}<button class="btn" data-close type="button">Cancel</button></div>`);
  $('#fenOk').onclick = async () => {
    const v = $('#fenIn').value.trim();
    const fen = fenInText(v.includes(' ') ? v : v + ' w - - 0 1');
    if (!fen) { $('#fenErr').textContent = 'That is not a valid position (it needs exactly one king per side).'; return; }
    await setOverride(bi, fen); closeDialog();
  };
  const c = $('#fenClear'); if (c) c.onclick = async () => { await setOverride(bi, null); closeDialog(); };
}
async function setOverride(bi, fen) {
  if (fen) S.rec.settings.overrides[bi] = fen; else delete S.rec.settings.overrides[bi];
  await reparse();
}
async function reparse() {
  composer.close();
  const keep = S.g && S.node ? { g: S.g.id, path: pathTo(S.node).map(n => n.san) } : null;
  await saveRec(S.rec);
  const before = S.P;
  S.P = parse(S.rec); moveProgress(before, S.P, S.progress); store.saveProgress(S.progress).catch(() => { }); S.ex = makeExercises(S.P); placeNotes();
  $('#quality').textContent = `${S.P.games.length} games · ${S.P.linked} moves${S.P.unlinked ? ` · ${S.P.unlinked} unplaced` : ''}`;
  renderSection();
  const g = keep && S.P.games[keep.g];
  if (g) { let n = g.root; for (const san of keep.path.slice(1)) { const c = n.kids.find(k => k.san === san); if (!c) break; n = c; } goTo(g, n, { follow: false }); }
  trainer.reset(); if (S.tab === 'train') trainer.render();
}
async function readDiagramWithClaude(bi, btn) {
  const b = S.rec.blocks[bi]; if (!(b?.img || b?.src) || !platform.readDiagram) return;
  btn.disabled = true; btn.textContent = 'Reading…';
  try {
    const ans = await platform.readDiagram(b.img || await fetch(S.rec.base + b.src).then(r => r.blob()));
    let board = String(ans?.fen || '').trim().split(' ')[0];
    if (ans?.flipped) board = board.split('/').reverse().map(r => [...r].reverse().join('')).join('/');
    const fen = fenInText(`${board} ${ans?.sideToMove === 'b' ? 'b' : 'w'} - - 0 1`);
    if (!fen) throw new Error('The answer was not a valid position');
    await setOverride(bi, fen);
    toast('Position read. Check it against the picture; you can change it.');
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Read with ' + platform.diagramReaderName;
    toast(err?.code === 'not_granted' ? 'Claude was not allowed to read the diagram' : 'Could not read this diagram: ' + (err?.message || err));
  }
}

// ---------- navigation ----------
function goTo(g, n, { follow = true } = {}) {
  if (!g || !n) return;
  if (!notes.tried(n) && !composer.open) notes.forget(g);      // what was only tried is not remembered
  if (S.g && S.g !== g && !composer.open) notes.forget(S.g);
  S.g = g; S.node = n;
  if (!(S.tab === 'train' && trainer.active)) setBoard(n.fen, { last: lastOf(n) });
  markText(follow);
  renderMoves();
  renderStatus(); renderMine(); reps.mark(n); composer.moved();
  analyse();
  savePos();
}
function savePos() { if (S.rec && S.g && S.g.id >= 0) ls.set('pos:' + S.rec.id, { g: S.g.id, n: notes.bookMove(S.node).id, sec: S.sec, title: S.sections[S.sec]?.title }); }
function moveLabel(n) { const p = n.ply - 1; const num = Math.floor(p / 2) + 1; return (p % 2 === 0 ? num + '.' : num + '...') + n.san + n.nags.map(x => NAG_TEXT[x] || '').join(''); }
function renderStatus() {
  const n = S.node; if (!n) return;
  const turn = n.fen.split(' ')[1] === 'w' ? 'White' : 'Black';
  setStatus(`${n.parent ? `After <b>${esc(moveLabel(n))}</b>` : 'Start of the line'} · ${turn} to move · <span class="muted">${esc(S.g.title)}</span>`);
  const also = n.fen === START ? [] : (S.P.index.get(posKey(n.fen)) || []).filter(([gi, ni]) => !(gi === S.g.id && ni === n.id));
  const uniq = []; const seen = new Set(); for (const [gi, ni] of also) { if (seen.has(gi)) continue; seen.add(gi); uniq.push([gi, ni]); }
  $('#alsoIn').innerHTML = uniq.length ? `Also reached in: ${uniq.slice(0, 6).map(([gi, ni]) => `<button type="button" data-g="${gi}" data-n="${ni}">${esc(S.P.games[gi].title.slice(0, 50))}</button>`).join(' ')}` : '';
}
function setStatus(h) { $('#status').innerHTML = h; }
$('#alsoIn').addEventListener('click', e => { const b = e.target.closest('button[data-g]'); if (!b) return; const g = S.P.games[+b.dataset.g]; goTo(g, g.byId.get(+b.dataset.n)); });

function nav(dir) {
  if (S.tab === 'train' && trainer.active) return;
  const n = S.node; if (!n) return;
  if (dir === 'prev' && n.parent) goTo(S.g, n.parent);
  else if (dir === 'next' && nextOf(n)) goTo(S.g, nextOf(n));
  else if (dir === 'start') goTo(S.g, S.g.root);
  else if (dir === 'end') { let x = n; while (nextOf(x)) x = nextOf(x); goTo(S.g, x); }
  else if (dir === 'down' || dir === 'up') { const p = n.parent; if (!p) return; const i = p.kids.indexOf(n); const j = (i + (dir === 'down' ? 1 : -1) + p.kids.length) % p.kids.length; goTo(S.g, p.kids[j]); }
  else if (dir === 'flip') { S.orient = S.orient === 'white' ? 'black' : 'white'; cg.set({ orientation: S.orient }); }
}
document.querySelector('.controls').addEventListener('click', e => { const b = e.target.closest('[data-nav]'); if (b) { if (b.dataset.nav === 'flip') { S.orient = S.orient === 'white' ? 'black' : 'white'; cg.set({ orientation: S.orient }); } else nav(b.dataset.nav); } });
addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || !$('#overlay').hidden || !$('#library').hidden) return;
  const k = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'start', End: 'end', ArrowDown: 'down', ArrowUp: 'up', f: 'flip' }[e.key];
  if (k && !$('#rep').hidden) { e.preventDefault(); return reps.nav(k); }
  if (k) { e.preventDefault(); if (k === 'flip') { S.orient = S.orient === 'white' ? 'black' : 'white'; cg.set({ orientation: S.orient }); } else nav(k); }
});

// ---------- move tree ----------
function renderMoves() {
  if (S.tab !== 'moves' || !S.g) return;
  $('#gameSel').textContent = S.g.title;
  const cur = S.node;
  const mv = (n, force) => {
    const p = n.ply - 1, num = Math.floor(p / 2) + 1;
    const lbl = p % 2 === 0 ? `<span class="n">${num}.</span>` : force ? `<span class="n">${num}...</span>` : '';
    return `${lbl}<span class="mv${n === cur ? ' on' : ''}${n.user ? n.mine ? ` mine c-${n.entry.color}` : ' user' : ''}" data-n="${n.id}">${esc(n.san)}${n.nags.map(x => esc(NAG_TEXT[x] || '')).join('')}</span> ${n.own ? `<span class="own">${esc(n.own)}</span> ` : ''}`;
  };
  const others = (p, but, depth) => p.kids.filter(k => k !== but).map(v => `<span class="var">${line(v, depth + 1)}</span>`).join('');
  const line = (n, depth) => {
    let h = '', force = true;
    while (n) {
      h += mv(n, force); force = false;
      const p = n.parent;
      if (p && nextOf(p) === n && p.kids.length > 1) { h += others(p, n, depth); force = true; }
      if (!nextOf(n) && n.kids.length) h += others(n, null, depth);
      n = nextOf(n);
    }
    return h;
  };
  const r = S.g.root;
  const h = nextOf(r) ? line(nextOf(r), 0) : others(r, null, 0);
  $('#moves').innerHTML = `<div class="main">${h || '<span class="muted">No moves yet: play one on the board.</span>'}</div>`;
  const on = $('#moves .on'); if (on) on.scrollIntoView({ block: 'nearest' });
  const c = cur?.comment;
  $('#nodeComment').textContent = c || ''; $('#nodeComment').classList.toggle('has', !!c);
}
$('#moves').addEventListener('click', e => { const m = e.target.closest('.mv[data-n]'); if (!m) return; const n = S.g.byId.get(nodeId(m.dataset.n)); if (n) goTo(S.g, n, { follow: false }); });
$('#gameSel').onclick = () => contentsDialog('Games', gameGroups(), S.g?.id, id => goTo(S.P.games[id], S.P.games[id].root));

// ---------- the reader's own lines and notes ----------
const myNotes = () => S.progress.notes || [];
function placeNotes() {
  // a note that was being written when the app was closed
  const draft = ls.get('noteDraft', null);
  if (draft?.book === S.rec.id && !composer.open) { ls.set('noteDraft', null); const note = { ...draft.note, parts: notes.tidyParts(draft.note.parts) }; S.progress.notes = notes.put(myNotes(), note); store.saveProgress(S.progress).catch(() => { }); }
  if (S.progress.notes) S.progress.notes = notes.modernNotes(S.P, S.progress.notes);
  notes.liftNotes(S.P); S.notes = notes.placeNotes(S.P, myNotes(), addMove);
}
// After a change: shown in the text and the moves, and stored with the book
function saveNotes(list) {
  const here = S.g && { g: S.g, sans: notes.pathOf(S.node) };
  S.progress.notes = list; placeNotes();
  store.saveProgress(S.progress).catch(() => toast('The note could not be stored', 5000));
  const pane = $('#pane-book'), at = pane.scrollTop; renderSection(); pane.scrollTop = at;
  if (here) goPath(here.g, here.sans);
}
// As far as these moves are still there
function goPath(g, sans) { let n = g.root; for (const s of sans) { const k = n.kids.find(x => x.san === s); if (!k) break; n = k; } goTo(g, n, { follow: false }); }
function renderMine() {
  const n = S.node, own = S.g.id >= 0 && n.user;
  $('#mine').hidden = !own; $('#noteBtn').hidden = S.g.id < 0 || own;
  $('#noteBtn').classList.toggle('in', S.notes?.some(x => x.n === n));
  if (own) { $('#mineText').textContent = n.mine ? 'In your notes' : 'Exploring, not saved'; $('#mineNote').textContent = n.mine ? 'Edit' : '✎ Annotate'; $('#mineDrop').textContent = n.mine ? 'Delete' : 'Back'; }
  $('#myNotes').hidden = !myNotes().length; $('#myNotes').textContent = `My notes (${myNotes().length})`;
}
const lineMoves = (ply, sans) => sans.map((san, j) => { const p = ply + j; return { san, label: p % 2 === 0 ? `${p / 2 + 1}.` : j ? '' : `${(p + 1) / 2}...` }; });
const partMoves = p => lineMoves(p.from.length, p.sans);      // a game that starts with Black to move is counted from its first position
const partText = p => partMoves(p).map(m => m.label + m.san).join(' ');
const noteText = e => (e.parts || [partText({ from: [], sans: e.sans }), e.text]).map(p => notes.isLine(p) ? partText(p) : p).filter(Boolean).join(' ');
const hangsOn = x => x.n.parent ? moveLabel(x.n) : 'the start';
// The notes that belong under a paragraph
function notesHtml(bi) {
  return (S.notes || []).filter(({ g, n }) => (n.parent ? n.refs[0] : g.head) === bi).map(x => {
    const { e, g, lines } = x;
    const deep = notes.depths(e.parts), part = (p, i) => notes.isLine(p) ? `<span class="nLine">${partMoves(p).map((m, j) => `${m.label}${lines[i][j] ? `<span class="mv" data-g="${g.id}" data-n="${lines[i][j].id}">${esc(m.san)}</span>` : esc(m.san)}`).join(' ')}</span>` : p ? `<span class="nText">${esc(p)}</span>` : '';
    let body = part(e.parts[0], 0);
    for (let i = 1; i < e.parts.length; i += 2) body += `<div style="margin-left:${Math.min(deep[i], 4) * 14}px">${part(e.parts[i], i)} ${part(e.parts[i + 1] || '', i + 1)}</div>`;
    return `<aside class="myNote c-${e.color}"><button type="button" class="ghost small" data-note="${esc(e.id)}" aria-label="Edit this note" title="Edit this note">✎</button><span class="muted">${x.n.parent ? 'On' : 'At'} ${esc(hangsOn(x))}: </span>${body}</aside>`;
  }).join('');
}

const composer = new Composer({
  box: $('#composer'), esc, text: partMoves,
  title: e => { const g = notes.findGame(S.P, e); let n = g?.root; for (const san of e.sans) n = n?.kids.find(k => k.san === san); return n?.parent ? `Note on ${moveLabel(n)}` : 'Note on this game'; },
  goPath: sans => goPath(S.g, sans), here: () => S.g ? notes.pathOf(S.node) : [],
  changed: note => { clearTimeout(composer.timer); composer.timer = setTimeout(() => { if (composer.open) ls.set('noteDraft', { book: S.rec.id, note }); }, 400); },
  done: (note, same) => { clearTimeout(composer.timer); ls.set('noteDraft', null); if (note) { ls.set('noteColor', note.color); if (!same) saveNotes(notes.put(myNotes(), note)); }
    let n = S.node; while (notes.tried(n)) n = n.parent; if (n) goTo(S.g, n, { follow: true }); }
});
function compose(note) {
  const x = S.notes.find(y => y.e.id === note.id);
  setReading(false); if (trainer.active) trainer.quit();
  if (x && !(S.g === x.g && S.node.entry === x.e)) goTo(x.g, Object.values(x.lines).at(-1)?.at(-1) || x.n, { follow: false });
  composer.start(note);
}
const color = () => ls.get('noteColor', 'green');
// tapping the board puts the keyboard away
$('#board').addEventListener('pointerdown', () => { if (composer.open) document.activeElement?.blur(); });
$('#text').addEventListener('click', e => { const b = e.target.closest('[data-note]'), note = b && myNotes().find(x => x.id === b.dataset.note); if (note) compose(note); });
$('#noteBtn').onclick = () => {
  const fresh = () => compose(notes.newNote(S.g, S.node, [''], color())), here = S.notes.filter(x => x.n === S.node);
  if (!here.length) return fresh();
  contentsDialog('Annotate this move', [['', [...here.map((x, i) => [i, noteText(x.e)]), [-1, '+ New note']]]], null, i => i < 0 ? fresh() : compose(here[i].e));
};
$('#mineNote').onclick = () => {
  if (S.node.mine) return compose(S.node.entry);
  // the line that was explored goes in; where it leaves a note, that note takes it in
  const line = []; let n = S.node; while (notes.tried(n)) { line.unshift(n); n = n.parent; }
  const note = structuredClone(n.entry || notes.newNote(S.g, n, [''], color())); let at = note.parts.length - 1;
  for (const m of line) ({ parts: note.parts, at } = notes.playInto(note.parts, at, notes.pathOf(m.parent), m.san));
  composer.start(note); composer.first = '';      // not the note as it was: Done has something to save
};
const deleteNote = e => {
  openDialog(`<h2>Delete this note?</h2><p>${esc(noteText(e).slice(0, 300))}</p><div class="row"><button id="mineYes" class="btn primary" type="button">Delete</button><button class="btn" data-close type="button">Cancel</button></div>`);
  $('#mineYes').onclick = () => { closeDialog(); saveNotes(myNotes().filter(x => x !== e)); };
};
$('#mineDrop').onclick = () => { if (S.node.mine) return deleteNote(S.node.entry); let n = S.node; while (notes.tried(n)) n = n.parent; goTo(S.g, n, { follow: true }); };
$('#myNotes').onclick = () => {
  let only = null;
  const used = Object.keys(notes.COLORS).filter(c => myNotes().some(e => e.color === c)), placed = new Map(S.notes.map(x => [x.e, x]));
  const draw = () => {
    let game = null, h = '';
    for (const e of [...myNotes()].sort((a, b) => S.notes.findIndex(x => x.e === a) - S.notes.findIndex(x => x.e === b))) {
      if (only && e.color !== only) continue;
      if (e.game !== game) { game = e.game; h += `<h3>${esc(game)}</h3>`; }
      const x = placed.get(e); h += `<button type="button" class="noteRow c-${e.color}" data-v="${esc(e.id)}"><span class="muted">${x ? esc(hangsOn(x)) : 'No longer in this book'}: </span>${esc(noteText(e).slice(0, 200))}</button>`;
    }
    openDialog(`<div class="contentsHead"><h2>My notes</h2><button class="ghost" data-close type="button" aria-label="Close">✕</button></div>${used.length > 1 ? `<div class="cColors"><button type="button" class="ghost small" data-only="" aria-pressed="${!only}">All</button>${used.map(c => `<button type="button" class="cDot c-${c}" data-only="${c}" aria-pressed="${only === c}" aria-checked="${only === c}" aria-label="${notes.COLORS[c]}" title="${notes.COLORS[c]}"></button>`).join('')}</div>` : ''}<div id="cList" class="contentsList">${h}</div>`, { focus: false });
    for (const b of document.querySelectorAll('[data-only]')) b.onclick = () => { only = b.dataset.only || null; draw(); };
    $('#cList').onclick = ev => {
      const b = ev.target.closest('[data-v]'), x = b && S.notes.find(y => y.e.id === b.dataset.v); if (!b) return;
      if (!x) return toast('The book has changed: the move this note was on is no longer in it', 5000);
      closeDialog(); goTo(x.g, x.n, { follow: true });
      const at = x.n.parent ? x.n.refs[0] : x.g.head, si = sectionOfBlock(at); if (si >= 0 && si !== S.sec) { S.sec = si; renderSection(); }
      if (S.tab !== 'book') switchTab('book');
      document.querySelector(`#text [data-note="${CSS.escape(x.e.id)}"]`)?.closest('.myNote').scrollIntoView({ block: 'center' });
    };
  };
  draw();
};

// ---------- PGN ----------
async function copy(text, what) { try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { openDialog(`<h2>${esc(what)}</h2><textarea readonly>${esc(text)}</textarea><div class="row"><button class="btn" data-close type="button">Close</button></div>`); } }
$('#copyPgn').onclick = () => { if (S.g && S.g.id >= 0) copy(gameToPgn(S.g, { book: S.rec.title }), 'PGN of this game'); };
$('#copyBookPgn').onclick = () => copy(bookToPgn(S.P, S.rec.title), 'PGN of the whole book');
$('#dlPgn').onclick = async () => {
  if (!platform.canSave) return;
  try { await platform.save(S.rec.title.replace(/[^\w\- ]+/g, '').slice(0, 60) + '.pgn', bookToPgn(S.P, S.rec.title), 'application/x-chess-pgn'); }
  catch (err) { toast('Download not saved' + (err?.message ? ': ' + err.message : '')); }
};

// ---------- engine ----------
$('#engineBtn').onclick = () => {
  S.engineOn = !S.engineOn;
  $('#engineBtn').setAttribute('aria-pressed', String(S.engineOn));
  $('#engineOut').hidden = !S.engineOn; $('#evalBar').hidden = !S.engineOn;
  if (S.engineOn) analyse(); else { panel.stop(); engine?.stop(); }
};
function analyse() {
  if (!S.engineOn || !S.node || $('#study').hidden || (S.tab === 'train' && trainer.active)) return;
  const fen = S.node.fen;
  const c = new Chess(fen);
  if (c.isGameOver()) { panel.stop(); engine?.stop(); panel.say(c.isCheckmate() ? 'Checkmate' : 'Game over'); setEval(c.isCheckmate() ? (c.turn() === 'w' ? -10000 : 10000) : 0, c.isCheckmate() ? '#' : '0'); return; }
  panel.show(fen);
}
const panel = new Analysis({
  out: $('#engineOut'), esc, ls, openDialog, closeDialog, getEngine, side: () => S.orient,
  onTop: (top, text) => {
    setEval(top.mate != null ? (top.mate > 0 ? 10000 : -10000) : top.cp, text);
    if (top.uci[0]) cg.setAutoShapes([{ orig: top.uci[0].slice(0, 2), dest: top.uci[0].slice(2, 4), brush: 'paleBlue' }]);
  },
  // a tapped move: the line up to it goes on the board
  onPick: sans => {
    for (const san of sans) if (!playMove(san)) break;
  }
});
function setEval(cp, txt) { const p = 50 + 50 * (2 / (1 + Math.exp(-0.004 * cp)) - 1); $('#evalFill').style.height = (S.orient === 'white' ? p : 100 - p) + '%'; $('#evalNum').textContent = txt; }

// ---------- tabs ----------
function switchTab(t) {
  S.tab = t; $('#repAdd').hidden = t === 'train';
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  for (const p of ['book', 'moves', 'train']) $('#pane-' + p).hidden = p !== t;
  if (t === 'moves') renderMoves();
  if (t === 'train') trainer.render();
  else { if (trainer.active) trainer.stop(); if (S.node) { setBoard(S.node.fen, { last: lastOf(S.node) }); analyse(); } }
  if (t === 'book') markText(true);
}
document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab); });

// ---------- settings ----------
$('#settingsBtn').onclick = () => {
  if (!$('#rep').hidden) return reps.menu();
  const r = S.rec; const sus = suspectFigurines(r.blocks);
  const opts = [['', 'leave as is'], ['K', 'King'], ['Q', 'Queen'], ['R', 'Rook'], ['B', 'Bishop'], ['N', 'Knight'], ['', 'Pawn (remove)']];
  openDialog(`<h2>Book settings</h2>
  <label>Title<input id="sTitle" type="text" value="${esc(r.title)}"></label>
  <label ${r.kind === 'pgn' ? 'hidden' : ''}>Piece letters in this book<br><select id="sLang">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === r.settings.lang ? 'selected' : ''}>${esc(v.name)} (${v.p.split('').join(' ')})</option>`).join('')}</select></label>
  ${sus.length ? `<div><b>Symbols that look like pieces</b><p class="muted small">These characters appear right before squares (like "?f3"), so they are probably figurines from a special font. Tell the app which piece each one is.</p>
  <div class="figmap">${sus.map(([ch, n], i) => `<span class="ch">${esc(ch)}</span><span class="small muted">seen ${n} times</span><select data-ch="${i}">${opts.map(([v, l], j) => `<option value="${j}" ${(r.settings.custom[ch] === v && v !== '' && j < 6) || (j === 0 && r.settings.custom[ch] === undefined) || (j === 6 && r.settings.custom[ch] === '') ? 'selected' : ''}>${l}</option>`).join('')}</select>`).join('')}</div></div>` : '<p class="muted small">No unusual piece symbols found.</p>'}
  <p class="muted small">${r.kind === 'pdf' ? 'PDF' : r.kind === 'epub' ? 'EPUB' : r.kind === 'pgn' ? 'PGN' : r.kind === 'scan' ? 'Scanned' : 'Text'} · ${r.blocks.length} paragraphs · ${S.P.linked} moves placed, ${S.P.unlinked} not placed.</p>
  ${r.kind === 'pgn' && platform.tidy ? `<div class="row"><button id="sTidy" class="btn" type="button">Tidy the text with Claude</button>${r.tidy ? '<button id="sPlain" class="btn" type="button">Back to the original text</button>' : ''}</div>` : ''}
  <label class="check"><input id="sAuto" type="checkbox" ${trainer.auto ? 'checked' : ''}> When training, the other side answers by itself</label>
  <div class="row"><button id="sSave" class="btn primary" type="button">Save and re-read</button><button class="btn" data-close type="button">Cancel</button></div>`);
  $('#sAuto').onchange = e => { ls.set('trainAuto', e.target.checked); if ($('#tAuto')) $('#tAuto').checked = e.target.checked; };
  if ($('#sTidy')) $('#sTidy').onclick = async () => { await tidyBook(r); await openBook(r.id, r); };
  if ($('#sPlain')) $('#sPlain').onclick = async () => { delete r.tidy; closeDialog(); await saveRec(r); await openBook(r.id, r); };
  $('#sSave').onclick = async () => {
    r.title = $('#sTitle').value.trim() || r.title; r.settings.lang = $('#sLang').value;
    const custom = {};
    document.querySelectorAll('.figmap select').forEach(s => { const ch = sus[+s.dataset.ch][0]; const j = +s.value; if (j > 0) custom[ch] = opts[j][0]; });
    r.settings.custom = custom;
    $('#bookTitle').textContent = r.title;
    closeDialog(); await reparse(); toast('Book re-read with the new settings');
  };
};

// ---------- PDF page view ----------
$('#pageBtn').onclick = async () => {
  if (S.rec.pages) return scannedPage();
  if (S.rec.kind !== 'pdf' || !S.rec.pdfData) { toast('The original pages are not stored for this book'); return; }
  const sec = S.sections[S.sec]; const first = S.rec.blocks.slice(sec.start, sec.end).find(b => b.page);
  let page = first?.page || 1;
  openDialog(`<h2>Original page</h2><div class="row"><button id="pgPrev" class="btn" type="button">Previous</button><span id="pgNum"></span><button id="pgNext" class="btn" type="button">Next</button><button class="btn" data-close type="button">Close</button></div><canvas id="pgCanvas"></canvas>`);
  if (!S.pdf) S.pdf = await self.pdfjsLib.getDocument({ data: S.rec.pdfData.slice(0), isEvalSupported: false }).promise;
  const draw = async () => {
    const p = await S.pdf.getPage(page); const vp = p.getViewport({ scale: 1.6 });
    const cv = $('#pgCanvas'); if (!cv) return; cv.width = vp.width; cv.height = vp.height;
    await p.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    $('#pgNum').textContent = `Page ${page} of ${S.pdf.numPages}`;
  };
  $('#pgPrev').onclick = () => { if (page > 1) { page--; draw(); } };
  $('#pgNext').onclick = () => { if (page < S.pdf.numPages) { page++; draw(); } };
  draw();
};

// a scanned book shows the page photo, starting at the page being read
function scannedPage() {
  const pane = $('#pane-book').getBoundingClientRect(), top = Math.max(pane.top, 0);
  const seen = [...document.querySelectorAll('#text [data-b]')].find(e => e.getBoundingClientRect().bottom > top + 60);
  const numbers = S.rec.blocks.map(b => b.page).filter(Boolean), max = Math.max(1, ...numbers);
  let page = S.rec.blocks[+seen?.dataset.b]?.page || 1;
  openDialog(`<h2>Original page</h2><div class="row"><button id="pgPrev" class="btn" type="button">Previous</button><span id="pgNum"></span><button id="pgNext" class="btn" type="button">Next</button><button class="btn" data-close type="button">Close</button></div><img id="pgImg" alt="Photo of the page" style="width:100%">`);
  const draw = () => {
    $('#pgImg').src = S.rec.pages.replace('{n}', page).replace('{nnnn}', String(page).padStart(4, '0'));
    $('#pgNum').textContent = `Page ${page} of ${max}`;
  };
  $('#pgPrev').onclick = () => { if (page > 1) { page--; draw(); } };
  $('#pgNext').onclick = () => { if (page < max) { page++; draw(); } };
  draw();
}

// ---------- position search across books ----------
$('#posSearch').addEventListener('submit', async e => {
  e.preventDefault();
  const v = $('#posFen').value.trim(); const out = $('#posResults');
  const fen = fenInText(v.split(' ').length >= 2 ? v : v + ' w - - 0 1');
  if (!fen) { out.innerHTML = '<p class="muted">Paste a valid FEN.</p>'; return; }
  const key = posKey(v.split(' ').length >= 4 ? v : fen).split(' ').slice(0, v.split(' ').length >= 2 ? 2 : 1).join(' ');
  out.innerHTML = '<p class="muted">Searching…</p>';
  const list = await store.list(); const hits = [];
  for (const m of list) {
    const rec = await store.get(m.id); if (!rec) continue;
    const P = parse(rec);
    for (const g of P.games) for (const n of g.nodes) if (n.fen.startsWith(key)) { hits.push({ rec, g, n }); break; }
  }
  out.innerHTML = hits.length ? hits.slice(0, 50).map((h, i) => `<button type="button" class="result" data-i="${i}">${miniBoard(h.n.fen, 'style="width:64px"')}<span><b>${esc(h.rec.title)}</b><br>${esc(h.g.title)}${h.n.parent ? ' · after ' + esc(moveLabel(h.n)) : ''}</span></button>`).join('') : '<p class="muted">Not found in your books.</p>';
  out._hits = hits;
});
$('#posResults').addEventListener('click', async e => {
  const b = e.target.closest('.result'); if (!b) return; const h = $('#posResults')._hits[+b.dataset.i];
  await openBook(h.rec.id); const g = S.P.games[h.g.id]; const n = g && [...g.nodes].find(x => x.fen === h.n.fen); if (n) goTo(g, n);
});

// ---------- start ----------
(async () => {
  const ok = await store.ok();
  if (!ok) toast('This browser blocks local storage, so books will not be kept after you close the page', 6000);
  const q = new URLSearchParams(location.search);
  if (q.get('back')?.startsWith('/')) { $('#backLink').href = q.get('back'); $('#backLink').hidden = false; }
  if (q.get('lesson')) {  // opened from Bookscan: go straight to that book
    try {
      const { rec, fresh } = await openLesson(q, { parse });
      if (fresh) { rec.settings.lang = rec.settings.lang || detectLang(rec.blocks); await saveRec(rec); }
      if (fresh && rec.moved) { const old = rec.moved; delete rec.moved; const p = await store.progress(rec.id); moveProgress(old, parse(rec), p); await store.saveProgress(p); }
      openBook(rec.id, rec);
    } catch (err) { showView('library'); toast('Could not open the scanned book: ' + (err?.message || err), 6000); }
    return;
  }
  if (q.get('home')) return showView('library');
  if (platform.app) {
    const waiting = self.ChessApp.hasIncoming();
    platform.app.updateState();
    if (waiting) { showView('library'); await showNas(); return self.chessIncoming(); }
  }
  const last = ls.get('lastBook', null);
  const list = ok ? await store.list().catch(() => []) : [];
  if (last && ls.get('view', 'study') === 'study' && list.some(b => b.id === last)) openBook(last);
  else if (!list.length && !platform.app) openSample();
  else showView('library');
})();
}
