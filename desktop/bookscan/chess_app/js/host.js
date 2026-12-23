// The apps' side of platform.js: how the board view saves files and reads diagrams in Bookscan on the desktop,
// in Bookscan on the phone and in the chess app (android/chess). A classic script, loaded before app.js.
(() => {
  const q = new URLSearchParams(location.search);
  if (/^(light|dark)$/.test(q.get('theme') || '')) document.documentElement.style.colorScheme = q.get('theme');
  const claude = !!q.get('claude');      // a Claude reader is chosen in Bookscan's settings
  const answer = async r => {
    const a = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(a.error || `no answer (${r.status})`);
    return a;
  };
  const nas = { where: 'your NAS', tag: 'NAS', away: true };
  const repertoires = id => fetch('/api/repertoires' + (id ? '/' + id : ''), { cache: 'no-store' }).then(answer);
  if (self.BookscanHost) {
    const host = self.BookscanHost;
    // Phone: a WebView can't save a file from a page, so the app does (and opens the share sheet).
    // Claude runs on the paired server; the app passes the question on and calls bookscanAnswer().
    const waiting = new Map();
    let n = 0;
    self.bookscanAnswer = (id, ok, text) => {
      const w = waiting.get(id); waiting.delete(id); if (!w) return;
      if (!ok) return w.no(new Error(text));
      try { w.yes(JSON.parse(text)); } catch { w.no(new Error('The server gave no usable answer.')); }
    };
    // A file goes over in pieces: one call can't carry a whole library.
    const saveStream = async (name, mime) => {
      const id = host.saveStart(name, mime || 'application/octet-stream');
      const ok = e => { if (e) throw new Error(e); };
      return {
        write: bytes => {
          for (let i = 0; i < bytes.length; i += 0x60000) {
            const part = bytes.subarray(i, i + 0x60000);
            let s = '';
            for (let j = 0; j < part.length; j += 0x8000) s += String.fromCharCode(...part.subarray(j, j + 0x8000));
            ok(host.saveChunk(id, btoa(s)));
          }
        },
        // -> where it went, if the phone put it in Downloads instead of offering to share it
        close: () => {
          ok(host.saveEnd(id));
          const saved = host.downloadName();
          return saved && { name: saved, show: () => host.openDownloads(), share: () => host.shareDownload() };
        }
      };
    };
    const call = f => new Promise((yes, no) => { const id = ++n; waiting.set(id, { yes, no }); f(id); });
    // Stockfish as a program of its own. It answers through bookscanEngine(); the number tells one start from the next.
    let engine = null, runs = 0;
    self.bookscanEngine = (run, lines, state) => {
      if (engine?.run !== run) return;
      if (state === 'started') engine.yes(); else if (state === 'ended') { const e = engine; engine = null; e.no(new Error('The engine ended.')); e.onExit(); } else lines.forEach(engine.onLine);
    };
    const E = self.BookscanEngine, about = E && JSON.parse(E.about());
    const app = self.ChessApp;      // only in the chess app
    const info = app && JSON.parse(app.info());
    self.CBL_CONFIG = {
      inBookscan: !app,
      source: app && !info.nas ? { where: 'your folder', tag: 'Folder', choose: () => app.chooseFolder() } : nas,
      app: app && { ...info, connect: (url, token) => call(id => app.connect(id, url, token)), disconnect: () => app.disconnect(), share: () => app.share(), check: () => app.check(), updateState: () => app.updateState(), install: () => app.install() },
      keepAwake: on => host.keepAwake(on),
      openUrl: url => host.openUrl(url),
      engine: about?.there ? { cores: about.cores, memory: about.memory, send: l => E.send(l), start: (onLine, onExit) => new Promise((yes, no) => { engine = { run: ++runs, onLine, onExit, yes, no }; E.start(runs); }) } : null,
      saveStream,
      save: async (name, data, mime) => { const to = await saveStream(name, mime); to.write(new Uint8Array(await new Blob([data]).arrayBuffer())); to.close(); },
      tidy: claude && (comments => call(id => self.BookscanTidy.tidy(id, JSON.stringify({ comments }))).then(a => a.comments)),
      // the page can only ask for things; what it sends goes through the app
      sync: { list: () => repertoires(), get: repertoires, put: (id, data) => call(k => self.BookscanSync.put(k, id, JSON.stringify(data))) }
    };
  } else {
    // In a plain browser tab, Bookscan quits once no page checks in any more.
    const alive = () => fetch('/api/alive').catch(() => { });
    alive(); setInterval(alive, 5000);
    self.CBL_CONFIG = {
      inBookscan: true,
      source: nas,
      sync: { list: () => repertoires(), get: repertoires, put: (id, data) => fetch('/api/repertoires/' + id, { method: 'PUT', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }).then(answer) },
      readDiagram: claude && (blob => fetch('/api/read-diagram', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } }).then(answer)),
      tidy: claude && (comments => fetch('/api/tidy', { method: 'POST', body: JSON.stringify({ comments }), headers: { 'Content-Type': 'application/json' } }).then(answer).then(a => a.comments))
    };
  }
})();
