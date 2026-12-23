// Lichess: the analysis it has stored for common positions, and its analysis board.
import { uciToSan } from './engine.js';

const seen = new Map();
let quietUntil = 0;

export const boardUrl = (fen, side = 'white') => `https://lichess.org/analysis/standard/${fen.replace(/ /g, '_')}?color=${side}`;

// Lichess can write castling as the king taking its own rook
const CASTLE = { e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };
export function readCloud(fen, a) {
  const kings = new Set(fen.split(' ')[0].split('/').flatMap((row, i) => { let x = 0; const out = []; for (const c of row) { if (/\d/.test(c)) x += +c; else { if (/k/i.test(c)) out.push('abcdefgh'[x] + (8 - i)); x++; } } return out; }));
  const lines = (a.pvs || []).map(p => {
    const at = new Set(kings), uci = p.moves.split(' ').map(u => {
      const from = u.slice(0, 2); if (!at.has(from)) return u;
      const to = CASTLE[u] || u; at.delete(from); at.add(to.slice(2, 4)); return to;
    });
    return { depth: a.depth, cp: p.cp ?? null, mate: p.mate ?? null, uci, pv: uciToSan(fen, uci) };
  }).filter(l => l.pv.length && (l.cp != null || l.mate != null));
  return lines.length ? { depth: a.depth, lines } : null;
}

// -> { depth, lines } like the engine's, scores from White's side; null if Lichess has nothing on this position.
// Throws if it can't be reached.
export async function cloudEval(fen, count, get = fetch) {
  const key = `${count} ${fen.split(' ').slice(0, 4).join(' ')}`;
  if (seen.has(key)) return seen.get(key);
  if (Date.now() < quietUntil) throw new Error('Lichess asks for a short break');
  const ask = async n => {
    const r = await get(`https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=${n}`, { signal: AbortSignal.timeout(5000) });
    if (r.status === 429) { quietUntil = Date.now() + 60000; throw new Error('Lichess asks for a short break'); }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Lichess gave no answer');
    return readCloud(fen, await r.json());
  };
  // a position can be stored with fewer lines than asked for
  const got = await ask(count) || (count > 1 ? await ask(1) : null);
  if (seen.size > 500) seen.clear();
  seen.set(key, got);
  return got;
}
