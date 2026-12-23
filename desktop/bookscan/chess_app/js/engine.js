// Stockfish 18 (lite, single thread) in a Web Worker, (WebAssembly).
import { Chess } from '../lib/chess.js';

export class Engine {
  constructor() {
    this.listeners = new Set();
    this.ready = this._boot();
    this.busy = false;
    this.queue = null;
  }
  async _boot() {
    const tryStart = (url) => new Promise((res, rej) => {
      let w;
      try { w = new Worker(url); } catch (e) { rej(e); return; }
      const t = setTimeout(() => { w.terminate(); rej(new Error('engine timeout')); }, 20000);
      w.onmessage = (e) => { if (String(e.data).startsWith('uciok')) { clearTimeout(t); res(w); } };
      w.onerror = (e) => { clearTimeout(t); w.terminate(); rej(e); };
      w.postMessage('uci');
    });
    this.w = await tryStart('engine/stockfish-18-lite-single.js'); this.flavor = 'Stockfish 18';
    this.w.onmessage = (e) => this._line(String(e.data));
    this.w.postMessage('setoption name MultiPV value 3');
    this.w.postMessage('isready');
    return this;
  }
  _line(l) { for (const f of this.listeners) f(l); }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }

  // Analyse a position; calls onInfo({depth, lines:[{cp,mate,pv:[san]}]}) as it deepens.
  // A new request replaces the running one (it is stopped first).
  analyse(fen, opts = {}) {
    return new Promise(async (resolve, reject) => {
      try { await this.ready; } catch (e) { reject(e); return; }
      if (this.next) this.next.resolve(null);
      this.next = { fen, opts, resolve };
      if (this.cur) this.w.postMessage('stop'); else this._start();
    });
  }
  _start() {
    const job = this.next; this.next = null;
    if (!job) { this.cur = null; return; }
    this.cur = job;
    const { fen, opts: { depth = 22, multipv = 3, movetime = 0, onInfo = () => {} } } = job;
    const lines = [];
    const turn = fen.split(' ')[1];
    const off = this.on((l) => {
      if (l.startsWith('info') && l.includes(' pv ')) {
        if (this.next) return; // being replaced
        const d = +(/ depth (\d+)/.exec(l) || [])[1];
        const k = +(/ multipv (\d+)/.exec(l) || [0, 1])[1];
        const cp = /score cp (-?\d+)/.exec(l), mt = /score mate (-?\d+)/.exec(l);
        const pv = l.split(' pv ')[1].trim().split(/\s+/);
        const sign = turn === 'w' ? 1 : -1; // report from White's point of view
        lines[k - 1] = { depth: d, cp: cp ? sign * +cp[1] : null, mate: mt ? sign * +mt[1] : null, uci: pv, pv: uciToSan(fen, pv) };
        if (k === 1 || k === multipv) onInfo({ depth: d, lines: lines.filter(Boolean) });
      } else if (l.startsWith('bestmove')) {
        off();
        job.resolve({ best: l.split(' ')[1], lines: lines.filter(Boolean) });
        this.cur = null;
        this._start();
      }
    });
    this.w.postMessage(`setoption name MultiPV value ${multipv}`);
    this.w.postMessage(`position fen ${fen}`);
    this.w.postMessage(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
  }
  stop() { if (this.next) { this.next.resolve(null); this.next = null; } if (this.cur) this.w.postMessage('stop'); }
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
