// Encoder QR minimo, zero dipendenze (niente accesso di rete per npm in
// questo ambiente — stessa motivazione di pdf.ts e httpServer.ts). Byte
// mode, correzione errori livello M, versione automatica 1..10, maschera
// scelta per penalità standard (ISO/IEC 18004). Uscita: matrice booleana
// o SVG pronto per il browser.
//
// Implementa lo standard direttamente (tabelle di capacità, pattern
// funzionali, Reed-Solomon su GF(256), regole di penalità) senza libreria
// esterna. Verificato con un round-trip di decodifica reale (vedi
// `server/test/qr.test.ts` e README "QR del voto"): nessun decoder QR era
// già installato sul Mac (zbarimg/pyzbar/opencv assenti), quindi il
// round-trip usa Chrome (già installato, screenshot della SVG) + il
// framework Vision/CoreImage di macOS via un piccolo script Swift (già
// presente con gli Xcode Command Line Tools) — nessuna nuova dipendenza
// installata.

export class QrTooLongError extends Error {}

export type QrMatrix = boolean[][]; // true = modulo scuro

// --- Tabelle per livello di correzione M, versioni 1..10 -------------------
// (indice 0 = versione 1). Auto-coerenti: vedi commento di verifica sotto.
const NUM_BLOCKS_M = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ECC_PER_BLOCK_M = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const MAX_VERSION = 10;

function dataCodewordsForVersion(version: number): number {
  const idx = version - 1;
  return TOTAL_CODEWORDS[idx] - NUM_BLOCKS_M[idx] * ECC_PER_BLOCK_M[idx];
}

function headerBitsForVersion(version: number): number {
  // Indicatore di modalità (4 bit, byte mode) + indicatore di conteggio
  // caratteri: 8 bit per le versioni 1-9, 16 bit per 10-26 (qui solo v10).
  return 4 + (version <= 9 ? 8 : 16);
}

function byteCapacityForVersion(version: number): number {
  const bits = dataCodewordsForVersion(version) * 8 - headerBitsForVersion(version);
  return Math.floor(bits / 8);
}

function chooseVersion(byteLength: number): number {
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (byteLength <= byteCapacityForVersion(v)) return v;
  }
  throw new QrTooLongError(
    `testo troppo lungo per un QR fino alla versione ${MAX_VERSION} (correzione M): ${byteLength} byte`,
  );
}

// --- Buffer di bit -----------------------------------------------------
class BitBuffer {
  private bits: number[] = [];

  push(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }

  get length(): number {
    return this.bits.length;
  }

  toBytes(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | (this.bits[i + j] ?? 0);
      out.push(byte);
    }
    return out;
  }
}

/** Codifica il testo in modalità byte (UTF-8), con terminatore e padding standard. */
function encodeDataCodewords(text: string, version: number): number[] {
  const bytes = Array.from(Buffer.from(text, 'utf8'));
  const capacityBits = dataCodewordsForVersion(version) * 8;
  const buf = new BitBuffer();
  buf.push(0b0100, 4); // indicatore modalità: byte mode
  buf.push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) buf.push(b, 8);

  const terminatorLen = Math.max(0, Math.min(4, capacityBits - buf.length));
  buf.push(0, terminatorLen);
  while (buf.length % 8 !== 0) buf.push(0, 1);

  const padBytes = [0xec, 0x11];
  let p = 0;
  while (buf.length < capacityBits) {
    buf.push(padBytes[p % 2], 8);
    p += 1;
  }
  if (buf.length !== capacityBits) {
    throw new Error('errore interno qr: padding non ha raggiunto la capacità esatta');
  }
  return buf.toBytes();
}

// --- GF(256) e Reed-Solomon ---------------------------------------------
const GF_EXP = new Array<number>(512).fill(0);
const GF_LOG = new Array<number>(256).fill(0);
(function initGfTables(): void {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d; // polinomio primitivo QR: x^8+x^4+x^3+x^2+1
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** Polinomio generatore di grado `degree`: prodotto di (x - 2^i) per i=0..degree-1 in GF(256). */
function rsGeneratorPolynomial(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 2);
  }
  return result;
}

