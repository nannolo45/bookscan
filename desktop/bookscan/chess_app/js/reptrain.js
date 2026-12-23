// A training session on the repertoire board: the app plays the opponent, the reader answers where a move is due.
// New moves are shown first, with the book's words, and asked for later in the same session. A missed move is shown,
// and comes back until it was found once. What is due when is in schedule.js.
import { tryMove } from './parser.js';
import * as R from './repertoire.js';
import * as T from './schedule.js';

const LEAD = 3;     // half-moves shown before the first question of a line

export class RepTrainer {
  // v: the RepView, today: { due, fresh } of schedule.js
  constructor(v, today) {
    this.v = v; this.c = v.c; this.rep = v.rep; this.rec = v.recOf(v.rep);
    this.want = new Map([...today.due.map(m => [m.id, 'due']), ...today.fresh.map(m => [m.id, 'new'])]);
    this.total = this.want.size; this.right = 0; this.missed = new Set(); this.isNew = new Set(today.fresh.map(m => m.id));
    this.lines = T.trainingLines(this.rep);
  }
  stop() { clearTimeout(this.timer); this.timer = null; }
  get step() { return this.line?.steps[this.i]; }
  after(ms, f) { this.stop(); this.timer = setTimeout(f, ms); }

  nextLine() {
    this.line = T.pickLine(this.lines, this.want);
    if (!this.line) { this.want.clear(); this.mode = 'done'; this.v.render(); return; }
    const first = this.line.steps.findIndex(s => s.mine && this.want.has(s.id));
    this.i = Math.max(0, first - LEAD); this.passed = null; this.fen = this.step.fen; this.last = null;
    this.go(600);
  }
  // Plays on until a move of the reader's is wanted
  go(ms = 420) {
    const s = this.step; this.msg = '';
    if (!s) { this.mode = 'end'; this.v.render(); return this.after(900, () => this.nextLine()); }
    const stage = s.mine && this.want.get(s.id);
    if (stage) { this.mode = stage === 'new' ? 'show' : 'ask'; return this.v.render(); }
    this.mode = 'auto'; this.v.render();
    this.after(ms, () => { this.move(); this.go(); });
  }
  move() { const s = this.step; this.last = tryMove(s.fen, s.san); this.fen = s.after; this.passed = s; this.i++; }

  played(from, to) {
    const s = this.step; if (!s || this.mode === 'auto') return this.v.render();
    const good = tryMove(s.fen, s.san), stage = this.want.get(s.id);
    if (good.from === from && good.to === to) {
      if (this.mode === 'show') { this.want.delete(s.id); this.want.set(s.id, 'learn'); }     // asked for later on
      else if (this.mode === 'ask') { if (stage !== 'again') { this.right++; this.note(s, true); } this.want.delete(s.id); }
      this.move(); return this.go();
    }
    if (this.mode === 'ask') {
      const p = this.rep.pos[s.key], other = Object.keys(p.moves).find(san => { const m = san !== s.san && tryMove(s.fen, san); return m && m.from === from && m.to === to; });
      if (other) { this.msg = `${other} is in your books too, but you chose another move here. Try again.`; return this.v.render(); }
      let san = ''; for (const x of this.v.legal(s.fen)) if (x.from === from && x.to === to) san = x.san;
      return this.miss(san);
    }
    this.v.render();
  }
  miss(san = '') {
    const s = this.step, stage = this.want.get(s.id);
    if (stage !== 'again') { this.missed.add(s.id); this.note(s, false); }
    this.want.delete(s.id); this.want.set(s.id, 'again');                                      // to the end of the queue
    this.mode = 'missed'; this.msg = san; this.v.render();
  }
  note(s, right) { T.answer(this.rec, s.id, right); this.v.saveRec(this.rec); }

  // ---------- what is on screen ----------
  board() {
    const s = this.step, open = ['show', 'ask', 'missed'].includes(this.mode), good = s && open && this.mode !== 'ask' ? tryMove(s.fen, s.san) : null;
    return { fen: this.fen, last: this.last, open, arrow: good && [{ orig: good.from, dest: good.to, brush: 'green' }] };
  }
  text() { return this.line ? R.lineText(this.line.root, this.line.steps.slice(0, this.i).map(s => s.san)) : ''; }
  words(s) {
    const { esc } = this.c; if (!s) return '';
    const m = this.rep.pos[s.key].moves[s.san], n = m.src.find(x => x.note);
    return `${n ? `<p class="repNote">${esc(n.note)}</p>` : ''}<div class="repSrc">${this.v.srcHtml(m, s.key, s.san)}</div>`;
  }
  html() {
    const { esc } = this.c, s = this.step, left = this.want.size, name = s && esc(this.v.label(s.san, s.fen));
    const head = `<div class="trainBar"><span class="t"><i style="width:${Math.round(100 * (this.total - left) / Math.max(1, this.total))}%"></i></span><span class="small">${this.total - left} of ${this.total}</span><button type="button" class="ghost small" data-do="stop">Stop</button></div>`;
    const them = this.passed && !this.passed.mine && this.rep.pos[this.passed.key].moves[this.passed.san].src.find(x => x.note);
    if (this.mode === 'show') return `${head}<p>New: <b>${name}</b>. Play it on the board.</p>${this.words(s)}`;
    if (this.mode === 'ask') return `${head}<p><b>Your move.</b></p>${this.msg ? `<p class="warn">${esc(this.msg)}</p>` : ''}<div class="row"><button type="button" class="btn" data-do="tell">Show me</button></div>`;
    if (this.mode === 'missed') return `${head}<p>${this.msg ? `Not ${esc(this.msg)}. ` : ''}You play <b>${name}</b>. Play it on the board, it comes back in a moment.</p>${this.words(s)}`;
    if (this.mode === 'done') return this.doneHtml();
    return `${head}${them ? `<p class="repNote">${esc(them.note)}</p>` : `<p class="muted">${this.mode === 'end' ? 'Well done.' : '&nbsp;'}</p>`}`;
  }
  doneHtml() {
    const learnt = [...this.isNew].filter(id => this.rec.cards[id]).length, old = this.total - this.isNew.size, bad = [...this.missed].filter(id => !this.isNew.has(id)).length;
    const next = this.v.nextToTrain();
    return `<div class="card"><h3>Done</h3><p>${[old ? `${old - bad} of ${old} remembered` : '', learnt ? `${learnt} new move${learnt === 1 ? '' : 's'} learnt` : ''].filter(Boolean).join(', ') || 'Nothing left to train'}.</p>
      <div class="row">${next ? `<button type="button" class="btn primary" data-do="next">${this.c.esc(next.rep === this.rep ? `Go on (${next.n})` : `${next.rep.name} (${next.n})`)}</button>` : ''}<button type="button" class="btn" data-do="stop">Close</button></div></div>`;
  }
  click(what) {
    if (what === 'tell') this.miss();
    else if (what === 'next') { const n = this.v.nextToTrain(); this.v.startTraining(n.rep); }
    else if (what === 'stop') this.v.stopTraining();
  }
}
