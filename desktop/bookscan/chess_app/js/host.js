// Bookscan's side of platform.js: how the board view saves files and reads diagrams
// on the desktop app and in the phone app. A classic script, loaded before app.js.
(() => {
  const q = new URLSearchParams(location.search);
  if (/^(light|dark)$/.test(q.get('theme') || '')) document.documentElement.style.colorScheme = q.get('theme');
  if (self.BookscanHost) {
    // Phone: a WebView can't save a file from a page, so the app does (and opens the share sheet).
    self.CBL_CONFIG = {
      save: async (name, data, mime) => {
        const bytes = new Uint8Array(await new Blob([data]).arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        self.BookscanHost.save(name, btoa(s), mime || 'application/octet-stream');
      }
    };
  } else if (q.get('claude')) {
    // Desktop, with a Claude reader chosen in Bookscan's settings.
    self.CBL_CONFIG = {
      readDiagram: async (blob) => {
        const r = await fetch('/api/read-diagram', { method: 'POST', body: blob, headers: { 'Content-Type': 'application/octet-stream' } });
        const a = await r.json();
        if (!r.ok) throw new Error(a.error || 'no answer');
        return a;
      }
    };
  }
})();