/** Resto della divisione polinomiale (dati * x^degree) / generatore, in GF(256): i codeword di correzione. */
function rsComputeRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result[0];
    result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMul(divisor[i], factor);
    }
  }
  return result;
}

interface Block {
  data: number[];
  ecc: number[];
}

/** Divide i codeword dati nei blocchi RS della versione/livello M e calcola i codeword di correzione. */
function buildBlocks(dataCodewords: number[], version: number): Block[] {
  const idx = version - 1;
  const numBlocks = NUM_BLOCKS_M[idx];
  const eccLen = ECC_PER_BLOCK_M[idx];
  const rawCodewords = TOTAL_CODEWORDS[idx];
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);
  const dataPerShortBlock = shortBlockLen - eccLen;
  const dataPerLongBlock = dataPerShortBlock + 1;

  const generator = rsGeneratorPolynomial(eccLen);
  const blocks: Block[] = [];
  let offset = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = b < numShortBlocks ? dataPerShortBlock : dataPerLongBlock;
    const data = dataCodewords.slice(offset, offset + len);
    offset += len;
    const ecc = rsComputeRemainder(data, generator);
    blocks.push({ data, ecc });
  }
  if (offset !== dataCodewords.length) {
    throw new Error('errore interno qr: suddivisione in blocchi non copre tutti i codeword dati');
  }
  return blocks;
}

/** Interleave standard: prima tutti i codeword dati (per colonna), poi tutti i codeword di correzione. */
function interleaveCodewords(blocks: Block[]): number[] {
  const out: number[] = [];
  const maxData = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) {
      if (i < block.data.length) out.push(block.data[i]);
    }
  }
  const eccLen = blocks[0].ecc.length;
  for (let i = 0; i < eccLen; i++) {
    for (const block of blocks) out.push(block.ecc[i]);
  }
  return out;
}

function codewordsToBits(codewords: number[]): number[] {
  const bits: number[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  }
  return bits;
}

// --- BCH per format info (15 bit) e version info (18 bit, v>=7) ---------
const FORMAT_MASK = 0b101010000010010; // costante standard ISO 18004
const ECC_LEVEL_BITS_M = 0b00; // L=01 M=00 Q=11 H=10

function computeFormatBits(maskPattern: number): number {
  const data = (ECC_LEVEL_BITS_M << 3) | maskPattern; // 5 bit
  let rem = data;
  // Grado del generatore BCH(15,5) = 10: servono 10 iterazioni (una per
  // ciascuno dei 10 bit zero impliciti di data*x^10), non 5 — lo stesso
  // principio delle 12 iterazioni usate sotto per il version info (grado 12).
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ FORMAT_MASK;
}

function computeVersionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

function bitAt(value: number, i: number): boolean {
  return ((value >>> i) & 1) === 1;
}

// --- Costruzione della matrice -------------------------------------------
interface MatrixBuilder {
  size: number;
  modules: boolean[][];
  isFunction: boolean[][];
}

function createBuilder(version: number): MatrixBuilder {
  const size = version * 4 + 17;
  return {
    size,
    modules: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
    isFunction: Array.from({ length: size }, () => new Array<boolean>(size).fill(false)),
  };
}

function setFunction(b: MatrixBuilder, row: number, col: number, dark: boolean): void {
  if (row < 0 || row >= b.size || col < 0 || col >= b.size) return;
  b.isFunction[row][col] = true;
  b.modules[row][col] = dark;
}

function drawFinderPattern(b: MatrixBuilder, topRow: number, leftCol: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const row = topRow + dr;
      const col = leftCol + dc;
      if (row < 0 || row >= b.size || col < 0 || col >= b.size) continue;
      const inCore = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const dark = inCore && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setFunction(b, row, col, dark);
    }
  }
}

function drawTimingPatterns(b: MatrixBuilder): void {
  for (let i = 8; i <= b.size - 9; i++) {
    setFunction(b, 6, i, i % 2 === 0);
    setFunction(b, i, 6, i % 2 === 0);
  }
}

