// Bookscan's side of platform.js: how the board view saves files and reads diagrams
// on the desktop app and in the phone app. A classic script, loaded before app.js.
(() => {
  const q = new URLSearchParams(location.search);
  if (/^(light|dark)$/.test(q.get('theme') || '')) document.documentElement.style.colorScheme = q.get('theme');
  const claude = !!q.get('claude');      // a Claude reader is chosen in Bookscan's settings
  const answer = async r => {
    const a = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(a.error || `no answer (${r.status})`);
    return a;
  };
  if (self.BookscanHost) {
    // Phone: a WebView can't save a file from a page, so the app does (and opens the share sheet).
    // Claude runs on the paired server; the app passes the question on and calls bookscanAnswer().
    const waiting = new Map();
    let n = 0;
    self.bookscanAnswer = (id, ok, text) => {
      const w = waiting.get(id); waiting.delete(id); if (!w) return;
      if (!ok) return w.no(new Error(text));
      try { w.yes(JSON.parse(text).comments); } catch { w.no(new Error('The server gave no usable answer.')); }
    };
    self.CBL_CONFIG = {
      inBookscan: true,
      save: async (name, data, mime) => {
        const bytes = new Uint8Array(await new Blob([data]).arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        self.BookscanHost.save(name, btoa(s), mime || 'application/octet-stream');
      },
      tidy: claude && (comments => new Promise((yes, no) => {
        const id = ++n; waiting.set(id, { yes, no });
        self.BookscanHost.tidy(id, JSON.stringify({ comments }));
      }))
    };
  } else {
    // In a plain browser tab, Bookscan quits once no page checks in any more.
    const alive = () => fetch('/api/alive').catch(() => { });
    alive(); setInterval(alive, 5000);
    self.CBL_CONFIG = {
      inBookscan: true,
      readDiagram: claude && (blob => fetch('/api/read-diagram', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } }).then(answer)),
      tidy: claude && (comments => fetch('/api/tidy', { method: 'POST', body: JSON.stringify({ comments }), headers: { 'Content-Type': 'application/json' } }).then(answer).then(a => a.comments))
    };
  }
})();
