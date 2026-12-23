// Stockfish. In the phone apps it is a program of its own that uses several cores (platform.engine);
// anywhere else, or if that one won't start, it runs in the page: Stockfish 18 lite, one core, in a Web Worker.
import { Chess } from '../lib/chess.js';

const EVERY = 200;      // ms between two reports: a fast engine says far more than anyone can read

export class Engine {
  // native: { start(onLine, onExit) -> Promise, send(line) }, or null
  constructor(native = null) {
    this.listeners = new Set();
    this.native = native; this.options = {}; this.told = {};
    this.ready = this._boot();
  }
  async _boot() {
    if (this.native) {
      try { await this._hello(this._startNative()); return this; }
      catch (e) { console.warn('the fast engine did not start', e); this.native = null; }
    }
    await this._hello(this._startWorker());
    return this;
  }
  async _startNative() {
    const n = this.native;
    await n.start(l => this._line(l), () => this._gone(n));
    this.send = l => n.send(l);
  }
  async _startWorker() {
    const w = new Worker('engine/stockfish-18-lite-single.js');
    w.onmessage = e => this._line(String(e.data));
    w.onerror = () => this._failed?.(new Error('engine error'));
    this.send = l => w.postMessage(l);
  }
  // Asks for its name, and waits until it answers
  async _hello(started) {
    let off, timer;
    try {
      await new Promise((res, rej) => {
        this._failed = rej; timer = setTimeout(() => rej(new Error('engine timeout')), 20000);
        off = this.on(l => {
          const name = /^id name (Stockfish [\d.]+)/.exec(l); if (name) this.flavor = name[1];
          if (l.startsWith('uciok')) res();
        });
        started.then(() => this.send('uci')).catch(rej);
      });
    } finally { clearTimeout(timer); off?.(); this._failed = null; }
    this.told = {};
  }
  // The program ended by itself. Go on with the one in the page.
  _gone(n) {
    if (this._failed) return this._failed(new Error('engine ended'));
    if (this.native !== n) return;
    this.native = null;
    const job = this.cur; this.cur = null; job?.off();
    if (job && !this.next) this.next = job;       // asked again, unless something newer waits
    else job?.resolve(null);
    this.ready = this._boot(); this.ready.then(() => { if (!this.cur) this._start(); }, () => { this.next?.reject(new Error('no engine')); this.next = null; });
  }
  // a copy: the last line of one analysis starts the next one, which must not hear it
  _line(l) { for (const f of [...this.listeners]) f(l); }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  _option(name, value) { if (value && this.told[name] !== value) { this.told[name] = value; this.send(`setoption name ${name} value ${value}`); } }

  // Analyse a position; calls onInfo({depth, nps, lines:[{cp,mate,pv:[san]}]}) as it deepens.
  // A new request replaces the running one (it is stopped first).
  analyse(fen, opts = {}) {
    return new Promise(async (resolve, reject) => {
      try { await this.ready; } catch (e) { reject(e); return; }
      if (this.next) this.next.resolve(null);
      this.next = { fen, opts, resolve, reject };
      if (this.cur) this.send('stop'); else this._start();
    });
  }
  _start() {
    const job = this.next; this.next = null;
    if (!job) { this.cur = null; return; }
    this.cur = job;
    const { fen, opts: { depth = 22, multipv = 3, movetime = 0, onInfo = () => {} } } = job;
    const raw = [], sign = fen.split(' ')[1] === 'w' ? 1 : -1;      // scores from White's point of view
    const lines = () => raw.filter(Boolean).map(r => r.done ||= { depth: r.depth, cp: r.cp == null ? null : sign * r.cp, mate: r.mate == null ? null : sign * r.mate, uci: r.uci, pv: uciToSan(fen, r.uci) });
    let at = 0, nps = 0, timer = null;
    const report = () => { timer = null; at = performance.now(); if (this.cur === job && !this.next) onInfo({ depth: raw[0].depth, nps, lines: lines() }); };
    const off = this.on(l => {
      if (l.startsWith('info') && l.includes(' pv ')) {
        if (this.next || / (upper|lower)bound /.test(l)) return;    // being replaced, or not a real score yet
        const num = re => { const m = re.exec(l); return m ? +m[1] : null; };
        raw[(num(/ multipv (\d+)/) || 1) - 1] = { depth: num(/ depth (\d+)/), cp: num(/score cp (-?\d+)/), mate: num(/score mate (-?\d+)/), uci: l.split(' pv ')[1].trim().split(/\s+/) };
        nps = num(/ nps (\d+)/) || nps;
        if (raw[0] && !timer) timer = setTimeout(report, Math.max(0, at + EVERY - performance.now()));
      } else if (l.startsWith('bestmove')) {
        job.off(); if (raw[0]) report();
        job.resolve({ best: l.split(' ')[1], lines: lines() });
        this.cur = null;
        this._start();
      }
    });
    job.off = () => { clearTimeout(timer); off(); };
    if (this.native) { this._option('Threads', this.options.threads); this._option('Hash', this.options.hash); }
    this._option('MultiPV', multipv);
    this.send(`position fen ${fen}`);
    this.send(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
  }
  stop() { if (this.next) { this.next.resolve(null); this.next = null; } if (this.cur) this.send('stop'); }
}

export function uciToSan(fen, uci) {
  const c = new Chess(fen); const out = [];
  for (const u of uci.slice(0, 14)) {
    try { const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); out.push(m.san); } catch { break; }
  }
  return out;
}

export function fmtEval(line) {
  if (!line) return '';
  if (line.mate != null) return (line.mate > 0 ? '#' : '#-') + Math.abs(line.mate);
  const v = line.cp / 100; return (v > 0 ? '+' : '') + v.toFixed(2);
}
