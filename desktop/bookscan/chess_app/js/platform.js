// Everything that depends on where the app is hosted lives here.
// When porting, this is the one file to rewrite (or configure with window.CBL_CONFIG).
//
//   platform.save(filename, data, mime)  -> Promise<void>   offer a file to the user
//   platform.canSave                     -> boolean          show "download" buttons?
//   platform.saveStream(filename, mime)  -> Promise<{write(bytes), close()}>   the same for a big file, in pieces;
//                                        close() can answer { name, show(), share() }: a file in the phone's Downloads
//   platform.source                      where listFiles() (collection.js) finds PGN files: { where: 'your NAS', tag: 'NAS',
//                                        away: a server that can be unreachable?, choose(): pick another folder }, or null
//   platform.app                         { name, version, page, source, share(), check(), install() } of an app of its own, or null
//                                        in the chess app also nas (its address, if connected), connect(url, token), disconnect()
//   platform.sync                        { list(), get(id), put(id, data) }: repertoires on a server (sync.js), or null
//   platform.engine                      { start(onLine, onExit), send(line), cores, memory }: a Stockfish outside the page, or null
//   platform.openUrl(url)                shows a page of another site, outside this one
//   platform.keepAwake(on)               the screen stays on during long work
//   platform.readDiagram(blob)           -> Promise<{fen, flipped, sideToMove}>  or null if unavailable
//   platform.tidy([{id, text, after, fen}]) -> Promise<[{id, text}]>  comments with their layout cleaned up, or null
//   platform.onChange(fn)                                    called when the above become available
//
// On claude.ai the page runs in a sandboxed frame: downloads and Claude go through
// claude.use('downloads') and claude.use('sample'). Anywhere else, files are saved with a
// normal <a download> link, and diagram reading is off unless the host provides it:
//
//   <script>window.CBL_CONFIG = { readDiagram: async (blob) => ({ fen, flipped, sideToMove }) }</script>

const cfg = self.CBL_CONFIG || {};
const listeners = new Set();
const changed = () => { for (const f of listeners) try { f(); } catch { } };

const ALLOWED = /\.(gif|png|jpe?g|webp|txt|json|md|csv|html|svg|pdf|zip|epub)$/i;
const DIAGRAM_PROMPT = 'This image is a chess diagram from a chess book. Read the position square by square. Reply with JSON only: {"fen": "<FEN piece placement field only, from White\'s side, rank 8 first>", "flipped": <true if the board is shown from Black\'s side>, "sideToMove": "w" | "b" | "unknown"}.';

function anchorSave(filename, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return Promise.resolve();
}

// Browsers keep the pieces of a Blob on disk once they add up
async function anchorStream(filename, mime) {
  const parts = [];
  return { write: b => { parts.push(new Blob([b])); }, close: () => platform.save(filename, new Blob(parts, { type: mime }), mime) };
}

export const platform = {
  hosted: self.claude?.use ? 'claude.ai' : 'standalone',
  canSave: !self.claude?.use,           // on claude.ai, only once the downloads capability answers
  save: cfg.save || anchorSave,
  saveStream: cfg.saveStream || anchorStream,
  source: cfg.source || null,
  app: cfg.app || null,
  sync: cfg.sync || null,
  engine: cfg.engine || null,
  openUrl: cfg.openUrl || (url => { self.open(url, '_blank', 'noopener'); }),
  keepAwake: cfg.keepAwake || (() => { }),
  readDiagram: cfg.readDiagram || null,
  tidy: cfg.tidy || null,
  inBookscan: !!cfg.inBookscan,
  diagramReaderName: cfg.diagramReaderName || 'Claude',
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
};

if (self.claude?.use) {
  self.claude.use('downloads').then(d => {
    if (!d) return;
    platform.canSave = true;
    platform.save = async (filename, data) => {
      // claude.ai only saves an allowlist of extensions (no .pgn): fall back to .txt
      if (!ALLOWED.test(filename)) filename += '.txt';
      await d.save({ filename, data });
    };
    changed();
  }).catch(() => { });
  if (!cfg.readDiagram) self.claude.use('sample').then(s => {
    if (!s) return;
    platform.readDiagram = blob => s.json(DIAGRAM_PROMPT, { images: [blob], modelTier: 'default' });
    changed();
  }).catch(() => { });
}
