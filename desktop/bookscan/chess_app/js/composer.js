// Where a note is written: under the board, in place of the book. Words are typed, and a move played on the board goes
// into the note, so the reader can go back and forth between the two.
import { COLORS, isLine, whole, playInto, splitLine, depths, tidyParts, isEmpty } from './notes.js';

export class Composer {
  // c: { box, esc, title(note), text(line) -> [{ label, san }], goPath(sans), here() -> the moves to the position on the board, changed(note), done(note or null: thrown away) }
  constructor(c) {
    this.c = c; this.note = null;
    const { box } = c;
    box.addEventListener('input', e => { const i = e.target.dataset.i; if (i !== undefined) { this.note.parts[+i] = e.target.value; this.grow(e.target); this.touch(); } });
    box.addEventListener('focusin', e => { if (e.target.dataset.i !== undefined) this.at = +e.target.dataset.i; });
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-c]'); if (!b) return;
      const i = +b.dataset.p, p = this.note.parts[i];
      switch (b.dataset.c) {
        case 'color': this.note.color = b.dataset.v; this.touch(); return this.draw();
        case 'move': this.at = i; this.c.goPath([...p.from, ...p.sans.slice(0, +b.dataset.j + 1)]); return;
        case 'split': return this.split();
        case 'back': p.sans.pop(); if (!p.sans.length) this.cut(i); this.at = Math.min(i, this.note.parts.length - 1); this.c.goPath([...p.from, ...p.sans]); this.touch(); return this.draw();
        case 'done': return this.close();
        case 'undo': return this.close(false);
      }
    });
  }
  get open() { return !!this.note; }
  start(note, focus) {
    this.first = JSON.stringify(note); this.note = structuredClone(note); this.at = this.note.parts.length - 1;
    document.body.classList.add('composing'); this.c.box.hidden = false; this.draw();
    if (focus) this.c.box.querySelector(`[data-i="${this.at}"]`)?.focus();
  }
  // keep: false throws away what was changed
  close(keep = true) {
    if (!this.note) return;
    const note = { ...this.note, parts: tidyParts(this.note.parts) }, same = JSON.stringify(this.note) === this.first;
    this.note = null; document.body.classList.remove('composing'); this.c.box.hidden = true; this.c.box.innerHTML = '';
    this.c.done(!keep || same && isEmpty(note) ? null : note, same);
  }
  touch() { this.note.at = Date.now(); this.c.changed(this.note); }
  // before: the moves to the position it was played in
  played(before, san) { const r = playInto(this.note.parts, this.at, before, san); this.note.parts = r.parts; this.at = r.at; this.touch(); }
  // The board went to another position
  moved() { if (!this.note) return; this.draw(); this.c.box.querySelector('.cLine.on')?.scrollIntoView({ block: 'nearest' }); }
  // Words after the move on the board, in the middle of a line
  split() {
    const s = this.inLine(); if (!s) return;
    if (s.count < this.note.parts[s.i].sans.length) { this.note.parts = splitLine(this.note.parts, s.i, s.count); this.touch(); }
    this.at = s.i + 1; this.draw(); this.c.box.querySelector(`[data-i="${s.i + 1}"]`)?.focus();
  }
  // Where the position on the board is in the note: after the first `count` moves of line i
  inLine() {
    const here = this.c.here(), key = here.join(' ');
    for (const i of [this.at, ...this.note.parts.keys()]) { const p = this.note.parts[i]; if (p && isLine(p) && here.length > p.from.length && whole(p).slice(0, here.length).join(' ') === key) return { i, count: here.length - p.from.length }; }
    return null;
  }
  cut(i) { const p = this.note.parts, words = [p[i - 1], p[i + 1]].filter(t => t?.trim()).join('\n'); p.splice(i - 1, 3, words); }
  grow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }
  draw() {
    const { box, esc } = this.c, { note } = this, top = box.scrollTop, only = note.parts.length === 1, deep = depths(note.parts), on = this.inLine();
    const lines = note.parts.filter(isLine).map(p => p.from.join(' '));
    box.innerHTML = `<div class="cHead"><button type="button" class="ghost" data-c="undo" aria-label="Close without saving" title="Close without saving">✕</button><b>${esc(this.c.title(note))}</b><button type="button" class="btn primary" data-c="done">Done</button></div>
      <div class="cColors" role="radiogroup" aria-label="Colour">${Object.entries(COLORS).map(([k, name]) => `<button type="button" class="cDot c-${k}" role="radio" aria-checked="${k === note.color}" aria-label="${name}" title="${name}" data-c="color" data-v="${k}"></button>`).join('')}</div>
      <div class="cParts c-${note.color}">${note.parts.map((p, i) => {
        const style = `style="margin-left:${Math.min(deep[i], 4) * 14}px"`;
        if (!isLine(p)) return `<textarea data-i="${i}" rows="1" ${style} aria-label="Words" placeholder="${only ? 'Play moves on the board, they are written down here. Or type.' : '✎ Write…'}">${esc(p)}</textarea>`;
        // the last move can go only if nothing hangs on it
        const loose = !lines.some(f => (f + ' ').startsWith(whole(p).join(' ') + ' '));
        return `<div class="cLine${on?.i === i ? ' on' : ''}" ${style}><span>${this.c.text(p).map((m, j) => `${m.label ? `<span class="muted">${esc(m.label)}</span>` : ''}<button type="button" class="mv${on?.i === i && on.count === j + 1 ? ' on' : ''}" data-c="move" data-p="${i}" data-j="${j}">${esc(m.san)}</button>`).join(' ')}</span>${on?.i === i && on.count < p.sans.length ? '<button type="button" class="ghost" data-c="split" aria-label="Write after this move" title="Write after this move">✎</button>' : ''}${loose ? `<button type="button" class="ghost" data-c="back" data-p="${i}" aria-label="Take back the last move" title="Take back the last move">⌫</button>` : ''}</div>`;
      }).join('')}</div>
      <p class="muted small">Tap a move to go there. Then play another one for a variation, or tap ✎ to write after it.</p>`;
    for (const t of box.querySelectorAll('textarea')) this.grow(t);
    box.scrollTop = top;
  }
}
