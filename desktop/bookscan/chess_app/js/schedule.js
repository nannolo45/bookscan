// What to train of a repertoire, and when. Each of the reader's own moves is a card; FSRS decides when it comes back.
//
// Training record, one per repertoire:
//   { id, updated, cards: { [posKey + ' ' + san]: { due, s, d, reps, lapses, state, last, log: [[time, 1 | 3]] } }, days: { [day]: { fresh, right, wrong } } }
// log keeps every answer (1 wrong, 3 right), so another method could start from the same history.
import { fsrs, createEmptyCard } from '../lib/ts-fsrs.js';
import { posKey } from './parser.js';
import { isMine, linesOf } from './repertoire.js';

const F = fsrs({ request_retention: .9, maximum_interval: 365, enable_fuzz: true, enable_short_term: false });
const HOUR = 3600000;
export const LIMITS = { fresh: 10, most: 60 };      // new moves a day, moves in one session

const FIRST = 'First moves', OTHER = 'Other lines';

export const newRecord = id => ({ id, updated: 0, cards: {}, days: {} });
// A day of training ends at four in the morning, not at midnight
export function dayOf(now = Date.now()) { const d = new Date(now - 4 * HOUR); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function dayEnd(now) { const d = new Date(now - 4 * HOUR); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 4).getTime(); }
export const cardId = (key, san) => key + ' ' + san;

// Every move of the reader's that can come up, in the order of the lines, with the chapter (opening) it belongs to.
// names: Map of the first two FEN fields -> opening name
export function movesOf(rep, names = new Map()) {
  const out = [], done = new Set(), leadsOn = new Set(), size = {};
  const go = (fen, chapter, before) => {
    const key = posKey(fen), p = rep.pos[key]; if (done.has(key)) return;
    done.add(key);
    chapter = names.get(fen.split(' ', 2).join(' '))?.split(',')[0] || chapter;
    if (!p) return;
    const mine = isMine(rep, p.fen), next = mine ? (p.play ? [p.play] : []) : Object.keys(p.moves);
    if (mine && p.play) {
      // the move itself can be what gives the opening its name
      const after = p.moves[p.play].fen;
      const at = names.get(after.split(' ', 2).join(' '))?.split(',')[0] || chapter || OTHER;
      out.push({ id: cardId(key, p.play), key, san: p.play, chapter: at }); size[at] = (size[at] || 0) + 1;
      if (before && before !== at) leadsOn.add(before);
      before = at;
    }
    for (const san of next) go(p.moves[san].fen, chapter, before);
  };
  for (const r of rep.roots) go(r, '');
  // a move or two on the way to other openings are no chapter of their own
  for (const m of out) if (size[m.chapter] < 3 && leadsOn.has(m.chapter)) m.chapter = FIRST;
  return out;
}
const learnt = c => !!c && c.log.at(-1)?.[1] === 3;
export function chaptersOf(rep, moves, rec) {
  const by = new Map();
  for (const m of moves) {
    const c = by.get(m.chapter) || by.set(m.chapter, { name: m.chapter, label: rep.chapters?.[m.chapter]?.label || m.chapter, off: !!rep.chapters?.[m.chapter]?.off, total: 0, learnt: 0 }).get(m.chapter);
    c.total++; if (learnt(rec.cards[m.id])) c.learnt++;
  }
  return [...by.values()];
}
export function setChapter(rep, name, change) {
  const c = { ...rep.chapters?.[name], ...change };
  if (!c.off) delete c.off; if (!c.label || c.label === name) delete c.label;
  rep.chapters = { ...rep.chapters, [name]: c }; if (!Object.keys(c).length) delete rep.chapters[name];
  rep.updated = Date.now();
}
// -> { due, fresh: the moves for today, later: when the next one comes back }. freshLeft: how many new ones today still takes
export function todayOf(rep, moves, rec, { now = Date.now(), freshLeft = LIMITS.fresh, most = LIMITS.most } = {}) {
  const end = dayEnd(now), on = moves.filter(m => !rep.chapters?.[m.chapter]?.off), due = [], fresh = [];
  let later = Infinity, unseen = 0;
  for (const m of on) {
    const c = rec.cards[m.id];
    if (!c) { unseen++; if (fresh.length < freshLeft) fresh.push(m); } else if (c.due < end) due.push(m); else later = Math.min(later, c.due);
  }
  // the most overdue first, if there are more than one session takes
  if (due.length > most) { due.sort((a, b) => rec.cards[a.id].due - rec.cards[b.id].due); }
  const some = due.slice(0, most);
  return { due: some, waiting: due.length - some.length, fresh: fresh.slice(0, Math.max(0, most - some.length)), unseen, later: later === Infinity ? null : later };
}
export const freshToday = (recs, now = Date.now()) => recs.reduce((n, r) => n + (r.days[dayOf(now)]?.fresh || 0), 0);

