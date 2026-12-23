// The words between the moves of a PGN. Programs save them as one long string, so paragraphs, headings and
// quotations are only hinted at: by Chessable's @@markers@@, by runs of spaces, and by a few set phrases.

const MOVE = String.raw`(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=?[QRBN])?|[a-h][1-8](?:=?[QRBN])?|O-O(?:-O)?)`;
const MARK = String.raw`[+#]?(?:!!|\?\?|!\?|\?!|!|\?)?`;
const isMove = new RegExp(`^(?:\\d+\\.(?:\\.\\.)?)?${MOVE}`);          // "Nf3", "12...Nf6!?"
const isNumbered = new RegExp(`^\\d+\\.(?:\\.\\.)?\\s?${MOVE}`);

// Text that was saved as UTF-8 and read as Latin-1: "Ã¼" is "ü"
export const fixEncoding = s => s.replace(/(?:[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2})+/g, m => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(m, c => c.charCodeAt(0))); } catch { return m; }
});

// For the move finder: other dashes and crosses, but every character stays at its place
export const sameLength = s => s.replace(/[–—−‑]/g, '-').replace(/×/g, 'x');

// A short name for a comment, to find Claude's version of it again (cyrb53)
export function commentKey(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const MARKERS = [
  [/@@HeaderStart@@([\s\S]*?)@@HeaderEnd@@/g, (m, t) => `\n\n## ${t.trim()}\n\n`],
  [/@@StartBlockQuote@@([\s\S]*?)@@EndBlockQuote@@/g, (m, t) => `\n\n> ${t.trim()}\n\n`],
  [/@@StartBracket@@\s*/g, '('], [/\s*@@EndBracket@@/g, ')'],
  [/@@LinkStart@@([\s\S]*?)@@LinkEnd@@/g, (m, t) => ` ${t.trim()} `],
  [/@@StartFEN@@[\s\S]*?@@EndFEN@@/g, ' '], [/@@[A-Za-z]+@@/g, ' ']
];

// Is a run of spaces between these two words the start of a new paragraph?
function breaksHere(before, gap, after) {
  const prev = before.match(/\S+$/)?.[0] || '', wide = gap.length > 2;
  if (!prev || /[(,;“‘–-]$/.test(prev) && !/[+–-]{2}$|\+–$/.test(prev)) return false;
  if (/^[✔•▪●]/.test(after)) return true;
  if (/^[(,;.:!?)\]=±∓∞+–-]/.test(after)) return false;
  if (/^[A-H][.)]\s+(?:\d+\.|[A-Z][a-z])/.test(after) && /[.:!?)#=∞±∓]$|[+–-]{2}$/.test(prev) && !/^[A-H]\.\s+[A-Z][a-z]+\s+[–-]/.test(after)) return /^[A-H][.)]\s+\d/.test(after);
  if (/[^.!?]"$/.test(prev)) return false;
  const ends = /[.:!?)”"’]$/.test(prev), afterMove = isMove.test(prev) || /[+–-]{2}$|[=∞±∓]$/.test(prev);
  if (isMove.test(after)) {
    if (!isNumbered.test(after)) return false;
    if (/^[A-H]\.$/.test(prev) || /:$/.test(prev)) return false;
    return wide && (afterMove || ends);                                // the next variation
  }
  if (/^(?:[a-z]|\.\.)/.test(after)) return false;
  if (/\)$/.test(prev)) return wide;
  return true;
}

// -> [{ t: 'h3'|'p', cls?: 'quote'|'li', text }]
export function layoutComment(raw) {
  let s = raw.replace(/\r\n?/g, '\n');
  for (const [re, to] of MARKERS) s = s.replace(re, to);
  const parts = [];
  for (const para of s.split(/\n\s*\n/)) {
    const kind = para.match(/^\s*(##+|>|[-*•✔])\s+/)?.[1] || '';
    const body = (kind && kind !== '✔' ? para.replace(/^\s*(?:##+|>|[-*•])\s+/, '') : para).trim();
    let line = '', at = 0;
    const lines = [];
    for (const m of body.matchAll(/\s{2,}/g)) {
      line += body.slice(at, m.index); at = m.index + m[0].length;
      if (!/^(#|>)/.test(kind) && breaksHere(line, m[0], body.slice(at, at + 40))) { lines.push(line); line = ''; } else line += ' ';
    }
    lines.push(line + body.slice(at));
    for (const l of lines) {
      const text = tidyLine(l); if (!text) continue;
      if (kind[0] === '#') parts.push({ t: 'h3', text });
      else if (kind === '>') parts.push({ t: 'p', cls: 'quote', text });
      else if (/^[-*•]$/.test(kind) || /^(?:[✔•▪●]|[A-H][.)]\s+\d)/.test(text)) parts.push({ t: 'p', cls: 'li', text: text.replace(/^[✔•▪●]\s*/, '') });
      else parts.push({ t: 'p', text });
    }
  }
  return parts;
}

const beforeMark = new RegExp(`(${MOVE}[+#]?)\\s+(!!|\\?\\?|!\\?|\\?!|!|\\?)(?=[\\s,.;:)]|$)`, 'g');
const tidyLine = s => s.replace(/\s+/g, ' ')
  .replace(/([a-h][18]=?[QRBN][+#]?)(?=[KQRBN]?[a-h]?x?[a-h][1-8])/g, '$1 ')       // "8.b8Qa2"
  .replace(beforeMark, '$1$2')                                         // "5.Nxe5 ?" -> "5.Nxe5?"
  .replace(/(\d\.(?:\.\.)?) (?=[KQRBNOa-h])/g, (m, a, i, all) => new RegExp(`^${MOVE}`).test(all.slice(i + m.length)) ? a : m)
  .replace(/ +([,.;:)\]])(?!\.)/g, '$1').replace(/([(\[]) +/g, '$1').replace(/,(?:\s*,)+/g, ',').trim();

// ---------- checking what Claude made of a comment ----------
const movesIn = s => (sameLength(s).replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O').match(new RegExp(`(?<![A-Za-z])${MOVE}`, 'g')) || []).join(' ');
const wordsIn = s => { let t = s; for (const [re, to] of MARKERS) t = t.replace(re, to); return t.toLowerCase().match(/\p{L}{2,}/gu) || []; };
// The same moves in the same order, and (nearly) the same words
export function sameContent(before, after) {
  const plain = s => layoutComment(s).map(p => p.text).join(' ');
  if (typeof after !== 'string' || movesIn(plain(before)) !== movesIn(plain(after))) return false;
  const a = wordsIn(before), b = wordsIn(after), count = new Map();
  for (const w of a) count.set(w, (count.get(w) || 0) + 1);
  let same = 0;
  for (const w of b) if (count.get(w)) { count.set(w, count.get(w) - 1); same++; }
  return same >= a.length * .92 && same >= b.length * .92;
}
