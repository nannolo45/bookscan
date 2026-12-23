// Keeps the repertoires of this device in step with the ones on the server (bookscan/repertoires.py).
// Whoever changed something since the last time wins; if both did, the two are merged (repertoire.js, schedule.js).
//
// state, kept on the device: { uid: of the server's collection, items: { [id]: { rev, rep, rec } } }, where rep and rec are
// the times of the last change this device and the server agree on.
import { mergeRep, checkRep } from './repertoire.js';
import { mergeRecord, checkRecord } from './schedule.js';

const TRIES = 3;

// remote: { list(), get(id), put(id, data) }
// local: { ids(), get(id) -> { rep, rec } or null, set(rep, rec), drop(id), busy(id): must not change now }
// -> { state, got, sent, waiting }, or null if there is no server
export async function syncAll({ remote, local, state }) {
  const there = await remote.list(); if (!there.server) return null;
  if (state?.uid !== there.uid) state = { uid: there.uid, items: {} };
  const count = { got: 0, sent: 0, waiting: 0 };
  for (const id of new Set([...local.ids(), ...Object.keys(there.items), ...Object.keys(state.items)])) {
    let item = there.items[id];
    for (let i = 0; i < TRIES; i++) {
      if (await syncOne(id, item, { remote, local, state, count })) break;
      item = (await remote.list()).items[id];      // another device was faster
      if (i === TRIES - 1) count.waiting++;
    }
  }
  return { state, ...count };
}

const isChanged = (mine, last) => !!mine && (!last || mine.rep.updated !== last.rep || (mine.rec?.updated || 0) !== last.rec);

async function syncOne(id, item, { remote, local, state, count }) {
  const last = state.items[id], rev = item?.rev || 0;
  const agree = (n, m) => { state.items[id] = { rev: n, rep: m.rep.updated, rec: m.rec?.updated || 0 }; };
  const send = async (m, base) => {
    const at = { rep: { updated: m.rep.updated }, rec: { updated: m.rec?.updated || 0 } };     // it can change while it is on its way
    const r = await remote.put(id, { base, rep: m.rep, training: m.rec || null });
    if (r.conflict) return false;
    agree(r.rev, at); count.sent++; return true;
  };
  const mine = local.get(id);
  if (!mine && !last && (!item || item.deleted)) return true;
  if (!mine && last) {                                  // deleted here
    if (!item || item.deleted) { delete state.items[id]; return true; }
    if (item.rev === last.rev) {
      if ((await remote.put(id, { base: rev, deleted: true })).conflict) return false;
      delete state.items[id]; count.sent++; return true;
    }
  }
  if (item?.deleted) {                                  // deleted on another device: gone here too, unless it was changed here
    if (last && !isChanged(mine, last)) {
      if (local.busy(id)) { count.waiting++; return true; }
      local.drop(id); delete state.items[id]; count.got++; return true;
    }
    return send(mine, rev);
  }
  if (!item || item.rev === last?.rev) return isChanged(mine, last) ? send(mine, rev) : true;

  const theirs = await remote.get(id);
  if (!checkRep(theirs.rep) || (theirs.training && !checkRecord(theirs.training))) throw new Error(`"${theirs.rep?.name || id}" on the server can't be read`);
  if (local.busy(id)) { count.waiting++; return true; }
  const now = local.get(id);
  if (!isChanged(now, last)) {
    local.set(theirs.rep, theirs.training); agree(theirs.rev, { rep: theirs.rep, rec: theirs.training }); count.got++; return true;
  }
  const rep = mergeRep(now.rep, theirs.rep), rec = theirs.training ? mergeRecord(now.rec, theirs.training) : now.rec;
  local.set(rep, rec); count.got++;
  return send({ rep, rec }, theirs.rev);
}
