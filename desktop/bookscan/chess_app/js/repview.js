// The repertoires on screen: their list in the library, the board to walk through and extend one, and the dialog that
// adds moves from a book. The data itself is in repertoire.js.
import { Chessground } from '../lib/chessground.js';
import { Chess } from '../lib/chess.js';
import { START, posKey, tryMove, plyOfFen, NAG_TEXT, nextOf } from './parser.js';
import { fmtEval } from './engine.js';
import { store } from './store.js';
import * as R from './repertoire.js';
import * as T from './schedule.js';
import { checkGames, playersOf } from './games.js';
import { syncAll } from './sync.js';
import { RepTrainer } from './reptrain.js';
import { OPENINGS } from '../lib/openings.js';

// c: what app.js lends: { $, esc, ls, toast, openDialog, closeDialog, getEngine, miniBoard, showView, openInBook, readGames, save, setBoardOf }
export class RepView {
  constructor(c) {
    this.c = c; this.list = []; this.recs = new Map(); this.rep = null; this.train = null; this.path = []; this.tab = 'moves'; this.engineOn = false; this.back = 'library';
    const { $ } = c;
    this.cg = Chessground($('#repBoard'), {
      coordinates: true, animation: { enabled: true, duration: 180 }, highlight: { lastMove: true, check: true },
      movable: { free: false, showDests: true, events: { after: (o, d) => this.played(o, d) } }, premovable: { enabled: false }, drawable: { enabled: true }
    });
    new ResizeObserver(() => this.cg.redrawAll()).observe($('#repBoard'));
    $('#repControls').addEventListener('click', e => { const b = e.target.closest('[data-nav]'); if (b) this.nav(b.dataset.nav); });
    $('#repTabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { this.tab = b.dataset.tab; this.render(); } });
    $('#repEngine').onclick = () => { this.engineOn = !this.engineOn; this.render(); };
    $('#repPane').addEventListener('click', e => this.paneClick(e));
    $('#repPane').addEventListener('change', e => {
      const d = e.target.dataset;
      if (e.target.id === 'gamesIn' && e.target.files[0]) return this.openGames(e.target.files[0]);
      if (d.limit) { c.ls.set('trainLimits', { ...this.limits, [d.limit]: +e.target.value }); this.render(); }
      if (d.chapter) { T.setChapter(this.rep, d.chapter, { off: !e.target.checked }); this.render(); this.save(this.rep); }
      if (e.target.id === 'repAuto') { c.ls.set('repAuto', e.target.checked); if (e.target.checked && this.extra) this.addExtra(); } });
    $('#repList').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'repSyncNow') return this.sync(true);
      if (b.id === 'repNew') return this.createDialog();
      if (b.id === 'repToday') return this.startTraining(this.nextToTrain().rep, 'library');
      this.open(b.dataset.id, 'library');
    });
    $('#repAdd').onclick = () => this.addDialog();
  }
  async load() { this.list = (await store.reps().catch(() => [])).filter(R.checkRep); for (const r of R.tidyReps(this.list)) await store.saveRep(r); this.recs = new Map((await store.trainings().catch(() => [])).filter(T.checkRecord).map(r => [r.id, r])); if (this.rep) this.rep = this.list.find(r => r.id === this.rep.id) || null; }
  // every change goes through here, so that sync.js sees it by its time
  async save(...reps) { const now = Date.now(); for (const r of reps) r.updated = now; try { for (const r of reps) await store.saveRep(r); } catch (err) { this.c.toast('Your repertoire could not be saved: ' + (err?.message || err), 6000); } }
  saveColor(rep) { return this.save(...this.list.filter(r => r.color === rep.color)); }

  // ---------- in step with the server ----------
  // Quietly, whenever the library is shown. Without a server or a connection nothing is lost: the next time catches up.
  async sync(asked) {
    const { sync, ls } = this.c; if (!sync || this.syncing) return;
    this.syncing = true; if (asked) { this.synced = 'Comparing with your NAS…'; this.renderSync(); }
    try {
      const r = await syncAll({ remote: sync, state: ls.get('syncState', null), local: {
        ids: () => this.list.map(x => x.id),
        get: id => { const rep = this.list.find(x => x.id === id); return rep ? { rep, rec: this.recs.get(id) } : null; },
        set: (rep, rec) => {
          const i = this.list.findIndex(x => x.id === rep.id); if (i < 0) this.list.push(rep); else this.list[i] = rep;
          store.saveRep(rep); if (rec) { this.recs.set(rep.id, rec); store.saveTraining(rec); }
        },
        drop: id => { this.list = this.list.filter(x => x.id !== id); this.recs.delete(id); store.delRep(id); },
        busy: id => this.rep?.id === id && !this.c.$('#rep').hidden      // open on the board: later
      } });
      this.hasServer = !!r;
      if (r) {
        ls.set('syncState', r.state);
        for (const x of R.tidyReps(this.list)) await store.saveRep(x);
        if (this.rep) this.rep = this.list.find(x => x.id === this.rep.id) || null;
        this.synced = `In step with your NAS, ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`;
        if (r.got && !this.c.$('#library').hidden) this.renderList();
      }
    } catch (err) { if (this.hasServer || ls.get('syncState', null) || asked || /too old/.test(err?.message)) this.synced = `Not in step with your NAS: ${err?.message || err}`; }
    this.syncing = false; this.renderSync();
  }
  renderSync() {
    const p = this.c.$('#repSync'); if (!p) return;
    p.hidden = !this.synced; p.innerHTML = this.synced ? `${this.c.esc(this.synced)} <button type="button" class="link" id="repSyncNow">Compare now</button>` : '';
  }

  // ---------- training ----------
  get limits() { return { ...T.LIMITS, ...this.c.ls.get('trainLimits', {}) }; }
  recOf(rep) { if (!this.recs.has(rep.id)) this.recs.set(rep.id, T.newRecord(rep.id)); return this.recs.get(rep.id); }
  async saveRec(rec) { try { await store.saveTraining(rec); } catch (err) { this.c.toast('Your answer could not be saved: ' + (err?.message || err), 6000); } }
  // more: new moves on top of today's
  todayFor(rep, more = 0) {
    const l = this.limits, moves = T.movesOf(rep, OPENINGS);
    return { moves, ...T.todayOf(rep, moves, this.recOf(rep), { freshLeft: Math.max(0, l.fresh - T.freshToday([...this.recs.values()])) + more, most: l.most }) };
  }
  // The next of the repertoires being trained that still has something for today
  nextToTrain() {
    for (const rep of [this.rep, ...this.list.filter(r => r.color === 'white'), ...this.list]) {
      if (!rep?.active) continue;
      const t = this.todayFor(rep), n = t.due.length + t.fresh.length; if (n) return { rep, n };
    }
    return null;
  }
  startTraining(rep, back = this.back, more = 0) {
    const today = this.todayFor(rep, more); if (!today.due.length && !today.fresh.length) return;
    this.stopCheck(); this.train?.stop(); this.train = null; this.engineOn = false; this.extra = null;
    if (this.rep !== rep || this.c.$('#rep').hidden) this.open(rep.id, back, 'train');
    this.orient = rep.color; this.train = new RepTrainer(this, today); this.train.nextLine();
  }
  stopTraining() { this.train?.stop(); this.train = null; this.tab = 'train'; this.render(); }
  trainHtml() {
    const { esc } = this.c, r = this.rep, t = this.todayFor(r), rec = this.recOf(r), l = this.limits, n = t.due.length + t.fresh.length;
    if (!t.moves.length) return '<p class="muted">There is nothing to train yet. Add moves first.</p>';
    const day = t.later && T.dayOf(t.later) === T.dayOf(Date.now() + 86400000) ? 'tomorrow' : t.later && 'on ' + new Date(t.later).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const num = (k, vals) => `<select data-limit="${k}" aria-label="${k === 'fresh' ? 'New moves a day' : 'Moves in one session'}">${[...new Set([...vals, l[k]])].sort((a, b) => a - b).map(v => `<option ${v === l[k] ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
    const others = r.active ? '' : `<p class="muted small">Your daily training uses ${esc(this.list.find(x => x.color === r.color && x.active)?.name)}. To train this one instead for a while, <button type="button" class="link" data-do="active">make it the main one for now</button>.</p>`;
    return `<div class="card"><h3>${n ? `${n} move${n === 1 ? '' : 's'} for today` : 'Done for today'}</h3>
      <p class="muted small">${n ? `${t.due.length} to repeat${t.waiting ? ` (${t.waiting} more wait)` : ''}, ${t.fresh.length} new` : day ? `The next one comes back ${day}.` : 'Every chapter is switched off.'}</p>
      <div class="row">${n ? '<button type="button" class="btn primary" data-do="train">Start</button>' : t.unseen ? '<button type="button" class="btn" data-do="more">Learn 10 more</button>' : ''}</div>${others}</div>
      <h3 class="repHead">Chapters</h3><div class="repChapters">${T.chaptersOf(r, t.moves, rec).map(c => `<div class="repChapter${c.off ? ' off' : ''}"><input type="checkbox" data-chapter="${esc(c.name)}" ${c.off ? '' : 'checked'} aria-label="Train ${esc(c.label)}"><button type="button" data-rename="${esc(c.name)}">${esc(c.label)}</button><span class="t"><i style="width:${Math.round(100 * c.learnt / c.total)}%"></i></span><span class="small">${c.learnt}/${c.total}</span></div>`).join('')}</div>
      <p class="muted small">Moves you know, of all moves. Untick a chapter to leave it out, tap its name to rename it.</p>
      <div class="row repLimits"><label>New moves a day ${num('fresh', [0, 5, 10, 15, 20, 30])}</label><label>At most in one session ${num('most', [20, 40, 60, 100, 200])}</label></div>`;
  }
  renameChapter(name) {
    const { $, esc, openDialog, closeDialog } = this.c, label = this.rep.chapters?.[name]?.label || '';
    openDialog(`<h2>Rename chapter</h2><form id="chForm"><input id="chName" type="text" maxlength="80" value="${esc(label || name)}" aria-label="Name"><p class="muted small">Opening: ${esc(name)}</p><div class="row"><button class="btn primary" type="submit">Save</button><button class="btn" data-close type="button">Cancel</button></div></form>`);
    $('#chForm').onsubmit = e => { e.preventDefault(); T.setChapter(this.rep, name, { label: $('#chName').value.trim() }); closeDialog(); this.render(); this.save(this.rep); };
  }

  // ---------- in the library ----------
  renderList() {
    const { $, esc } = this.c, king = r => `<span class="repKing cg-wrap ${r.color}" aria-hidden="true"><piece class="king ${r.color}"></piece></span>`;
    const next = this.nextToTrain();
    const l = [...this.list].sort((a, b) => (b.color === 'white') - (a.color === 'white') || b.home - a.home || a.name.localeCompare(b.name));
    $('#repList').innerHTML = `<div class="shelfHead"><h2>Your repertoires</h2><button id="repNew" class="btn" type="button">New</button></div>${next ? `<button id="repToday" class="btn primary" type="button">Train today's moves</button>` : ''}` + (l.length ? `<div class="books">${l.map(r => {
      const s = R.statsOf(r), t = r.active && this.todayFor(r), n = t ? t.due.length + t.fresh.length : 0, role = r.active ? (r.home ? 'Main' : 'Main for now') : r.home ? 'Main, set aside for now' : 'Secondary';
      return `<div class="book"><button type="button" class="bookOpen" data-id="${esc(r.id)}">${king(r)}<span class="bookText"><b>${esc(r.name)}</b><small>${role} · ${s.mine} of your moves</small>${n ? `<small class="todo">${n} to train today</small>` : ''}${s.open ? `<small class="warn">${s.open} to decide</small>` : ''}</span></button></div>`;
    }).join('')}</div>` : '<p class="muted small">The openings you play, collected from your books. Open a book, go to a move and tap <b>+ Repertoire</b>.</p>') + '<p id="repSync" class="muted small" hidden></p>';
    this.renderSync();
  }
  freeName(color) { const base = color === 'white' ? 'White' : 'Black'; let n = 1, name = base; while (this.list.some(r => r.name === name)) name = `${base} ${++n}`; return name; }
  async create(name, color) {
    const r = R.newRep(name || this.freeName(color), color);
    this.list.push(r); R.tidyReps(this.list); await this.save(r); return r;
  }
  createDialog() {
    const { $, openDialog, closeDialog } = this.c;
    openDialog(`<h2>New repertoire</h2><form id="repForm"><label class="check"><input type="radio" name="rc" value="white" checked> You play White</label><label class="check"><input type="radio" name="rc" value="black"> You play Black</label>
      <input id="repName" type="text" maxlength="60" placeholder="Name (optional)" aria-label="Name"><div class="row"><button class="btn primary" type="submit">Create</button><button class="btn" data-close type="button">Cancel</button></div></form>`, { focus: false });
    $('#repForm').onsubmit = async e => { e.preventDefault(); const r = await this.create($('#repName').value.trim(), document.querySelector('[name=rc]:checked').value); closeDialog(); this.open(r.id, 'library'); };
  }

  // ---------- one repertoire ----------
  open(id, back = this.back, tab = 'moves') {
    const r = this.list.find(x => x.id === id); if (!r) return;
    this.train?.stop(); this.train = null;
    this.rep = r; this.back = back; this.tab = tab; this.orient = r.color; this.extra = null;
    this.root = r.roots[0]; this.path = [];
    this.c.ls.set('lastRep', id);
    this.c.showView('rep'); this.render();
  }
  quit() { this.stopCheck(); this.train?.stop(); this.train = null; }
  leave() { this.quit(); this.c.showView(this.back); }
  goBack() { if (this.train) { this.stopTraining(); return true; } if (this.extra) { this.extra = null; this.render(); return true; } this.leave(); return true; }
  get fen() { return this.extra?.fen || this.path.at(-1)?.fen || this.root; }
  get pos() { return this.rep.pos[posKey(this.fen)]; }
  goPath(root, sans) {
    this.root = root; this.path = []; this.extra = null; this.tab = 'moves';
    for (const s of sans) { const m = tryMove(this.fen, s); if (!m) break; this.path.push(m); }
    this.render();
  }
  // How to get to a position: the shortest way through the repertoire
  pathOf(key) {
    const seen = new Set(), todo = this.rep.roots.map(r => ({ root: r, fen: r, sans: [] }));
    for (const x of todo) {
      const k = posKey(x.fen); if (seen.has(k)) continue; seen.add(k);
      if (k === key) return x;
      for (const [san, m] of Object.entries(this.rep.pos[k]?.moves || {})) todo.push({ root: x.root, fen: m.fen, sans: [...x.sans, san] });
    }
    return null;
  }
  goGap(g) { this.goPath(g.root, g.sans); this.engineOn = true; this.render(); }
  goKey(key) { const p = this.pathOf(key); if (p) this.goPath(p.root, p.sans); }
  step(san) { const m = tryMove(this.fen, san); if (!m) return; this.path.push(m); this.extra = null; this.render(); }
  nav(d) {
    if (this.train && d !== 'flip') return;
    if (d === 'flip') this.orient = this.orient === 'white' ? 'black' : 'white';
    else if (d === 'start') { this.path = []; this.extra = null; }
    else if (d === 'prev') { if (this.extra) this.extra = null; else this.path.pop(); }
    else if (d === 'next' && !this.extra && this.pos) return this.step(this.pos.play || Object.keys(this.pos.moves)[0]);
    this.render();
  }
  legal(fen) { return new Chess(fen).moves({ verbose: true }); }
  played(from, to) {
    if (this.train) return this.train.played(from, to);
    let m; try { const x = new Chess(this.fen).move({ from, to, promotion: 'q' }); m = tryMove(this.fen, x.san); } catch { return this.render(); }
    if (this.pos?.moves[m.san]) return this.step(m.san);
    if (this.extra) { this.extra = null; return this.render(); }       // first decide about the move before it
    this.extra = m;
    if (this.c.ls.get('repAuto', false)) return this.addExtra();
    this.render();
  }
  async addExtra() {
    const before = this.path.at(-1)?.fen || this.root, m = this.extra; if (!m) return;
    const { conflicts } = R.addMove(this.rep, before, m.san);
    // played by hand where another move is played already: an alternative, not a question from a book
    if (conflicts.length) { delete this.rep.pos[conflicts[0]].open; this.c.toast(`${m.san} added as an alternative`); }
    this.path.push(m); this.extra = null; this.render(); await this.save(this.rep);
  }

  render() {
    const { $, esc } = this.c, r = this.rep; if (!r) return;
    $('#rep').classList.toggle('training', !!this.train);
    if (this.train) return this.renderTraining();
    const fen = this.fen, b = new Chess(fen), turn = b.turn() === 'w' ? 'white' : 'black', last = this.extra || this.path.at(-1);
    const dests = new Map(); if (!this.extra) for (const m of b.moves({ verbose: true })) { if (!dests.has(m.from)) dests.set(m.from, []); dests.get(m.from).push(m.to); }
    this.cg.set({ fen, turnColor: turn, orientation: this.orient, lastMove: last && [last.from, last.to], check: b.inCheck() ? turn : false, movable: { color: this.extra ? undefined : turn, dests } });
    this.cg.setAutoShapes([]);
    $('#bookTitle').textContent = r.name;
    const text = R.lineText(this.root, this.path.map(m => m.san));
    $('#repStatus').innerHTML = `${text ? `<b>${esc(text)}</b>` : 'Start position'} · ${turn === 'white' ? 'White' : 'Black'} to move`;
    $('#repStatus').scrollLeft = 1e6;
    const open = R.openKeys(r).length + R.warningsOf(r).length;
    for (const t of document.querySelectorAll('#repTabs [data-tab]')) t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
    $('#repTabs [data-tab=decide]').textContent = open ? `To do (${open})` : 'To do';
    this.renderPane();
    this.analyse(b);
  }
  renderTraining() {
    const { $, esc } = this.c, { fen, last, open, arrow } = this.train.board(), b = new Chess(fen), turn = b.turn() === 'w' ? 'white' : 'black', dests = new Map();
    if (open) for (const m of b.moves({ verbose: true })) { if (!dests.has(m.from)) dests.set(m.from, []); dests.get(m.from).push(m.to); }
    this.cg.set({ fen, turnColor: turn, orientation: this.orient, lastMove: last ? [last.from, last.to] : undefined, check: b.inCheck() ? turn : false, movable: { color: open ? turn : undefined, dests } });
    this.cg.setAutoShapes(arrow || []);
    $('#bookTitle').textContent = this.rep.name;
    $('#repStatus').innerHTML = `<b>${esc(this.train.text())}</b>&nbsp;`; $('#repStatus').scrollLeft = 1e6;
    $('#repPane').innerHTML = this.train.html(); $('#repOut').hidden = true;
  }
  label(san, fen = this.fen) { const p = plyOfFen(fen); return `${Math.floor(p / 2) + 1}${p % 2 ? '...' : '.'}${san}`; }
  srcHtml(m, key, san) {
    const { esc } = this.c;
    return m.src.slice(0, 3).map((s, i) => `<button type="button" class="link" data-src="${i}" data-key="${esc(key)}" data-san="${esc(san)}">${esc(s.title)}${s.game ? ' › ' + esc(s.game) : ''}</button>`).join('') + (m.src.length > 3 ? `<span class="muted small">and ${m.src.length - 3} more</span>` : '');
  }
  movesHtml() {
    const { esc, ls } = this.c, r = this.rep, auto = `<label class="check"><input id="repAuto" type="checkbox" ${ls.get('repAuto', false) ? 'checked' : ''}> Add the moves I play on the board</label>`;
    if (this.extra) return `<p><b>${esc(this.label(this.extra.san, this.path.at(-1)?.fen || this.root))}</b> is not in this repertoire.</p><div class="row"><button class="btn primary" data-do="add" type="button">Add it</button><button class="btn" data-do="undo" type="button">Take it back</button></div>${auto}`;
    const p = this.pos, mine = R.isMine(r, this.fen), key = posKey(this.fen);
    if (!p) return `<p class="muted">${mine ? 'You have no answer here yet.' : 'The line ends here.'} Play a move on the board to go on, or add lines from a book.</p>${mine && this.path.length && !r.skip?.[key] ? '<div class="row"><button type="button" class="btn" data-do="skip">No answer needed</button></div>' : ''}${auto}`;
    const sans = Object.keys(p.moves).sort((a, b) => (b === p.play) - (a === p.play));
    return `<h3 class="repHead">${mine ? 'You play' : `${r.color === 'white' ? 'Black' : 'White'} can play`}</h3>${sans.map(san => {
      const m = p.moves[san], own = mine && san === p.play, note = m.src.find(s => s.note)?.note || '';
      return `<div class="repMove${own ? ' own' : ''}"><div class="repRow"><button type="button" class="repSan" data-go="${esc(san)}">${esc(this.label(san))}${m.nags.map(x => esc(NAG_TEXT[x] || '')).join('')}</button>
        ${mine && !own ? `<span class="muted small">${p.open === san ? 'to decide' : 'alternative'}</span><button type="button" class="ghost small" data-play="${esc(san)}">Play this</button>` : ''}
        <button type="button" class="bookMenu" data-del="${esc(san)}" aria-label="Remove ${esc(san)}">✕</button></div>
        ${own && R.isWarning(m) ? this.evHtml(m, p) : ''}${note ? `<p class="repNote">${esc(note)}</p>` : ''}<div class="repSrc">${this.srcHtml(m, key, san)}</div></div>`;
    }).join('')}${auto}`;
  }
  linesHtml() {
    const { esc } = this.c, l = this.lines = R.linesOf(this.rep), max = 300;
    if (!l.length) return '<p class="muted">No lines yet.</p>';
    return `<p class="muted small">${l.length} line${l.length === 1 ? '' : 's'}</p><div class="exList repLines">${l.slice(0, max).map((x, i) => `<button type="button" data-line="${i}"><span>${esc(R.lineText(x.root, x.sans))}${x.joins ? ' <span class="muted">(joins another line)</span>' : ''}</span></button>`).join('')}</div>${l.length > max ? `<p class="muted small">and ${l.length - max} more</p>` : ''}`;
  }
  decideHtml() {
    const { esc, miniBoard } = this.c, keys = R.openKeys(this.rep);
    if (!keys.length) return '<p class="muted">Nothing to choose. When two books give you different moves in the same position, you choose between them here.</p>';
    return keys.slice(0, 50).map(k => {
      const p = this.rep.pos[k], card = (san, what) => `<div class="repChoice"><small class="muted">${what}</small><button type="button" class="btn" data-choose="${esc(san)}" data-key="${esc(k)}">${esc(this.label(san, p.fen))}</button><div class="repSrc">${this.srcHtml(p.moves[san], k, san)}</div></div>`;
      return `<div class="card repDecide">${miniBoard(p.fen, `data-key="${esc(k)}" role="button" tabindex="0" aria-label="Show on the board"`)}<div class="repChoices">${card(p.play, 'You play')}${card(p.open, 'New')}</div></div>`;
    }).join('') + (keys.length > 50 ? `<p class="muted small">and ${keys.length - 50} more</p>` : '');
  }
  async paneClick(e) {
    const b = e.target.closest('button,.mini'); if (!b) return;
    const d = b.dataset, r = this.rep;
    if (this.train && d.do) return this.train.click(d.do);
    if (d.do === 'train') return this.startTraining(r);
    if (d.do === 'more') return this.startTraining(r, this.back, 10);
    if (d.do === 'active') { R.setActive(this.list, r); this.render(); return this.saveColor(r); }
    if (d.game !== undefined || d.gdo !== undefined || d.gdrop !== undefined) return this.gameClick(d);
    if (d.do === 'check') return this.checkMoves();
    if (d.do === 'checkstop') { this.stopCheck(); return this.renderPane(); }
    if (d.gap) return this.goGap(R.gapsOf(r)[+d.gap]);
    if (d.skip || d.do === 'skip') { R.skipGap(r, d.skip || posKey(this.fen)); this.render(); return this.save(r); }
    if (d.keep) { const p = r.pos[d.keep]; p.moves[p.play].ev.keep = 1; this.render(); return this.save(r); }
    if (d.rename) return this.renameChapter(d.rename);
    if (d.src !== undefined) return this.c.openInBook(r.pos[d.key].moves[d.san].src[+d.src], r.pos[d.key].fen, d.san);
    if (d.go) return this.step(d.go);
    if (d.line) { const l = this.lines[+d.line]; return this.goPath(l.root, l.sans); }
    if (d.do === 'add') return this.addExtra();
    if (d.do === 'undo') { this.extra = null; return this.render(); }
    if (b.classList.contains('mini')) return this.goKey(d.key);
    if (d.choose) R.choose(r, d.key, d.choose);
    else if (d.play) R.choose(r, posKey(this.fen), d.play);
    else if (d.del) {
      if (!d.sure) { d.sure = 1; b.textContent = 'Remove?'; b.classList.add('sure'); return; }
      R.removeMove(r, posKey(this.fen), d.del);
    } else return;
    this.render(); await this.save(r);
  }
  // ---------- to do ----------
  todoHtml() {
    const r = this.rep, { esc } = this.c, gaps = R.gapsOf(r), warn = R.warningsOf(r), left = R.unchecked(r).length, max = 100;
    return `<h3 class="repHead">Choose your move</h3>${this.decideHtml()}
      <h3 class="repHead">Gaps${gaps.length ? ` (${gaps.length})` : ''}</h3>${gaps.length ? `<p class="muted small">Here your opponent has moved and you have no answer yet.</p>${gaps.slice(0, max).map((g, i) => `<div class="repRow repGap"><button type="button" data-gap="${i}">${esc(R.lineText(g.root, g.sans))}</button><button type="button" class="ghost small" data-skip="${esc(g.key)}">Not needed</button></div>`).join('')}${gaps.length > max ? `<p class="muted small">and ${gaps.length - max} more</p>` : ''}` : '<p class="muted">Every move of your opponents that you added has an answer.</p>'}
      <h3 class="repHead">Stockfish's opinion</h3>${warn.map(k => { const p = r.pos[k], m = p.moves[p.play]; return `<div class="card repDecide">${this.c.miniBoard(p.fen, `data-key="${esc(k)}" role="button" tabindex="0" aria-label="Show on the board"`)}<div>${this.evHtml(m, p)}<div class="row"><button type="button" class="ghost small" data-keep="${esc(k)}">Keep my move</button></div></div></div>`; }).join('')}
      ${this.checking ? `<div class="trainBar"><span class="t"><i style="width:${Math.round(100 * this.checking.done / this.checking.total)}%"></i></span><span class="small">${this.checking.done} of ${this.checking.total}</span><button type="button" class="ghost small" data-do="checkstop">Stop</button></div>`
        : left ? `<p class="muted small">Stockfish can check ${left === 1 ? 'one move' : `${left} moves`} of yours for mistakes${left > 60 ? `, in about ${Math.ceil(left / 90)} minutes` : ''}. It only warns, nothing is changed.</p><button type="button" class="btn" data-do="check">Check my moves</button>`
        : warn.length ? '' : '<p class="muted">No mistakes found in your moves.</p>'}
      ${this.gamesHtml()}`;
  }
  gamesHtml() {
    const { esc } = this.c, g = this.rep.games, times = n => `${n} game${n === 1 ? '' : 's'}`;
    const row = (x, i) => `<div class="repGame"><button type="button" data-game="${i}"><span>${esc(R.lineText(this.rep.roots[0], x.sans)) || 'Start'}</span><b>${x.kind === 'left' ? `You played ${esc(this.label(x.san, x.fen))}, not ${esc(x.play)}` : `They played ${esc(this.label(x.san, x.fen))}`}</b><small class="muted">${times(x.n)}, last ${esc(x.last)}</small></button><button type="button" class="ghost small" data-gdo="${i}">${x.kind === 'left' ? 'Repeat today' : 'Add it'}</button><button type="button" class="bookMenu" data-gdrop="${i}" aria-label="Remove from the list">✕</button></div>`;
    const part = (kind, title) => { const l = g.items.map((x, i) => [x, i]).filter(([x]) => x.kind === kind); return l.length ? `<h4>${title}</h4>${l.slice(0, 40).map(([x, i]) => row(x, i)).join('')}${l.length > 40 ? `<p class="muted small">and ${l.length - 40} more</p>` : ''}` : ''; };
    return `<h3 class="repHead">Your own games</h3>${g ? `<p class="small">${times(g.games)} of ${esc(g.name)} as ${this.rep.color === 'white' ? 'White' : 'Black'}, ${g.kept} followed the repertoire to the end of a line.</p>${part('left', 'Where you left it')}${part('new', 'What it does not cover')}` : '<p class="muted small">Open a PGN with games you played, to see where you left your repertoire and what it does not cover yet.</p>'}
      <label class="btn" for="gamesIn">${g ? 'Check other games' : 'Check my games'}</label><input id="gamesIn" type="file" accept=".pgn,application/x-chess-pgn,application/vnd.chess-pgn" hidden>`;
  }
  async openGames(file) {
    const { $, esc, ls, toast, openDialog, closeDialog } = this.c;
    let games; try { games = await this.c.splitGames(file); } catch (err) { return toast(`${file.name}: ${err?.message || err}`, 6000); }
    const names = playersOf(games); if (!names.length) return toast('There are no games with player names in this file', 5000);
    const mine = ls.get('myNames', []), me = names.find(([n]) => mine.includes(n))?.[0] || names[0][0];
    openDialog(`<h2>${games.length} game${games.length === 1 ? '' : 's'}</h2><form id="gForm"><label>Which player are you?<select id="gName">${names.slice(0, 200).map(([n, k]) => `<option value="${esc(n)}" ${n === me ? 'selected' : ''}>${esc(n)} (${k})</option>`).join('')}</select></label><div class="row"><button class="btn primary" type="submit">Check</button><button class="btn" data-close type="button">Cancel</button></div></form>`, { focus: false });
    $('#gForm').onsubmit = async e => {
      e.preventDefault();
      const name = $('#gName').value, reps = this.list.filter(r => r === this.rep || (r.active && r.color !== this.rep.color)), said = [];
      ls.set('myNames', [name, ...mine.filter(x => x !== name)].slice(0, 10));
      e.target.querySelector('[type=submit]').textContent = 'Checking…'; await new Promise(r => setTimeout(r, 30));
      for (const r of reps) { const g = checkGames(r, games, name); if (!g.games) continue; r.games = g; await this.save(r); said.push(`${r.name}: ${g.items.length} to look at`); }
      closeDialog(); this.render(); toast(said.join(' · ') || `${name} has no games as ${this.rep.color === 'white' ? 'White' : 'Black'} in this file`, 5000);
    };
  }
  gameClick(d) {
    const r = this.rep, i = +(d.game ?? d.gdo ?? d.gdrop), x = r.games?.items[i]; if (!x) return;
    if (d.game !== undefined) return this.goPath(r.roots[0], x.sans);
    if (d.gdo !== undefined) {
      if (x.kind === 'left') {
        const id = T.cardId(x.key, r.pos[x.key]?.play), rec = this.recOf(r);
        if (T.bringBack(rec, id)) { this.saveRec(rec); this.c.toast('It is in today\'s training'); } else this.c.toast('You have not learnt this move yet. It comes with the new ones.', 4000);
      } else if (R.addMove(r, x.fen, x.san)) {
        r.games.items.splice(i, 1); this.save(r); this.c.toast(`${x.san} added. Now choose your answer.`, 4000);
        this.goPath(r.roots[0], [...x.sans, x.san]); this.engineOn = true; return this.render();
      }
    }
    r.games.items.splice(i, 1); this.render(); return this.save(r);
  }
  evHtml(m, p) { const { esc } = this.c, san = Object.keys(p.moves).find(s => p.moves[s] === m); return `<p class="warn small">Stockfish prefers <b>${esc(this.label(m.ev.best, p.fen))}</b>. After ${esc(this.label(san, p.fen))} you stand at ${fmtEval({ cp: m.ev.cp })}, about ${m.ev.lost}% fewer winning chances.</p>`; }
  // One move after the other, quickly; the doubtful ones once more, slower. Goes on where it was stopped.
  async checkMoves() {
    const r = this.rep, keys = R.unchecked(r), run = this.checking = { done: 0, total: keys.length }, engine = this.c.getEngine();
    this.engineOn = false; this.c.keepAwake(true); this.render();
    const score = async (fen, ms) => {
      const c = new Chess(fen); if (c.isCheckmate()) return { cp: 1000, best: '' };      // the reader's move gave mate
      if (c.isGameOver()) return { cp: 0, best: '' };
      const a = await engine.analyse(fen, { movetime: ms, multipv: 1 }); if (!a?.lines[0]) return null;
      return { cp: R.scoreFor(r, a.lines[0]), best: a.lines[0].pv[0] };
    };
    try {
      for (const k of keys) {
        if (this.checking !== run) break;
        const p = r.pos[k], san = p?.play, m = p?.moves[san]; if (!m) continue;
        let ev = null;
        for (const ms of [250, 1500]) {
          const a = await score(p.fen, ms); if (!a) break;
          const b = a.best === san ? a : await score(m.fen, ms); if (!b) break;
          ev = { cp: b.cp, lost: a.best === san ? 0 : R.lostBy(a.cp, b.cp), best: a.best };
          if (ev.lost < 7) break;
        }
        if (this.checking !== run || !ev) break;         // stopped, or the engine was needed elsewhere
        m.ev = ev; run.done++;
        if (run.done % 20 === 0) await this.save(r);
        if (this.tab === 'decide' && this.rep === r && !this.train) this.renderPane();
      }
    } catch { this.c.toast('Stockfish could not start here.'); }
    if (this.checking === run) this.checking = null;
    this.c.keepAwake(false); await this.save(r);
    if (this.rep === r && !this.train && !this.c.$('#rep').hidden) this.render();
  }
  stopCheck() { if (!this.checking) return; this.checking = null; this.c.getEngine().stop(); }
  renderPane() {
    const { $ } = this.c, pane = $('#repPane'), at = pane.scrollTop;
    pane.innerHTML = this.tab === 'moves' ? this.movesHtml() : this.tab === 'lines' ? this.linesHtml() : this.tab === 'train' ? this.trainHtml() : this.todoHtml();
    if (this.shown === this.tab) pane.scrollTop = at; this.shown = this.tab;
  }

  analyse(b) {
    const { $, esc, getEngine } = this.c, out = $('#repOut');
    $('#repEngine').setAttribute('aria-pressed', String(this.engineOn)); out.hidden = !this.engineOn;
    if (this.engineOn) this.stopCheck();
    if (!this.engineOn) { if (this.ran && !this.checking) getEngine().stop(); this.ran = false; return; }
    this.ran = true;
    if (b.isGameOver()) { out.innerHTML = '<span class="muted">Game over</span>'; return; }
    const fen = this.fen; out.innerHTML = '<span class="muted">Stockfish is thinking…</span>';
    getEngine().analyse(fen, { depth: 22, multipv: 3, onInfo: ({ depth, lines }) => {
      if (this.fen !== fen || $('#rep').hidden) return;
      out.innerHTML = lines.map(l => `<div class="pv"><span class="ev">${fmtEval(l)}</span><span>${esc(R.lineText(fen, l.pv.slice(0, 10)))}</span></div>`).join('') + `<div class="meta">Stockfish 18 · depth ${depth}</div>`;
      const u = lines[0]?.uci?.[0]; if (u) this.cg.setAutoShapes([{ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: 'paleBlue' }]);
    } }).catch(() => { out.innerHTML = '<span class="muted">Stockfish could not start here.</span>'; });
  }

  // ---------- its settings ----------
  menu() {
    if (this.train) this.stopTraining();
    const { $, esc, openDialog, closeDialog, toast } = this.c, r = this.rep, home = this.list.find(x => x.color === r.color && x.home), s = R.statsOf(r);
    openDialog(`<h2>${esc(r.name)}</h2><p class="muted small">${r.color === 'white' ? 'White' : 'Black'} · ${s.mine} of your moves, ${R.linesOf(r).length} lines. ${r.active ? 'This is the one you train.' : `You train <b>${esc(this.list.find(x => x.color === r.color && x.active)?.name)}</b> now.`}</p>
      <label>Name<input id="rName" type="text" maxlength="60" value="${esc(r.name)}"></label>
      <div class="row">${r.active ? '' : '<button id="rActive" class="btn primary" type="button">Train this one for now</button>'}${r.active && !r.home ? `<button id="rBack" class="btn primary" type="button">Back to ${esc(home.name)}</button>` : ''}${r.home ? '' : '<button id="rHome" class="btn" type="button">Make it the main one</button>'}</div>
      <div class="row"><label class="btn" for="rFile">Add a PGN file</label><input id="rFile" type="file" accept=".pgn,application/x-chess-pgn,application/vnd.chess-pgn" hidden><button id="rPgn" class="btn" type="button">Save as PGN</button></div>
      <div class="row"><button id="rSave" class="btn" type="button">Close</button><button id="rDel" class="btn" type="button">Delete</button></div>`, { focus: false });
    const name = () => { const n = $('#rName').value.trim(); if (n && n !== r.name) { r.name = n; r.updated = Date.now(); this.save(r); } };
    const role = (f, x, msg) => async () => { name(); f(this.list, x); await this.saveColor(r); closeDialog(); this.render(); toast(msg); };
    if ($('#rActive')) $('#rActive').onclick = role(R.setActive, r, `${r.name} takes the place of ${home.name} for now`);
    if ($('#rBack')) $('#rBack').onclick = role(R.setActive, home, `${home.name} is the one you train again`);
    if ($('#rHome')) $('#rHome').onclick = role(R.setHome, r, `${r.name} is now your main repertoire for ${r.color === 'white' ? 'White' : 'Black'}`);
    $('#rSave').onclick = () => { name(); closeDialog(); this.render(); };
    $('#rPgn').onclick = async () => {
      name();
      if (!Object.keys(r.pos).length) return toast('There are no moves in it yet');
      try { await this.c.save(r.name.replace(/[^\p{L}\p{N}\- ]+/gu, '').trim().slice(0, 60) + '.pgn', R.repToPgn(r), 'application/x-chess-pgn'); } catch (err) { toast('Not saved: ' + (err?.message || err)); }
    };
    $('#rFile').onchange = async e => {
      const f = e.target.files[0]; if (!f) return; name();
      try { const { title, games } = await this.c.readGames(f); this.addDialog({ title, games, rep: r }); } catch (err) { closeDialog(); toast(`${f.name}: ${err?.message || err}`, 6000); }
    };
    $('#rDel').onclick = async e => {
      if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = 'Tap again to delete all its moves'; return; }
      this.list = this.list.filter(x => x !== r); await store.delRep(r.id); this.recs.delete(r.id); R.tidyReps(this.list); await this.saveColor(r);
      this.rep = null; closeDialog(); this.c.showView('library'); toast(`${r.name} deleted`);
    };
  }

  // ---------- adding from a book ----------
  // Whether the move shown in the book is in a repertoire already
  has(n) { return !!n?.parent && this.list.some(r => r.pos[posKey(n.parent.fen)]?.moves[n.san]); }
  // from: { title, games, rep } for a PGN file; otherwise the move and the book on the study board
  addDialog(from) {
    const { $, esc, ls, openDialog, closeDialog, toast } = this.c, S = this.c.S, n = from ? null : S.node, g = from ? null : S.g;
    if (!from && !n) return;
    const book = from ? { title: from.title } : { id: S.rec.id, title: S.rec.title }, games = from?.games || S.P.games;
    const chapter = !from && S.P.course ? games.filter(x => x.chapter === g.chapter) : [];
    const what = [];
    if (n?.parent) what.push(['to', nextOf(n) ? `Up to ${this.label(n.san, n.parent.fen)}` : `This line, up to ${this.label(n.san, n.parent.fen)}`]);
    if (n && nextOf(n)) what.push(['line', 'The whole line, to its end']);
    if (n?.kids.some(k => !k.note)) what.push(['tree', n.parent ? 'The whole line with every side line after this move' : 'Everything on this page']);
    if (g?.id >= 0 && n.parent) what.push(['game', 'Everything on this page']);
    if (chapter.length > 1) what.push(['chapter', `The whole chapter: ${g.chapter}`]);
    if (from || games.length > 1) what.push(['book', from ? 'All its games' : 'The whole book']);
    if (!what.length) return toast('There is no move to add here');
    let scope = what.some(w => w[0] === 'line') ? 'line' : what[0][0];
    let to = from?.rep?.id || (this.list.some(r => r.id === ls.get('lastRep', '')) ? ls.get('lastRep', '') : this.list.find(r => r.color === S.orient && r.active)?.id) || 'new-' + S.orient;
    const target = () => this.list.find(r => r.id === to) || R.newRep('', to.slice(4));
    const gameOf = new Map(); if (from || chapter.length || games.length > 1) for (const x of games) for (const k of x.nodes) gameOf.set(k, x.title);
    const nodes = (r, s) => ['game', 'chapter', 'book'].includes(s) ? R.nodesOf(r, 'games', { games: s === 'game' ? [g] : s === 'chapter' ? chapter : games }) : R.nodesOf(r, s, { n });
    const draw = () => {
      const r = target();
      openDialog(`<h2>Add to a repertoire</h2>
        <select id="aTo" aria-label="Repertoire">${this.list.map(x => `<option value="${esc(x.id)}" ${x.id === to ? 'selected' : ''}>${esc(x.name)} (${x.color === 'white' ? 'White' : 'Black'})</option>`).join('')}<option value="new-white" ${to === 'new-white' ? 'selected' : ''}>New repertoire for White</option><option value="new-black" ${to === 'new-black' ? 'selected' : ''}>New repertoire for Black</option></select>
        <div class="repWhat">${what.map(([s, t]) => { const { added, conflicts } = R.addNodes(r, nodes(r, s), {}, true); return `<label class="check"><input type="radio" name="aw" value="${s}" ${s === scope ? 'checked' : ''}><span><b>${esc(t)}</b><br><small class="muted">${added ? `${added} new move${added === 1 ? '' : 's'}` : 'All in it already'}${conflicts.length ? `, ${conflicts.length} where you play something else` : ''}</small></span></label>`; }).join('')}</div>
        <div class="row"><button id="aOk" class="btn primary" type="button">Add</button><button class="btn" data-close type="button">Cancel</button></div>`, { focus: false });
      $('#aTo').onchange = e => { to = e.target.value; scope = document.querySelector('[name=aw]:checked').value; draw(); };
      $('#aOk').onclick = async () => {
        scope = document.querySelector('[name=aw]:checked').value;
        const rep = this.list.find(x => x.id === to) || await this.create('', to.slice(4));
        const { added, conflicts } = R.addNodes(rep, nodes(rep, scope), { book: book.id, title: book.title, game: k => gameOf.get(k) || (g?.id >= 0 ? g.title : '') });
        await this.save(rep); ls.set('lastRep', rep.id); closeDialog();
        if (!$('#rep').hidden) this.render(); else this.mark(n);
        if (!conflicts.length) return toast(added ? `${added} move${added === 1 ? '' : 's'} added to ${rep.name}` : `All of it was in ${rep.name} already`, 3500);
        openDialog(`<h2>${added} move${added === 1 ? '' : 's'} added</h2><p>In ${conflicts.length === 1 ? 'one position' : `${conflicts.length} positions`} you already play something else. Your move stays until you choose.</p><div class="row"><button id="aDecide" class="btn primary" type="button">Choose now</button><button class="btn" data-close type="button">Later</button></div>`);
        $('#aDecide').onclick = () => { closeDialog(); this.open(rep.id, $('#rep').hidden ? 'study' : this.back, 'decide'); };
      };
    };
    draw();
  }
  mark(n) {
    const b = this.c.$('#repAdd'), on = this.has(n);
    b.textContent = on ? '✓ Repertoire' : '+ Repertoire'; b.classList.toggle('in', on);
  }
}