export function answer(rec, id, right, now = Date.now()) {
  const old = rec.cards[id], day = rec.days[dayOf(now)] ||= { fresh: 0, right: 0, wrong: 0 };
  const card = old ? { ...createEmptyCard(new Date(old.last)), due: new Date(old.due), stability: old.s, difficulty: old.d, reps: old.reps, lapses: old.lapses, state: old.state, last_review: new Date(old.last) } : createEmptyCard(new Date(now));
  const c = F.next(card, new Date(now), right ? 3 : 1).card;
  rec.cards[id] = { due: +c.due, s: +c.stability.toFixed(4), d: +c.difficulty.toFixed(4), reps: c.reps, lapses: c.lapses, state: c.state, last: now, log: [...(old?.log || []), [now, right ? 3 : 1]] };
  if (!old) day.fresh++;
  day[right ? 'right' : 'wrong']++;
  rec.updated = now;
  return rec.cards[id];
}

// A move forgotten in a real game: asked for again today. False if it was never trained
export function bringBack(rec, id, now = Date.now()) {
  const c = rec.cards[id]; if (!c) return false;
  c.due = Math.min(c.due, now); rec.updated = now; return true;
}

// ---------- which line to play next ----------
// Every line as the moves on it: [{ root, steps: [{ key, fen, san, mine, id }] }]
export function trainingLines(rep) {
  return linesOf(rep).map(l => {
    let fen = l.root;
    return { root: l.root, steps: l.sans.map(san => { const key = posKey(fen), p = rep.pos[key], s = { key, fen, san, mine: isMine(rep, fen), id: cardId(key, san) }; fen = p.moves[san].fen; s.after = fen; return s; }) };
  });
}
// The line through the first of the wanted moves that has the most of them on it, up to the last one
export function pickLine(lines, wanted) {
  const first = wanted.keys().next().value; if (first === undefined) return null;
  let best = null, most = 0;
  for (const l of lines) {
    let n = 0, has = false, last = 0;
    l.steps.forEach((s, i) => { if (s.mine && wanted.has(s.id)) { n++; last = i; if (s.id === first) has = true; } });
    if (has && n > most) { most = n; best = { root: l.root, steps: l.steps.slice(0, last + 1) }; }
  }
  return best;
}

// The same repertoire trained on two devices: for each move, the record with the last answer counts
export function mergeRecord(here, other) {
  if (!here) return other;
  const out = structuredClone(here);
  for (const [id, c] of Object.entries(other.cards)) {
    const h = out.cards[id]; if (!h) { out.cards[id] = structuredClone(c); continue; }
    const log = [...h.log, ...c.log.filter(x => !h.log.some(y => y[0] === x[0]))].sort((a, b) => a[0] - b[0]);
    out.cards[id] = { ...(c.last > h.last ? c : h), log };
  }
  for (const [d, x] of Object.entries(other.days)) {
    const h = out.days[d]; out.days[d] = h ? { fresh: Math.max(h.fresh, x.fresh), right: Math.max(h.right, x.right), wrong: Math.max(h.wrong, x.wrong) } : { ...x };
  }
  out.updated = Math.max(here.updated, other.updated);
  return out;
}
export const checkRecord = r => !!r && typeof r.id === 'string' && !!r.cards && !!r.days
  && Object.values(r.cards).every(c => Number.isFinite(c?.due) && Number.isFinite(c.s) && Number.isFinite(c.d) && Number.isFinite(c.last) && Array.isArray(c.log));
