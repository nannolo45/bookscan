// Sending the comments of a PGN to Claude in batches, and keeping only answers that changed nothing but the layout.
import { sameContent } from './comments.js';

const SIZE = 6000;      // characters: about a minute for Claude

export function batches(comments) {
  const out = [], seen = new Set();
  let size = Infinity;
  for (const c of comments) {
    if (seen.has(c.key)) continue; seen.add(c.key);
    if (size + c.text.length > SIZE) { out.push([]); size = 0; }
    out.at(-1).push(c); size += c.text.length;
  }
  return out;
}

// ask: platform.tidy. onBatch gets { [key]: text }; a comment Claude altered keeps its original text.
export async function tidyBatches(list, ask, { onBatch, stopped = () => false, workers = 2 }) {
  let next = 0, left = list.length, error = null;
  const work = async () => {
    while (next < list.length && !stopped() && !error) {
      const batch = list[next++];
      try {
        let got;
        const send = () => ask(batch.map((c, i) => ({ id: i + 1, text: c.text, after: c.after, fen: c.fen })));
        try { got = await send(); } catch (e) { if (stopped()) return; got = await send(); }
        const byId = new Map((got || []).map(x => [+x.id, x.text])), texts = {};
        batch.forEach((c, i) => { const t = byId.get(i + 1); texts[c.key] = sameContent(c.text, t) ? t : c.text; });
        if (stopped()) return;
        await onBatch(texts, --left);
      } catch (e) { error = error || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, list.length) }, work));
  if (error) throw error;
}
