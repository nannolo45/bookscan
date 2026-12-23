import test from 'node:test';
import assert from 'node:assert/strict';
import { START, posKey } from '../../bookscan/chess_app/js/parser.js';
import * as R from '../../bookscan/chess_app/js/repertoire.js';
import * as T from '../../bookscan/chess_app/js/schedule.js';
import { syncAll } from '../../bookscan/chess_app/js/sync.js';

const copy = x => x && JSON.parse(JSON.stringify(x));
let clock = 1000; const tick = () => ++clock;
function server() {
  const s = { uid: 'u', items: {}, data: {}, before: null };
  return { s,
    list: async () => copy({ server: true, uid: s.uid, items: s.items }),
    get: async id => copy({ ...s.data[id], rev: s.items[id].rev }),
    put: async (id, d) => {
      const f = s.before; s.before = null; if (f) await f();
      if ((s.items[id]?.rev || 0) !== d.base) return { conflict: true };
      s.items[id] = { rev: d.base + 1, ...(d.deleted && { deleted: true }) }; if (!d.deleted) s.data[id] = copy({ rep: d.rep, training: d.training }); return { rev: d.base + 1 };
    } };
}
function device(remote) {
  const d = { reps: {}, recs: {}, state: null, busy: false,
    sync: async () => {
      const r = await syncAll({ remote, state: copy(d.state), local: { ids: () => Object.keys(d.reps), get: id => d.reps[id] ? { rep: d.reps[id], rec: d.recs[id] } : null,
        set: (rep, rec) => { d.reps[rep.id] = rep; if (rec) d.recs[rep.id] = rec; }, drop: id => { delete d.reps[id]; delete d.recs[id]; }, busy: () => d.busy } });
      d.state = r.state; return r;
    },
    make: () => { const r = R.newRep('A', 'white', 'a'); r.updated = tick(); d.reps.a = r; return r; },
    add: (san, fen = START) => { R.addMove(d.reps.a, fen, san); d.reps.a.updated = tick(); },
    moves: () => Object.keys(d.reps.a.pos[posKey(START)]?.moves || {}).sort().join() };
  return d;
}
test('a repertoire and its training reach the other device, and nothing is sent twice', async () => {
  const s = server(), a = device(s), b = device(s);
  a.make(); a.add('e4'); a.recs.a = T.newRecord('a'); T.answer(a.recs.a, 'k', true, tick());
  assert.equal((await a.sync()).sent, 1); assert.equal((await b.sync()).got, 1);
  assert.equal(b.moves(), 'e4'); assert.ok(b.recs.a.cards.k);
  for (const d of [a, b, a]) { const r = await d.sync(); assert.equal(r.sent + r.got, 0); }
});
test('a move taken out stays out on the other device', async () => {
  const s = server(), a = device(s), b = device(s); a.make(); a.add('e4'); a.add('d4'); await a.sync(); await b.sync();
  R.removeMove(b.reps.a, posKey(START), 'd4'); b.reps.a.updated = tick(); await b.sync(); await a.sync();
  assert.equal(a.moves(), 'e4');
});
test('changes on both devices are merged', async () => {
  const s = server(), a = device(s), b = device(s); a.make(); a.add('e4'); await a.sync(); await b.sync();
  a.add('d4'); b.add('c4'); await a.sync(); await b.sync(); await a.sync();
  assert.equal(a.moves(), 'c4,d4,e4'); assert.equal(b.moves(), a.moves());
});
test('another device that is faster in between is not overwritten', async () => {
  const s = server(), a = device(s), b = device(s); a.make(); a.add('e4'); await a.sync(); await b.sync();
  a.add('d4'); b.add('c4'); s.s.before = () => b.sync(); await a.sync();
  assert.equal(a.moves(), 'c4,d4,e4'); await b.sync(); assert.equal(b.moves(), 'c4,d4,e4');
});
test('deleting goes along, but not over a change made elsewhere', async () => {
  const s = server(), a = device(s), b = device(s); a.make(); a.add('e4'); await a.sync(); await b.sync();
  delete a.reps.a; await a.sync(); await b.sync(); assert.deepEqual(b.reps, {}); await b.sync(); await a.sync(); assert.deepEqual(a.reps, {});
  const c = device(s), d = device(s); s.s.items = {}; c.make(); c.add('e4'); await c.sync(); await d.sync();
  delete c.reps.a; d.add('d4'); await c.sync(); await d.sync(); await c.sync(); assert.equal(c.moves(), 'd4,e4');
});
test('a repertoire that is being trained is left alone until later', async () => {
  const s = server(), a = device(s), b = device(s); a.make(); a.add('e4'); await a.sync(); await b.sync();
  a.add('d4'); await a.sync(); b.busy = true; assert.equal((await b.sync()).waiting, 1); assert.equal(b.moves(), 'e4');
  b.busy = false; await b.sync(); assert.equal(b.moves(), 'd4,e4');
});
test('a different server starts from the beginning', async () => {
  const s = server(), a = device(s); a.make(); a.add('e4'); await a.sync();
  s.s.uid = 'other'; s.s.items = {}; assert.equal((await a.sync()).sent, 1); assert.equal(s.s.items.a.rev, 1);
});
