// The panel with the engine's lines, under the board of a book and of a repertoire, and its settings.
import { fmtEval } from './engine.js';
import { cloudEval, boardUrl } from './lichess.js';
import { platform } from './platform.js';

const GEAR = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg>';
const TIMES = [[5, '5 seconds'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute'], [300, '5 minutes']];

const cores = platform.engine?.cores || 1;
export const DEFAULTS = { lines: 3, time: 15, threads: Math.max(1, Math.floor(cores / 2)), hash: 64, lichess: false };

export class Analysis {
  // c: { out: the panel, esc, ls, openDialog, closeDialog, getEngine, side(): who is at the bottom, onTop(line, text), onPick(sans) or nothing }
  constructor(c) {
    this.c = c; this.fen = null; this.run = 0;
    c.out.innerHTML = `<div class="lines"></div><div class="meta"><span class="who"></span><button type="button" class="ghost small" data-a="lichess" title="Open this position on lichess.org">Lichess ↗</button><button type="button" class="ghost small" data-a="set" aria-label="Engine settings" title="Engine settings">${GEAR}</button></div>`;
    this.box = c.out.querySelector('.lines'); this.who = c.out.querySelector('.who');
    this.box.classList.toggle('pick', !!c.onPick);
    c.out.addEventListener('click', e => {
      const a = e.target.closest('[data-a]')?.dataset.a, m = e.target.closest('.m');
      if (a === 'set') return this.settings();
      if (a === 'lichess') return this.fen && platform.openUrl(boardUrl(this.fen, c.side()));
      if (m && c.onPick && this.lines?.[+m.dataset.l]) c.onPick(this.lines[+m.dataset.l].pv.slice(0, +m.dataset.j + 1));
    });
    // a tap needs its move to stay in place until the finger is up
    this.box.addEventListener('pointerdown', () => { this.held = performance.now(); });
    addEventListener('pointerup', () => { if (this.held) setTimeout(() => { this.held = 0; if (this.late) { this.late(); this.late = null; } }, 60); });
    addEventListener('pointercancel', () => { this.held = 0; });
    document.addEventListener('visibilitychange', () => {
      if (!this.fen || c.out.hidden || !c.out.offsetParent && !document.hidden) return;
      if (document.hidden) c.getEngine().stop(); else this.show(this.fen);
    });
  }
  get set() { return { ...DEFAULTS, ...this.c.ls.get('engine', {}) }; }
  say(text) { this.lines = null; this.box.innerHTML = `<span class="muted">${this.c.esc(text)}</span>`; this.who.textContent = ''; }
  stop() { this.run++; this.fen = null; }

  async show(fen) {
    const run = ++this.run, set = this.set, now = () => run === this.run; this.fen = fen;
    const engine = this.c.getEngine();
    let why = '';
    if (set.lichess) {
      engine.stop(); this.say('Asking Lichess…');
      await new Promise(r => setTimeout(r, 250)); if (!now()) return;      // no questions while the reader runs through the moves
      try {
        const got = await cloudEval(fen, set.lines); if (!now()) return;
        if (got) return this.draw(fen, got.lines, `Lichess · depth ${got.depth}`);
      } catch { why = 'Lichess not reached · '; }
      if (!now()) return;
    }
    this.say('Stockfish is thinking…');
    engine.options = { threads: set.threads, hash: set.hash };
    engine.analyse(fen, {
      movetime: set.time * 1000, multipv: set.lines,
      onInfo: ({ depth, nps, lines }) => { if (now()) this.draw(fen, lines, `${why}${engine.flavor || 'Stockfish'} · depth ${depth}${nps ? ` · ${nps >= 1e6 ? (nps / 1e6).toFixed(1) + 'M' : Math.round(nps / 1000) + 'k'}/s` : ''}`); }
    }).catch(() => { if (now()) this.say('Stockfish could not start here.'); });
  }
  draw(fen, lines, who) {
    if (this.held && performance.now() - this.held < 1500) { const run = this.run; this.late = () => { if (run === this.run) this.draw(fen, lines, who); }; return; }
    const { esc } = this.c, [, turn, , , , full] = fen.split(' '), ply = (+full - 1) * 2 + (turn === 'b' ? 1 : 0);
    this.lines = lines; this.who.textContent = who;
    // rows stay, so one that was moved sideways keeps its place
    while (this.box.children.length < lines.length || this.box.firstElementChild?.className !== 'pv') { if (this.box.firstElementChild?.className !== 'pv') this.box.innerHTML = ''; this.box.insertAdjacentHTML('beforeend', '<div class="pv"></div>'); }
    while (this.box.children.length > lines.length) this.box.lastElementChild.remove();
    lines.forEach((l, i) => {
      const h = `<span class="ev">${fmtEval(l)}</span><span>${l.pv.map((s, j) => { const p = ply + j, no = Math.floor(p / 2) + 1; return `${p % 2 === 0 ? `<span class="muted">${no}.</span>` : j === 0 ? `<span class="muted">${no}...</span>` : ''}<span class="m" data-l="${i}" data-j="${j}">${esc(s)}</span>`; }).join(' ')}</span>`;
      const row = this.box.children[i]; if (row._h !== h) { row._h = h; row.innerHTML = h; }
    });
    this.c.onTop?.(lines[0], fmtEval(lines[0]));
  }

  settings() {
    const { openDialog, closeDialog, ls } = this.c, set = this.set, native = !!platform.engine && this.c.getEngine().native;
    const pick = (id, list, on) => `<select id="${id}">${list.map(([v, t]) => `<option value="${v}" ${v === on ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    const threads = [1, 2, 3, 4, 6, 8, 12, 16].filter(n => n < cores).concat(cores), hash = [16, 64, 128, 256, 512].filter(m => m <= Math.max(64, (platform.engine?.memory || 0) / 8));
    openDialog(`<h2>Engine</h2><div class="setList">
      <label><span>Lines shown</span>${pick('eLines', [1, 2, 3, 4, 5].map(n => [n, n]), set.lines)}</label>
      <label><span>Time for each position</span>${pick('eTime', TIMES, set.time)}</label>
      ${native ? `<label><span>Processor cores</span>${pick('eThreads', threads.map(n => [n, n === cores ? `all ${n}` : n]), Math.min(set.threads, cores))}</label>
      <label><span>Memory</span>${pick('eHash', hash.map(n => [n, n + ' MB']), set.hash)}</label>` : ''}</div>
      <p class="muted small">Fewer lines make it look deeper in the same time.${native ? ' More cores make it faster, but warm the phone and use more battery.' : ''}</p>
      <label class="check"><input id="eLichess" type="checkbox" ${set.lichess ? 'checked' : ''}> Ask Lichess first</label>
      <p class="muted small">Lichess has deep analysis stored for well-known positions, mostly openings. It is shown at once; for any other position Stockfish runs here. Each position you look at is then sent to lichess.org.</p>
      <div class="row"><button id="eOk" class="btn primary" type="button">Save</button><button class="btn" data-close type="button">Cancel</button></div>`, { focus: false });
    const $ = s => document.querySelector(s);
    $('#eOk').onclick = () => {
      ls.set('engine', { ...set, lines: +$('#eLines').value, time: +$('#eTime').value, lichess: $('#eLichess').checked, ...(native ? { threads: +$('#eThreads').value, hash: +$('#eHash').value } : {}) });
      closeDialog(); if (this.fen) this.show(this.fen);
    };
  }
}
