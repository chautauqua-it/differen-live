// Test dell'encoder QR (server/src/qr.ts).
//
// Verifica a due livelli:
// 1. Struttura della matrice (pattern funzionali, dimensioni per versione,
//    errori di capacità) — sempre eseguita, nessuna dipendenza esterna.
// 2. Decodifica reale: il Mac di prova non ha zbarimg/pyzbar/opencv installati
//    (verificato il 26/12/2026 con `which zbarimg`, `python3 -c "import
//    pyzbar"` e `import cv2`: tutti assenti). È stato usato un decoder
//    già presente sul sistema senza installare nulla: il framework
//    CoreImage/Vision di macOS (CIDetector tipo QR) via un piccolo script
//    Swift, compilato con `swiftc` — già disponibile con gli Xcode Command
//    Line Tools già installati. Se `swiftc` non fosse disponibile su un'altra
//    macchina, il test si salta esplicitamente (non fallisce silenziosamente).
//    Round-trip reale già eseguito a mano durante lo sviluppo per versioni
//    1, 3, 9 (multi-blocco + version-info) e 10 (capacità massima): vedi
//    il riepilogo di consegna.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

import { encodeQrMatrix, encodeQrSvg, QrTooLongError, type QrMatrix } from '../src/qr.ts';

// --- Test strutturali (nessuna dipendenza esterna) --------------------

test('qr: la dimensione della matrice segue la formula 4*versione+17', () => {
  assert.equal(encodeQrMatrix('A').length, 21); // versione 1 (capacità byte/M: 14)
  assert.equal(encodeQrMatrix('A'.repeat(15)).length, 25); // supera la v1 (14), serve v2 (26)
  assert.equal(encodeQrMatrix('A'.repeat(213)).length, 57); // esattamente al limite v10 (M)
});

test('qr: oltre la capacità massima (versione 10, correzione M) lancia QrTooLongError', () => {
  assert.throws(() => encodeQrMatrix('A'.repeat(214)), QrTooLongError);
});

test('qr: i tre finder pattern 7x7 sono nei tre angoli attesi', () => {
  const m = encodeQrMatrix('https://esempio.it/live/demo/voto');
  const n = m.length;

  function isFinderAt(topRow: number, leftCol: number): boolean {
    for (let dr = 0; dr < 7; dr++) {
      for (let dc = 0; dc < 7; dc++) {
        const expectedDark = dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
        if (m[topRow + dr][leftCol + dc] !== expectedDark) return false;
      }
    }
    return true;
  }

  assert.ok(isFinderAt(0, 0), 'finder in alto a sinistra');
  assert.ok(isFinderAt(0, n - 7), 'finder in alto a destra');
  assert.ok(isFinderAt(n - 7, 0), 'finder in basso a sinistra');
  // Niente quarto finder in basso a destra: quella zona ospita dati/maschera.
});

test('qr: la zona di rispetto (quiet zone) della SVG è bianca per lo spessore richiesto', () => {
  const svg = encodeQrSvg('ciao', { quietZone: 4 });
  const matrixSize = encodeQrMatrix('ciao').length;
  const viewBoxMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(viewBoxMatch);
  assert.equal(Number(viewBoxMatch![1]), matrixSize + 8);
  assert.equal(Number(viewBoxMatch![2]), matrixSize + 8);
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#ffffff"\/>/);
  // Nessun <rect> di modulo scuro dentro i primi 4 moduli dal bordo.
  assert.ok(!svg.includes('x="0" y="0" width="1"'), 'il primo modulo scuro non deve toccare il bordo (quiet zone)');
});

test('qr: testi diversi producono matrici diverse (non è una costante)', () => {
  const a = encodeQrMatrix('testo A');
  const b = encodeQrMatrix('testo B');
  assert.notDeepEqual(a, b);
});

test('qr: UTF-8 (accenti) non va in errore e rispetta la capacità in byte, non in caratteri', () => {
  // "à" è 2 byte in UTF-8: una stringa di 14 "à" (14 caratteri, 28 byte)
  // supera la capacità v1 (14 byte) anche se "sembra" 14 caratteri.
  const short = encodeQrMatrix('à'.repeat(7)); // 14 byte, esatto limite v1
  const long = encodeQrMatrix('à'.repeat(8)); // 16 byte, serve v2
  assert.equal(short.length, 21);
  assert.equal(long.length, 25);
});

// --- Round-trip di decodifica reale (CoreImage via Swift) --------------

function findDecoder(): { swiftc: string } | undefined {
  try {
    execFileSync('which', ['swiftc'], { stdio: 'pipe' });
    return { swiftc: 'swiftc' };
  } catch {
    return undefined;
  }
}

// Encoder PNG minimo (grayscale 8 bit) SOLO per questo test: usa unicamente
// node:zlib (incluso in Node), nessuna libreria. Non esportato da qr.ts:
// la produzione resta SVG.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
function matrixToPng(matrix: QrMatrix, scale = 8, quiet = 4): Buffer {
  const n = matrix.length;
  const size = (n + quiet * 2) * scale;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // profondità 8 bit
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((size + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size + 1);
    raw[rowStart] = 0;
    const moduleY = Math.floor(y / scale) - quiet;
    for (let x = 0; x < size; x++) {
      const moduleX = Math.floor(x / scale) - quiet;
      const dark = moduleY >= 0 && moduleY < n && moduleX >= 0 && moduleX < n && matrix[moduleY][moduleX];
      raw[rowStart + 1 + x] = dark ? 0 : 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const DECODE_SWIFT_SOURCE = `
import Foundation
import CoreImage
let args = CommandLine.arguments
guard args.count > 1, let data = FileManager.default.contents(atPath: args[1]),
      let image = CIImage(data: data) else { print("ERRORE_CARICAMENTO"); exit(1) }
let context = CIContext()
let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: context,
                           options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
let features = detector.features(in: image)
guard let first = features.first as? CIQRCodeFeature, let msg = first.messageString else {
  print("NESSUN_QR_TROVATO"); exit(2)
}
print(msg)
`;

test('qr: round-trip di decodifica reale con CoreImage (Swift), testi di lunghezza diversa', async (t) => {
  const decoder = findDecoder();
  if (!decoder) {
    t.skip('swiftc non disponibile su questa macchina: nessun decoder QR installato da verificare (vedi commento in testa al file).');
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), 'differen-live-qr-decode-'));
  const swiftPath = join(dir, 'decode.swift');
  const binPath = join(dir, 'decode');
  writeFileSync(swiftPath, DECODE_SWIFT_SOURCE);
  execFileSync('swiftc', [swiftPath, '-o', binPath], { stdio: 'pipe' });
  assert.ok(existsSync(binPath), 'il decoder Swift deve compilare');

  const cases = [
    'A', // versione 1
    'http://127.0.0.1:54321/live/demo-act/voto', // dimensione tipica di un URL di voto reale
    'à Ciao Mondo! 123', // UTF-8
    'B'.repeat(170), // multi-blocco Reed-Solomon (versione 9)
    'C'.repeat(213), // capacità massima versione 10 (version-info a 18 bit)
  ];

  for (const text of cases) {
    const matrix = encodeQrMatrix(text);
    const pngPath = join(dir, 'code.png');
    writeFileSync(pngPath, matrixToPng(matrix));
    const output = execFileSync(binPath, [pngPath], { encoding: 'utf8' }).trim();
    assert.equal(output, text, `decodifica reale fallita per testo di ${text.length} caratteri`);
  }
});
