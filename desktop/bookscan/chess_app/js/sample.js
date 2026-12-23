// A short sample "book" written for this app, so there is something to try at once.
// Format of pasted text: blank lines split paragraphs, "# " and "## " start headings,
// **double stars** mark main-line moves, and "FEN: ..." puts a diagram in the text.
export const SAMPLE_TITLE = 'Sample lesson: Opera Game, a Najdorf sketch and four exercises';
export const SAMPLE = `# Part 1: Development wins

## Paul Morphy - Duke Karl of Brunswick and Count Isouard, Paris 1858

Morphy's best-known game, played in a box at the Paris Opera. It is the classic lesson on what happens when one side develops and the other grabs.

**1.e4 e5 2.Nf3 d6** The Philidor Defence: solid, but it shuts in the f8-bishop.

**3.d4 Bg4?!** The pin looks active, but Black will soon have to give up the bishop pair. 3...exd4 4.Nxd4 Nf6 5.Nc3 Be7 is the sounder modern treatment.

**4.dxe5 Bxf3** Practically forced, because 4...dxe5? 5.Qxd8+ Kxd8 6.Nxe5 simply wins a pawn.

**5.Qxf3 dxe5 6.Bc4** Threatening 7.Qxf7#.

**6...Nf6?** This stops the mate but walks into a double attack. 6...Qf6 was the natural defence, meeting queen with queen.

**7.Qb3!** Hitting f7 and b7 at the same time.

**7...Qe7** Defending f7. Morphy now declines the b7-pawn, because 8.Qxb7 Qb4+ forces the queens off.

**8.Nc3 c6 9.Bg5 b5?** Black tries to chase the bishop, but his king is still in the centre.

**10.Nxb5!** Opening lines is worth more than a knight.

**10...cxb5 11.Bxb5+ Nbd7 12.O-O-O** Every white piece joins the attack.

**12...Rd8 13.Rxd7!** Removing a defender. 13.Bxf6 is also strong, but the game move is cleaner.

**13...Rxd7 14.Rd1 Qe6 15.Bxd7+ Nxd7** 15...Qxd7 16.Qb8+ Ke7 17.Qxe5+ is also hopeless for Black.

**16.Qb8+!! Nxb8 17.Rd8#** A queen sacrifice to finish. 1-0

# Part 2: A Najdorf sketch

## The main tabiya

**1.e4 c5 2.Nf3 d6 3.d4 cxd4 4.Nxd4 Nf6 5.Nc3 a6** The Najdorf. The quiet a-pawn move controls b5 and prepares ...e5 or ...e6.

White has three big systems. The English Attack starts **6.Be3** and after **6...e5 7.Nb3 Be6 8.f3 Be7 9.Qd2 O-O 10.O-O-O** both sides race on opposite wings.

The old main line is 6.Bg5 e6 7.f4, aiming at a quick f4-f5 or e4-e5. The positional choice is 6.Be2 e5 7.Nb3 Be7 8.O-O O-O, where White plays for control of d5.

Against the English Attack, 6.Be3 e6 7.f3 b5 is a popular alternative for Black, starting queenside play at once.

# Part 3: Exercises

## Exercise 1: White to move

FEN: 6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1

Solution: 1.Rd8# The back rank is fatal when the king has no air.

## Exercise 2: White to move

FEN: r3k3/pp4pp/8/1N6/8/8/PP4PP/4K3 w - - 0 1

Solution: 1.Nc7+ Kd7 2.Nxa8 A knight fork wins the rook.

## Exercise 3: Black to move

FEN: 6k1/5ppp/8/8/8/2n5/5PPP/1q2R1K1 b - - 0 1

Solution: 1...Qxe1# The rook was guarding the back rank alone.

## Exercise 4: White to move

FEN: r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4

Solution: 1.Qxf7# Scholar's mate: f7 is defended only by the king.
`;

export function textToBlocks(text) {
  const out = [];
  for (const raw of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const p = raw.replace(/\s*\n\s*/g, ' ').trim();
    if (!p) continue;
    const h = p.match(/^(#{1,3})\s+(.*)$/);
    if (h) { out.push({ t: 'h' + h[1].length, text: h[2], bold: [] }); continue; }
    const f = p.match(/^FEN:\s*(.+)$/i);
    if (f) { out.push({ t: 'diagram', text: 'Diagram', fen: f[1].trim(), bold: [] }); continue; }
    let text2 = '', bold = [];
    const parts = p.split('**');
    parts.forEach((s, i) => { if (i % 2 && s) bold.push([text2.length, text2.length + s.length]); text2 += s; });
    out.push({ t: 'p', text: text2, bold });
  }
  return out;
}