function getAlignmentPatternPositions(version: number): number[] {
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.floor((version * 4 + numAlign * 2 + 1) / (numAlign * 2 - 2)) * 2;
  const result: number[] = new Array(numAlign);
  result[0] = 6;
  for (let i = result.length - 1, pos = size - 7; i >= 1; i--, pos -= step) {
    result[i] = pos;
  }
  return result;
}

function drawAlignmentPatterns(b: MatrixBuilder, version: number): void {
  const positions = getAlignmentPatternPositions(version);
  const last = positions.length - 1;
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      // Salta le tre posizioni che si sovrappongono ai finder pattern.
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      const centerRow = positions[i];
      const centerCol = positions[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunction(b, centerRow + dr, centerCol + dc, dark);
        }
      }
    }
  }
}

function drawDarkModule(b: MatrixBuilder, version: number): void {
  setFunction(b, version * 4 + 9, 8, true);
}

/** Riserva (e poi, su richiesta, disegna) le due copie del format info a 15 bit. */
function drawFormatBits(b: MatrixBuilder, maskPattern: number): void {
  const bits = computeFormatBits(maskPattern);
  // Prima copia, intorno al finder in alto a sinistra.
  for (let i = 0; i <= 5; i++) setFunction(b, i, 8, bitAt(bits, i));
  setFunction(b, 7, 8, bitAt(bits, 6));
  setFunction(b, 8, 8, bitAt(bits, 7));
  setFunction(b, 8, 7, bitAt(bits, 8));
  for (let i = 9; i < 15; i++) setFunction(b, 8, 14 - i, bitAt(bits, i));
  // Seconda copia, divisa tra l'angolo in alto a destra e in basso a sinistra.
  for (let i = 0; i < 8; i++) setFunction(b, 8, b.size - 1 - i, bitAt(bits, i));
  for (let i = 8; i < 15; i++) setFunction(b, b.size - 15 + i, 8, bitAt(bits, i));
  setFunction(b, b.size - 8, 8, true); // modulo sempre scuro
}

function drawVersionInfo(b: MatrixBuilder, version: number): void {
  if (version < 7) return;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = bitAt(bits, i);
    const a = b.size - 11 + (i % 3);
    const bb = Math.floor(i / 3);
    setFunction(b, bb, a, dark);
    setFunction(b, a, bb, dark);
  }
}

/** Posiziona i bit dati a zig-zag su due colonne, saltando i moduli funzionali (ordine standard ISO 18004). */
function placeDataBits(b: MatrixBuilder, bits: number[]): void {
  let bitIndex = 0;
  for (let right = b.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // colonna di sincronismo, già disegnata
    for (let vert = 0; vert < b.size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? b.size - 1 - vert : vert;
        if (b.isFunction[row][col]) continue;
        const bit = bitIndex < bits.length ? bits[bitIndex] : 0;
        b.modules[row][col] = bit === 1;
        bitIndex += 1;
      }
    }
  }
  if (bitIndex < bits.length) {
    throw new Error('errore interno qr: bit dati non tutti piazzati nella matrice');
  }
}

function applyMaskPredicate(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      throw new Error(`maschera sconosciuta: ${maskPattern}`);
  }
}

function cloneWithMask(b: MatrixBuilder, maskPattern: number): boolean[][] {
  return b.modules.map((rowArr, row) =>
    rowArr.map((value, col) => (b.isFunction[row][col] ? value : value !== applyMaskPredicate(maskPattern, row, col))),
  );
}

