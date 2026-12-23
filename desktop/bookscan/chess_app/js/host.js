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
  if (self.BookscanHost) {
    const host = self.BookscanHost;
    // Phone: a WebView can't save a file from a page, so the app does (and opens the share sheet).
    // Claude runs on the paired server; the app passes the question on and calls bookscanAnswer().
    const waiting = new Map();
    let n = 0;
    self.bookscanAnswer = (id, ok, text) => {
      const w = waiting.get(id); waiting.delete(id); if (!w) return;
      if (!ok) return w.no(new Error(text));
      try { w.yes(JSON.parse(text).comments); } catch { w.no(new Error('The server gave no usable answer.')); }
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
    const app = self.ChessApp;      // only in the chess app
    self.CBL_CONFIG = {
      inBookscan: !app,
      source: app ? { where: 'your folder', tag: 'Folder', choose: () => app.chooseFolder() } : nas,
      app: app && { ...JSON.parse(app.info()), share: () => app.share(), check: () => app.check(), install: () => app.install() },
      keepAwake: on => host.keepAwake(on),
      saveStream,
      save: async (name, data, mime) => { const to = await saveStream(name, mime); to.write(new Uint8Array(await new Blob([data]).arrayBuffer())); to.close(); },
      tidy: claude && (comments => new Promise((yes, no) => {
        const id = ++n; waiting.set(id, { yes, no });
        self.BookscanTidy.tidy(id, JSON.stringify({ comments }));
      }))
    };
  } else {
    // In a plain browser tab, Bookscan quits once no page checks in any more.
    const alive = () => fetch('/api/alive').catch(() => { });
    alive(); setInterval(alive, 5000);
    self.CBL_CONFIG = {
      inBookscan: true,
      source: nas,
      readDiagram: claude && (blob => fetch('/api/read-diagram', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } }).then(answer)),
      tidy: claude && (comments => fetch('/api/tidy', { method: 'POST', body: JSON.stringify({ comments }), headers: { 'Content-Type': 'application/json' } }).then(answer).then(a => a.comments))
    };
  }
})();
