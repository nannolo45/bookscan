// Training built from the book: exercises, guess-the-move, and line drills.
import { Chess } from '../lib/chess.js';
import { bookKids, bookNext, bookLine, sideLines, pathTo, NAG_TEXT } from './parser.js';

const DAY = 86400000;
const GAPS = [0, 1, 3, 7, 16, 35]; // days, by box
const $ = s => document.querySelector(s);

function mv(n) { const p = n.ply - 1; const num = Math.floor(p / 2) + 1; return (p % 2 === 0 ? num + '.' : num + '...') + n.san; }
function sideOf(fen) { return fen.split(' ')[1] === 'w' ? 'white' : 'black'; }
function ft(n) { try { const c = new Chess(n.parent.fen); const m = c.move(n.san); return [m.from, m.to]; } catch { return undefined; } }
function lineText(nodes) { return nodes.map((n, i) => { const p = n.ply - 1; const num = Math.floor(p / 2) + 1; const lbl = p % 2 === 0 ? num + '.' : i === 0 ? num + '...' : ''; return lbl + n.san + n.nags.map(x => NAG_TEXT[x] || '').join(''); }).join(' '); }
function short(t, n = 3000) { t = (t || '').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

export class Trainer {
  constructor(ctx) { this.c = ctx; this.active = null; this.queue = null; }
  get S() { return this.c.S; }
  reset() { this.stop(); this.queue = null; }
  stop() { this.active = null; clearTimeout(this.t); document.body.classList.remove('drilling'); }
  // back to the choice of trainings; the board shows the book again
  quit() { this.stop(); this.queue = null; this.render(); const n = this.S.node; if (n) this.c.setBoard(n.fen); }
  get auto() { return this.c.ls.get('trainAuto', true); }
  pane() { return $('#pane-train'); }
  game(id) { return this.S.P.games[id]; }
  node(g, id) { return this.game(g)?.byId.get(id); }
  prog() { const p = this.S.progress; p.ex ||= {}; p.drill ||= {}; p.guess ||= {}; return p; }

  // ---------- menu ----------
  render() {
    if (this.active) return this.renderActive();
    const { S } = this; const esc = this.c.esc; const P = S.P; if (!P) return;
    const pr = this.prog(); const now = Date.now();
    const ex = S.ex;
    const kinds = {};
    for (const e of ex) { const k = kinds[e.kind] ||= { n: 0, ok: 0 }; k.n++; const r = pr.ex[e.g + ':' + e.from]; if (r && r.box > 0) k.ok++; }
    const due = ex.filter(e => { const r = pr.ex[e.g + ':' + e.from]; return !r || r.due <= now; }).length;
    const longGames = P.games.filter(g => bookLine(g.root).length > 12);
    const trees = P.games.filter(g => g.nodes.length > bookLine(g.root).length + 2);
    const drillGames = trees.length ? trees : P.games.filter(g => g.nodes.length > 4);
    const here = l => l.some(g => g === S.g) ? S.g.id : l[0]?.id, sel = (l, g) => g.id === here(l) ? 'selected' : '', side = s => S.orient === s ? 'selected' : '';
    this.pane().innerHTML = `<div class="trainGrid">
      <div class="card"><h3>Exercises from this book</h3>
        <p class="muted small">Positions where the book gives a <b>!</b> or <b>!!</b> move, punishes a <b>?</b> move, or sets an exercise. You must find the book's move; Stockfish checks other good tries.</p>
        ${ex.length ? `<div class="bars">${Object.entries(kinds).map(([k, v]) => `<div class="b"><span>${esc(k)}</span><span class="t"><i style="width:${Math.round(100 * v.ok / v.n)}%"></i></span><span class="small">${v.ok}/${v.n}</span></div>`).join('')}</div>
        <div class="row"><button class="btn primary" id="exStart" type="button">${due ? `Practise ${Math.min(due, 20)} due` : 'Practise again'}</button><span class="muted small">${due} of ${ex.length} due today</span></div>
        <details><summary>All exercises</summary><div class="exList">${ex.map((e, i) => { const r = pr.ex[e.g + ':' + e.from]; const st = !r ? '' : r.box > 0 ? 'ok' : 'no'; const n = this.node(e.g, e.line[0]); return `<button type="button" data-ex="${i}"><span class="dot ${st}"></span><span>${esc(e.kind)} · ${esc(n ? mv(n).replace(/[A-Za-z].*/, '') : '')} ${esc(this.game(e.g).title.slice(0, 60))}</span></button>`; }).join('')}</div></details>` : '<p class="muted">No exercises found yet. They come from moves marked ! or ?, and from exercise chapters with diagrams.</p>'}
      </div>
      <div class="card"><h3>Guess the move</h3>
        <p class="muted small">Play through a game from the book as one side. You score for finding the book's moves, and read the author's notes as you go.</p>
        ${longGames.length ? `<div class="row"><select id="gGame" aria-label="Game">${longGames.map(g => `<option value="${g.id}" ${sel(longGames, g)}>${esc(g.title.slice(0, 80))}${pr.guess[g.id] ? ` (best ${pr.guess[g.id]}%)` : ''}</option>`).join('')}</select>
        <select id="gSide" aria-label="Side"><option value="white" ${side('white')}>as White</option><option value="black" ${side('black')}>as Black</option></select>
        <button class="btn primary" id="gStart" type="button">Start</button><button class="btn" id="gLine" type="button">Choose a side line</button></div>` : '<p class="muted">No full games found in this book.</p>'}
      </div>
      <div class="card"><h3>Drill the lines</h3>
        <p class="muted small">For opening books: the app plays the opponent's book moves, you answer with the book's replies. Lines you miss come back more often.</p>
        ${drillGames.length ? `<div class="row"><select id="dGame" aria-label="Lines">${drillGames.map(g => `<option value="${g.id}" ${sel(drillGames, g)}>${esc(g.title.slice(0, 80))} (${g.nodes.length - 1} moves)</option>`).join('')}</select>
        <select id="dSide" aria-label="Side"><option value="white" ${side('white')}>as White</option><option value="black" ${side('black')}>as Black</option></select>
        <button class="btn primary" id="dStart" type="button">Start</button><button class="btn" id="dLine" type="button">Choose a side line</button></div>
        <label class="check"><input type="checkbox" id="dNotes" ${this.c.ls.get('drillNotes', false) ? 'checked' : ''}> The opponent also plays side lines from the book's comments</label>` : '<p class="muted">No move trees found in this book.</p>'}
      </div>
      <label class="check"><input type="checkbox" id="tAuto" ${this.auto ? 'checked' : ''}> The other side answers by itself</label>
    </div>`;
    const p = this.pane();
    p.querySelector('#tAuto').onchange = e => this.c.ls.set('trainAuto', e.target.checked);
    const choose = (game, start) => { const g = this.game(+game.value); this.lines(g, null, b => { start(); this.follow(b, true); }); };
    p.querySelector('#gLine')?.addEventListener('click', () => choose($('#gGame'), () => this.startGuess(+$('#gGame').value, $('#gSide').value)));
    p.querySelector('#dLine')?.addEventListener('click', () => choose($('#dGame'), () => this.startDrill(+$('#dGame').value, $('#dSide').value)));
    p.querySelector('#dNotes')?.addEventListener('change', e => this.c.ls.set('drillNotes', e.target.checked));
    p.querySelector('#exStart')?.addEventListener('click', () => this.startQueue());
    p.querySelector('.exList')?.addEventListener('click', e => { const b = e.target.closest('[data-ex]'); if (b) { this.queue = [S.ex[+b.dataset.ex]]; this.nextEx(); } });
    p.querySelector('#gStart')?.addEventListener('click', () => this.startGuess(+$('#gGame').value, $('#gSide').value));
    p.querySelector('#dStart')?.addEventListener('click', () => this.startDrill(+$('#dGame').value, $('#dSide').value));
  }

  // While training, one bar under the board has all the buttons; below it there is only text (body.drilling in app.css)
  shell(title, sub) {
    const esc = this.c.esc;
    document.body.classList.add('drilling');
    this.pane().innerHTML = `<div class="tBar"><button class="ghost" id="tBack" type="button" aria-label="Stop training" title="Stop training">✕</button>
        <div class="tHead"><b id="tPrompt">${esc(title)}</b><span id="tScore" class="muted small"></span></div><div id="tBtns"></div></div>
      <div class="muted small" id="tSub">${esc(sub || '')}</div>
      <div class="feedback" id="tFb" aria-live="polite">Make your move on the board.</div>`;
    $('#tBack').onclick = () => this.quit();
  }
  fb(html, cls = '') { const f = $('#tFb'); if (!f) return; f.className = 'feedback ' + cls; f.innerHTML = html; this.pane().scrollTop = 0; }
  btns(list) { const b = $('#tBtns'); if (!b) return; b.innerHTML = ''; for (const [label, fn, primary] of list) { const x = document.createElement('button'); x.type = 'button'; x.className = 'btn' + (primary ? ' primary' : ''); x.textContent = label; x.onclick = fn; b.appendChild(x); } }
  note(n) { const esc = this.c.esc; return [n?.comment, n?.own].map(t => short(t)).filter(Boolean).map(t => `<blockquote>${esc(t)}</blockquote>`).join(''); }
  renderActive() { const a = this.active; if (a.type === 'ex') this.showEx(); else if (a.type === 'guess') this.guessStep(); else this.drillStep(); }

  // ---------- engine judging ----------
  async judge(fenBefore, userSan, bookSan) {
    const eng = this.c.getEngine();
    const after = san => { const c = new Chess(fenBefore); c.move(san); return c.fen(); };
    const mover = fenBefore.split(' ')[1] === 'w' ? 1 : -1;
    const score = async fen => { const r = await eng.analyse(fen, { movetime: 900, multipv: 1 }); const l = r?.lines?.[0]; if (!l) return null; return mover * (l.mate != null ? (l.mate > 0 ? 10000 - l.mate : -10000 - l.mate) : l.cp); };
    const u = await score(after(userSan)); const b = await score(after(bookSan));
    if (u == null || b == null) return null;
    return { u, b, ok: u >= b - 35 || (u > 300 && b > 300 && u >= b - 120) };
  }
  fmt(v) { return Math.abs(v) > 9000 ? 'mate' : (v > 0 ? '+' : '') + (v / 100).toFixed(2); }

  // ---------- exercises ----------
  startQueue() {
    const pr = this.prog(); const now = Date.now();
    const due = this.S.ex.filter(e => { const r = pr.ex[e.g + ':' + e.from]; return r && r.due <= now; }).sort((a, b) => pr.ex[a.g + ':' + a.from].due - pr.ex[b.g + ':' + b.from].due);
    const fresh = this.S.ex.filter(e => !pr.ex[e.g + ':' + e.from]);
    let q = [...due, ...fresh].slice(0, 20);
    if (!q.length) q = [...this.S.ex].sort(() => Math.random() - 0.5).slice(0, 10);
    this.queue = q; this.qTotal = q.length; this.qOk = 0; this.nextEx();
  }
  nextEx() {
    const e = this.queue?.shift();
    if (!e) { this.active = null; this.render(); this.c.toast(this.qTotal ? `Session done: ${this.qOk} of ${this.qTotal} solved` : 'Done'); return; }
    const from = this.node(e.g, e.from); if (!from) return this.nextEx();
    const line = e.line.map(id => this.node(e.g, id)).filter(Boolean).slice(0, 5);
    this.active = { type: 'ex', e, from, line, i: 0, cur: from.fen, fails: 0, missed: false, side: sideOf(from.fen), done: false };
    this.c.setBoard(from.fen, { last: from.parent ? ft(from) : undefined, orient: this.active.side, movable: this.active.side });
    this.showEx();
  }
  showEx() {
    const a = this.active; const esc = this.c.esc;
    const g = this.game(a.e.g);
    this.shell(`${a.side === 'white' ? 'White' : 'Black'} to move`, `${a.e.kind} · ${g.title}${a.from.parent ? ' · after ' + mv(a.from) : ''}`);
    if (a.e.kind === 'Punish the mistake') this.fb(`Your opponent just played <b>${esc(mv(a.from))}${esc(a.from.nags.map(x => NAG_TEXT[x]).join(''))}</b>. How does the book punish it?`);
    else this.fb(a.e.kind === 'Book exercise' ? 'Find the solution.' : 'The book found a strong move here. Find it.');
    const left = this.queue?.length || 0;
    $('#tScore').textContent = left ? `${left} more` : '';
    this.exButtons();
  }
  exButtons() {
    const a = this.active;
    if (a.done) return this.btns([['Next', () => this.nextEx(), true], ['Book', () => this.openInBook(a.e.g, a.line[a.line.length - 1] || a.from)]]);
    this.btns([
      ['Hint', () => { const n = a.line[a.i]; const f = ft(n); if (f) this.S && document.dispatchEvent(new CustomEvent('cb-shapes', { detail: [{ orig: f[0], brush: 'green' }] })); a.fails = Math.max(a.fails, 1); a.missed = true; }],
      ['Show', () => { a.fails = 2; a.missed = true; this.playBook(true); }],
      ['Skip', () => this.nextEx()]
    ]);
  }
  openInBook(g, n) { this.stop(); this.c.goTo(this.game(g), n); }
  record(ok) {
    const a = this.active; const pr = this.prog(); const k = a.e.g + ':' + a.e.from;
    const r = pr.ex[k] || { box: 0, ok: 0, no: 0 };
    if (ok) { r.box = Math.min(5, r.box + 1); r.ok++; } else { r.box = 0; r.no++; }
    r.due = Date.now() + GAPS[r.box] * DAY; r.seen = Date.now(); pr.ex[k] = r;
    this.c.saveProgress().catch(() => { });
    if (ok) this.qOk = (this.qOk || 0) + 1;
  }
  playBook(shown) {
    const a = this.active; const n = a.line[a.i]; if (!n) return;
    const esc = this.c.esc;
    a.i++; a.cur = n.fen;
    this.c.setBoard(n.fen, { last: ft(n), movable: false });
    if (shown) this.fb(`The book's move: <b>${esc(mv(n))}${esc(n.nags.map(x => NAG_TEXT[x]).join(''))}</b>${this.note(n)}`, 'no');
    this.afterBookMove(n);
  }
  afterBookMove(n) {
    const a = this.active; const esc = this.c.esc;
    const reply = a.line[a.i];
    if (!reply || a.i >= a.line.length) return this.finishEx(n);
    this.t = setTimeout(() => {
      if (this.active !== a) return;
      a.i++; a.cur = reply.fen;
      const next = a.line[a.i];
      this.c.setBoard(reply.fen, { last: ft(reply), movable: next ? a.side : false });
      if (!next) return this.finishEx(reply);
      if (a.fails < 2) this.fb(`Correct: <b>${esc(mv(n))}</b>. Your opponent answers <b>${esc(mv(reply))}</b>. Keep going.`, 'ok');
      else { a.fails = 0; this.fb(`Opponent: <b>${esc(mv(reply))}</b>. Your move.`); }
      this.exButtons();
    }, 650);
  }
  finishEx(last) {
    const a = this.active; const esc = this.c.esc;
    a.done = true;
    const ok = !a.missed;
    this.record(ok);
    const n = a.line[0];
    this.fb(`${ok ? '<b>Solved on the first try.</b>' : '<b>Done.</b> You needed help, so it comes back soon.'} The book's line: ${esc(lineText(a.line.slice(0, a.i)))}${this.note(n) || this.note(last)}`, ok ? 'ok' : 'no');
    this.c.setBoard(a.cur, { last: ft(last), movable: false });
    this.exButtons();
  }

  async onMove(orig, dest) {
    const a = this.active; if (!a) return;
    const c = new Chess(a.type === 'ex' ? a.cur : a.node.fen);
    let m; try { m = c.move({ from: orig, to: dest, promotion: 'q' }); } catch { return this.restore(); }
    if (a.type === 'ex') return this.exMove(m);
    if (a.type === 'guess') return this.guessMove(m);
    return this.drillMove(m);
  }
  restore() { const a = this.active; const fen = a.type === 'ex' ? a.cur : a.node.fen; this.c.setBoard(fen, { movable: a.side }); }

  async exMove(m) {
    const a = this.active; const esc = this.c.esc; const exp = a.line[a.i];
    if (!exp || a.done) return;
    if (m.san === exp.san) { this.c.setBoard(exp.fen, { last: [m.from, m.to], movable: false }); this.fb(`<b>${esc(mv(exp))}</b> is the book's move.${this.note(exp)}`, 'ok'); a.i++; a.cur = exp.fen; return this.afterBookMove(exp); }
    const parent = exp.parent; const sib = parent.kids.find(k => k.san === m.san && (!k.user || k.mine));
    const before = a.cur;
    this.c.setBoard(c2fen(before, m), { last: [m.from, m.to], movable: false });
    if (sib) {
      const bad = sib.nags.some(x => x === 2 || x === 4 || x === 6);
      this.fb(`The book looks at <b>${esc(mv(sib))}${esc(sib.nags.map(x => NAG_TEXT[x]).join(''))}</b> too${bad ? ', and does not like it' : ''}.${this.note(sib)}<br>Try again.`, 'no');
    } else this.fb(`<b>${esc(m.san)}</b> is not the book's move. Checking it with Stockfish…`);
    a.fails++; a.missed = true;
    const j = sib && sib.nags.some(x => x === 2 || x === 4) ? null : await this.judge(before, m.san, exp.san).catch(() => null);
    if (this.active !== a) return;
    if (j && j.ok) {
      this.fb(`Stockfish rates <b>${esc(m.san)}</b> about as good as the book's move (${this.fmt(j.u)} against ${this.fmt(j.b)}). Counted as solved. The book played <b>${esc(mv(exp))}</b>.${this.note(exp)}`, 'ok');
      a.fails = 0; a.missed = false; a.i++; a.cur = exp.fen; a.line = a.line.slice(0, a.i);
      return this.finishEx(exp);
    }
    if (j) this.fb(`${sib ? '' : `<b>${esc(m.san)}</b> is not the book's move. `}Stockfish: ${this.fmt(j.u)} after your move, ${this.fmt(j.b)} after the book's. Try again.`, 'no');
    else if (!sib) this.fb(`<b>${esc(m.san)}</b> is not the book's move. Try again.`, 'no');
    this.t = setTimeout(() => { if (this.active === a) this.c.setBoard(before, { movable: a.side }); }, 900);
    this.exButtons();
  }

  // ---------- one line of a game ----------
  // The next move of the line that is followed: the chosen side line, otherwise the book's main moves
  next(n) { return this.active.path?.get(n) || bookNext(n); }
  // All side lines of a game to choose from; first what could have been played instead of the last move
  lines(g, node, choose) {
    const side = sideLines(g), groups = [], moves = [g.root], no = b => moves.push(b) - 1, main = lineText(bookLine(g.root).slice(1, 9));
    if (!side.length) return this.c.toast('This game has no side lines');
    const text = b => lineText(bookLine(b).slice(0, 8)), head = p => { const m = bookNext(p); return m ? `Instead of ${mv(m)}` : `After ${mv(p)}`; };
    const now = node?.parent ? side.filter(b => b.parent === node.parent && b !== node) : [];
    if (now.length) groups.push([`Instead of ${mv(node)}, just played`, now.map(b => [no(b), text(b)])]);
    groups.push(['Main line', [[0, main]]]);
    for (const b of side) { const h = head(b.parent); if (groups.at(-1).at === b.parent) groups.at(-1)[1].push([no(b), text(b)]); else { const x = [h, [[no(b), text(b)]]]; x.at = b.parent; groups.push(x); } }
    this.c.contents('Choose a line', groups, null, i => choose(moves[i]));
  }
  // Goes on with the line that starts with move b. whole: from the start of the game, otherwise from where it branches off
  follow(b, whole = false) {
    const a = this.active; clearTimeout(this.t);
    const path = pathTo(b);
    a.path = b.parent ? new Map(path.slice(1).map(n => [n.parent, n])) : null;
    a.node = whole || !b.parent ? a.g.root : b.parent; a.tries = 0; a.said = '';
    $('#tSub').textContent = `${a.g.title}${b.parent ? ' · ' + lineText([b]) : ''}`;
    this.c.setBoard(a.node.fen, { last: a.node.parent ? ft(a.node) : undefined, movable: false });
    if (a.type === 'guess') this.guessStep(); else this.drillStep();
  }
  linesBtn() { const a = this.active; return sideLines(a.g).length ? [['Lines', () => this.lines(a.g, sideOf(a.node.fen) === a.side ? a.node : null, b => { if (this.active === a) this.follow(b); })]] : []; }
  // What the opponent did, and under it what was said about the reader's move before
  sayTurn(text, n) {
    const a = this.active;
    this.fb(`${text}${n ? this.note(n) : ''}${a.said ? `<div class="before">${a.said}</div>` : ''}`, a.said ? a.how : '');
  }

  // ---------- guess the move ----------
  startGuess(gid, side, path = null) {
    const g = this.game(gid);
    this.active = { type: 'guess', g, side, path, node: g.root, score: 0, max: 0, tries: 0 };
    this.c.setBoard(g.root.fen, { orient: side, movable: false });
    this.shell('Guess the move', g.title);
    this.guessStep();
  }
  guessScore() { const a = this.active; $('#tScore').textContent = a.max ? `${a.score} of ${a.max} (${Math.round(100 * a.score / a.max)}%)` : ''; }
  guessStep() {
    const a = this.active; const esc = this.c.esc;
    if (!$('#tPrompt')) this.shell('Guess the move', a.g.title);
    this.guessScore();
    const n = a.node, next = this.next(n);
    if (!next) {
      const pct = a.max ? Math.round(100 * a.score / a.max) : 0;
      // only a whole game counts for its best score
      if (!a.path) { const pr = this.prog(); pr.guess[a.g.id] = Math.max(pr.guess[a.g.id] || 0, pct); this.c.saveProgress().catch(() => { }); }
      $('#tPrompt').textContent = 'End of the line';
      const mine = n.parent && sideOf(n.parent.fen) === a.side;
      this.sayTurn(`<b>${pct}%.</b> You found ${a.score} of ${a.max} points.${n.parent && !mine ? ` The last move was <b>${esc(mv(n))}</b>.` : ''}`, mine ? null : n);
      this.btns([...this.linesBtn(), ['Again', () => this.startGuess(a.g.id, a.side, a.path), true]]);
      return;
    }
    if (sideOf(n.fen) !== a.side) {
      this.c.setBoard(n.fen, { last: n.parent ? ft(n) : undefined, movable: false });
      this.t = setTimeout(() => { if (this.active !== a) return; a.node = next; this.c.setBoard(next.fen, { last: ft(next), movable: false }); this.guessStep(); }, 600);
      return;
    }
    a.tries = 0;
    $('#tPrompt').textContent = 'Your move';
    this.c.setBoard(n.fen, { last: n.parent ? ft(n) : undefined, movable: a.side });
    const theirs = n.parent && sideOf(n.parent.fen) !== a.side;
    this.sayTurn(theirs ? `Opponent played <b>${esc(mv(n))}</b>.` : 'Make your move on the board.', theirs ? n : null); a.said = '';
    this.guessBtns();
  }
  guessBtns(more = []) { this.btns([...more, ...this.linesBtn(), ['Show', () => this.guessReveal(0)]]); }
  guessReveal(points, msg = '') {
    const a = this.active; const esc = this.c.esc; const exp = this.next(a.node);
    clearTimeout(this.t);
    a.score += points; a.max += 2;
    a.node = exp;
    this.c.setBoard(exp.fen, { last: ft(exp), movable: false });
    const said = `${msg}${points === 2 ? '' : ` The book's move: <b>${esc(mv(exp))}</b>.`}${this.note(exp)}`, how = points ? 'ok' : 'no';
    this.fb(said, how); this.guessScore();
    if (!this.auto) return this.btns([...this.linesBtn(), ['Continue', () => this.guessStep(), true]]);
    a.said = said; a.how = how; this.btns([]);       // stays readable under the opponent's answer
    this.t = setTimeout(() => { if (this.active === a) this.guessStep(); }, points ? 300 : 1300);
  }
  async guessMove(m) {
    const a = this.active; const esc = this.c.esc; const exp = this.next(a.node), node = a.node;
    if (m.san === exp.san) return this.guessReveal(a.tries ? 1 : 2, `<b>${esc(mv(exp))}</b> ✓ +${a.tries ? 1 : 2}`);
    a.tries++;
    const sib = node.kids.find(k => k.san === m.san && (!k.user || k.mine));
    const before = node.fen;
    this.c.setBoard(c2fen(before, m), { last: [m.from, m.to], movable: false });
    const again = () => { this.t = setTimeout(() => { if (this.active === a && a.node === node) this.c.setBoard(before, { movable: a.side }); }, 900); };
    if (sib) {
      this.fb(`${sib.user ? 'You kept' : 'The book looks at'} <b>${esc(mv(sib))}${esc(sib.nags.map(x => NAG_TEXT[x] || '').join(''))}</b> too, but it is not the move of this line. Follow it, or try again.${this.note(sib)}`, 'no');
      this.guessBtns([[`Follow ${sib.san}`, () => this.follow(sib)]]);
      return again();
    }
    this.fb(`<b>${esc(m.san)}</b> is not the book's move. Checking it with Stockfish…`);
    const j = await this.judge(before, m.san, exp.san).catch(() => null);
    if (this.active !== a || a.node !== node) return;
    if (j && j.ok) return this.guessReveal(1, `Stockfish rates <b>${esc(m.san)}</b> as good as the book's move (${this.fmt(j.u)} against ${this.fmt(j.b)}). +1.`);
    if (a.tries >= 2) return this.guessReveal(0, j ? `Stockfish: ${this.fmt(j.u)} after your move, ${this.fmt(j.b)} after the book's.` : '');
    this.fb(`<b>${esc(m.san)}</b> is not the book's move. ${j ? `Stockfish: ${this.fmt(j.u)} against ${this.fmt(j.b)} for the book's move. ` : ''}One more try.`, 'no');
    again();
  }

  // ---------- drills ----------
  startDrill(gid, side) {
    const g = this.game(gid);
    this.active = { type: 'drill', g, side, node: g.root, lines: 0, misses: 0, good: 0, missedHere: false };
    this.c.setBoard(g.root.fen, { orient: side, movable: false });
    this.shell('Drill the lines', g.title);
    this.drillStep();
  }
  // The moves that go on from here: only the next one if a line was chosen
  drillKids(n) {
    const p = this.active.path?.get(n); if (p) return [p];
    const kids = bookKids(n);
    return sideOf(n.fen) !== this.active.side && !this.active.path && this.c.ls.get('drillNotes', false) ? [...kids, ...n.kids.filter(k => (!k.user || k.mine) && !kids.includes(k))] : kids;
  }
  // How well a move is known. The reader's own lines have no lasting number, so they are not counted
  drillRec(k) { const r = { box: 0, seen: 0 }; return k.user ? r : this.prog().drill[this.active.g.id + ':' + k.id] ||= r; }
  drillStep() {
    const a = this.active; const esc = this.c.esc;
    if (!$('#tPrompt')) this.shell('Drill the lines', a.g.title);
    $('#tScore').textContent = `${a.good} right · ${a.misses} missed`;
    const n = a.node; const kids = this.drillKids(n);
    if (!kids.length) {
      a.lines++; $('#tPrompt').textContent = 'End of the line';
      this.sayTurn(`${a.lines} ${a.lines === 1 ? 'line' : 'lines'} done.`, n.parent && sideOf(n.parent.fen) !== a.side ? n : null); a.said = '';
      this.btns([...this.linesBtn(), ...(a.path ? [['All lines', () => this.follow(a.g.root)]] : []), [a.path ? 'Again' : 'Next line', () => this.drillRestart(), true]]);
      return;
    }
    if (sideOf(n.fen) !== a.side) {
      const pr = this.prog();
      // prefer replies leading to less practised lines
      const w = kids.map((k, i) => { const r = pr.drill[a.g.id + ':' + k.id]; return (i === 0 ? 2 : 1) / (1 + (r?.seen || 0)) * (r && r.box === 0 ? 3 : 1); });
      let x = Math.random() * w.reduce((s, v) => s + v, 0), pick = kids[0];
      for (let i = 0; i < kids.length; i++) { x -= w[i]; if (x <= 0) { pick = kids[i]; break; } }
      const r = this.drillRec(pick); r.seen++;
      const play = () => { if (this.active !== a) return; a.node = pick; this.c.setBoard(pick.fen, { last: ft(pick), movable: false }); this.drillStep(); };
      if (this.auto || !a.said) this.t = setTimeout(play, 500);
      else this.btns([...this.linesBtn(), ['Continue', () => { a.said = ''; play(); }, true]]);
      return;
    }
    a.missedHere = false;
    $('#tPrompt').textContent = 'Your move';
    this.sayTurn(n.parent ? `Opponent played <b>${esc(mv(n))}</b>.` : 'Start the line.', n.parent ? n : null); a.said = '';
    this.c.setBoard(n.fen, { last: n.parent ? ft(n) : undefined, movable: a.side });
    this.btns([...this.linesBtn(), ['Show', () => { a.missedHere = true; const f = ft(this.drillKids(a.node)[0]); if (f) document.dispatchEvent(new CustomEvent('cb-shapes', { detail: [{ orig: f[0], dest: f[1], brush: 'green' }] })); }]]);
  }
  drillRestart() { const a = this.active; clearTimeout(this.t); a.node = a.g.root; a.said = ''; this.c.setBoard(a.g.root.fen, { movable: false }); this.drillStep(); }
  drillMove(m) {
    const a = this.active; const esc = this.c.esc;
    const kids = this.drillKids(a.node);
    const good = kids.filter(k => !k.nags.some(x => x === 2 || x === 4 || x === 6)), ok = good.length || !a.path ? good : kids;
    const hit = ok.find(k => k.san === m.san);
    if (hit) {
      const r = this.drillRec(hit); r.seen++;
      if (!a.missedHere) { r.box = Math.min(5, r.box + 1); a.good++; } else r.box = 0;
      this.c.saveProgress().catch(() => { });
      a.node = hit;
      this.c.setBoard(hit.fen, { last: [m.from, m.to], movable: false });
      a.said = `<b>${esc(mv(hit))}</b> ✓${this.note(hit)}`; a.how = 'ok';
      this.fb(a.said, 'ok');
      this.t = setTimeout(() => { if (this.active === a) this.drillStep(); }, 300);
      return;
    }
    a.misses++; a.missedHere = true;
    const want = ok[0] || kids[0];
    this.drillRec(want).box = 0; this.c.saveProgress().catch(() => { });
    const other = a.node.kids.find(k => k.san === m.san && (!k.user || k.mine)), bad = other && kids.includes(other);
    this.fb(bad ? `The book marks <b>${esc(mv(other))}${esc(other.nags.map(x => NAG_TEXT[x]).join(''))}</b> as dubious.${this.note(other)} Try again.` : `${other ? `<b>${esc(m.san)}</b> is a side line${other.user ? ' of yours' : ' in the book'}.` : 'Not in the book.'} The book plays <b>${esc(mv(want))}</b>${ok.length > 1 ? ` (or ${ok.slice(1).map(k => esc(k.san)).join(', ')})` : ''}. Play it on the board.`, 'no');
    if (other && !bad) this.btns([[`Follow ${other.san}`, () => this.follow(other)], ...this.linesBtn()]);
    const f = ft(want);
    this.c.setBoard(a.node.fen, { last: a.node.parent ? ft(a.node) : undefined, movable: a.side, shapes: f ? [{ orig: f[0], dest: f[1], brush: 'green' }] : [] });
  }
}
function c2fen(fen, m) { const c = new Chess(fen); c.move({ from: m.from, to: m.to, promotion: m.promotion }); return c.fen(); }
