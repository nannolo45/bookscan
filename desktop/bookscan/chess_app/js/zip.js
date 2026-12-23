// Zip files written and read one entry at a time, so a library of hundreds of books never has to fit in memory
// (JSZip holds all of it at once; it still reads what this can't).

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(bytes) { let c = ~0; for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }

async function through(bytes, Stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new Stream('deflate-raw'))).arrayBuffer()); }
// Before Chrome 103 there is no raw deflate: such a phone writes a larger file instead
const canDeflate = () => { try { new CompressionStream('deflate-raw'); return true; } catch { return false; } };
const canInflate = () => { try { new DecompressionStream('deflate-raw'); return true; } catch { return false; } };
const MAX = 0xFFFFFFFE;

// sink: { write(Uint8Array) }, either may return a promise
export class ZipWriter {
  constructor(sink) { this.sink = sink; this.at = 0; this.entries = []; this.names = new Set(); this.deflate = canDeflate(); }
  // A name that is still free: "a.pgn", then "a (2).pgn"
  free(name) {
    const [, base, ext] = /^(.*?)(\.[^./]*)?$/s.exec(name);
    let n = 1, out = name;
    while (this.names.has(out.toLowerCase())) out = `${base} (${++n})${ext || ''}`;
    return out;
  }
  async add(name, data) {
    this.names.add(name.toLowerCase());
    const raw = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
    const small = this.deflate && raw.length > 100 && !/\.(png|jpe?g|webp|gif|pdf)$/i.test(name) ? await through(raw, CompressionStream) : null;
    const body = small && small.length < raw.length ? small : raw;
    const e = { name: new TextEncoder().encode(name), crc: crc32(raw), size: raw.length, packed: body.length, method: body === raw ? 0 : 8, at: this.at };
    if (this.entries.length >= 0xFFFE || this.at + body.length > MAX) throw new Error('Your library is too big for one file');
    this.entries.push(e);
    await this._write(this._head(e, false)); await this._write(body);
  }
  async close() {
    const start = this.at;
    for (const e of this.entries) await this._write(this._head(e, true));
    const end = new DataView(new ArrayBuffer(22)), n = this.entries.length;
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, n, true); end.setUint16(10, n, true);
    end.setUint32(12, this.at - start, true); end.setUint32(16, start, true);
    await this._write(new Uint8Array(end.buffer));
  }
  async _write(bytes) { this.at += bytes.length; await this.sink.write(bytes); }
  _head(e, central) {
    const size = central ? 46 : 30, out = new Uint8Array(size + e.name.length), v = new DataView(out.buffer);
    let p = 4;
    v.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
    if (central) { v.setUint16(p, 20, true); p += 2; }
    // version, "names are UTF-8", method, time and date (1 January 2026)
    for (const x of [20, 0x800, e.method, 0, 0x5C21]) { v.setUint16(p, x, true); p += 2; }
    for (const x of [e.crc, e.packed, e.size]) { v.setUint32(p, x, true); p += 4; }
    v.setUint16(p, e.name.length, true);
    if (central) v.setUint32(42, e.at, true);
    out.set(e.name, size);
    return out;
  }
}

// -> { names, has(name), bytes(name), text(name) }; only the entries asked for are read from the file
export async function openZip(file) {
  const names = [], get = new Map();
  const part = async (a, b) => new DataView(await file.slice(a, b).arrayBuffer());
  if (!canInflate()) {
    const zip = await self.JSZip.loadAsync(file);
    for (const f of Object.values(zip.files)) if (!f.dir) { names.push(f.name); get.set(f.name, () => f.async('uint8array')); }
  } else {
    const from = Math.max(0, file.size - 65557), tail = await part(from, file.size);
    let i = tail.byteLength - 22;
    while (i >= 0 && tail.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) throw new Error('This is not a .zip file, or it was cut off');
    const size = tail.getUint32(i + 12, true), start = tail.getUint32(i + 16, true), count = tail.getUint16(i + 10, true);
    if (start === 0xFFFFFFFF || count === 0xFFFF) throw new Error('This .zip is too big');
    const dir = await part(start, start + size);
    let p = 0;
    while (p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50) {
      const flags = dir.getUint16(p + 8, true), method = dir.getUint16(p + 10, true), crc = dir.getUint32(p + 16, true), packed = dir.getUint32(p + 20, true);
      const len = dir.getUint16(p + 28, true), skip = dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true), at = dir.getUint32(p + 42, true);
      const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'windows-1252').decode(new Uint8Array(dir.buffer, p + 46, len));
      p += 46 + len + skip;
      if (name.endsWith('/')) continue;
      names.push(name);
      get.set(name, async () => {
        if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`${name} is locked or packed in an unknown way`);
        const head = await part(at, at + 30), body = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const raw = new Uint8Array(await file.slice(body, body + packed).arrayBuffer());
        const out = method ? await through(raw, DecompressionStream) : raw;
        if (crc32(out) !== crc) throw new Error(`${name} is damaged`);
        return out;
      });
    }
  }
  const bytes = name => { const f = get.get(name); if (!f) throw new Error(`${name} is missing from the .zip`); return f(); };
  return { names, has: name => get.has(name), bytes, text: async name => new TextDecoder().decode(await bytes(name)) };
}