/** Le 4 regole di penalità standard (ISO/IEC 18004 §8.8.2); più basso è meglio. */
function penaltyScore(m: boolean[][]): number {
  const size = m.length;
  let score = 0;

  // Regola 1: run >=5 consecutivi (righe e colonne).
  const scanRuns = (getCell: (i: number, j: number) => boolean) => {
    for (let i = 0; i < size; i++) {
      let runLen = 1;
      let prev = getCell(i, 0);
      for (let j = 1; j < size; j++) {
        const cur = getCell(i, j);
        if (cur === prev) {
          runLen += 1;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runLen = 1;
          prev = cur;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
  };
  scanRuns((i, j) => m[i][j]);
  scanRuns((i, j) => m[j][i]);

  // Regola 2: blocchi 2x2 dello stesso colore.
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const v = m[row][col];
      if (v === m[row][col + 1] && v === m[row + 1][col] && v === m[row + 1][col + 1]) {
        score += 3;
      }
    }
  }

  // Regola 3: pattern 1:1:3:1:1 con 4 moduli chiari da un lato (simile a un finder).
  const PATTERN_A = [true, false, true, true, true, false, true, false, false, false, false];
  const PATTERN_B = [false, false, false, false, true, false, true, true, true, false, true];
  const matchesAt = (getCell: (k: number) => boolean) => {
    for (let k = 0; k + 11 <= size; k++) {
      let matchA = true;
      let matchB = true;
      for (let t = 0; t < 11; t++) {
        if (getCell(k + t) !== PATTERN_A[t]) matchA = false;
        if (getCell(k + t) !== PATTERN_B[t]) matchB = false;
      }
      if (matchA) score += 40;
      if (matchB) score += 40;
    }
  };
  for (let row = 0; row < size; row++) matchesAt((k) => m[row][k]);
  for (let col = 0; col < size; col++) matchesAt((k) => m[k][col]);

  // Regola 4: scostamento dal 50% di moduli scuri, a passi del 5%.
  let dark = 0;
  for (let row = 0; row < size; row++) for (let col = 0; col < size; col++) if (m[row][col]) dark += 1;
  const percentDark = (dark * 100) / (size * size);
  const deviation = Math.floor(Math.abs(percentDark - 50) / 5);
  score += deviation * 10;

  return score;
}

/** Codifica una stringa in una matrice QR booleana (correzione M, versione minima 1..10). */
export function encodeQrMatrix(text: string): QrMatrix {
  const byteLength = Buffer.byteLength(text, 'utf8');
  const version = chooseVersion(byteLength);
  const dataCodewords = encodeDataCodewords(text, version);
  const blocks = buildBlocks(dataCodewords, version);
  const codewords = interleaveCodewords(blocks);
  const bits = codewordsToBits(codewords);

  const b = createBuilder(version);
  drawFinderPattern(b, 0, 0);
  drawFinderPattern(b, 0, b.size - 7);
  drawFinderPattern(b, b.size - 7, 0);
  drawTimingPatterns(b);
  drawAlignmentPatterns(b, version);
  drawDarkModule(b, version);
  drawFormatBits(b, 0); // riserva l'area (valori provvisori, sovrascritti sotto)
  drawVersionInfo(b, version);

  placeDataBits(b, bits);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix: boolean[][] = [];
  for (let mask = 0; mask < 8; mask++) {
    const candidate = cloneWithMask(b, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }

  const finalBuilder: MatrixBuilder = { size: b.size, modules: bestMatrix, isFunction: b.isFunction };
  drawFormatBits(finalBuilder, bestMask); // riscrive i valori reali del format info con la maschera scelta

  return finalBuilder.modules;
}

/** Rende la matrice come SVG autonomo, con zona di rispetto (quiet zone) bianca. */
export function encodeQrSvg(text: string, options: { quietZone?: number } = {}): string {
  const quietZone = options.quietZone ?? 4;
  const modules = encodeQrMatrix(text);
  const n = modules.length;
  const size = n + quietZone * 2;
  const rows: string[] = [];
  for (let row = 0; row < n; row++) {
    let rowSvg = '';
    for (let col = 0; col < n; col++) {
      if (modules[row][col]) {
        rowSvg += `<rect x="${col + quietZone}" y="${row + quietZone}" width="1" height="1"/>`;
      }
    }
    if (rowSvg) rows.push(rowSvg);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="Codice QR per il voto">\n<rect width="${size}" height="${size}" fill="#ffffff"/>\n<g fill="#000000">${rows.join('')}</g>\n</svg>\n`;
}
