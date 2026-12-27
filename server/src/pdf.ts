// Generatore minimo di PDF, zero dipendenze.
//
// Scelta (vedi README "PDF marchiato"): in questo ambiente `npm install`
// verso nuovi pacchetti non ha accesso di rete (403 dal registry dietro il
// rete non disponibile), e comunque un PDF "semplice" — una pagina
// per slide con titolo e testo, più un marchio visibile e uno invisibile —
// non ha bisogno di una libreria PDF completa. Scriviamo direttamente gli
// oggetti PDF (font base14 Helvetica, senza embedding) e un content stream
// per pagina con gli operatori di testo standard. La resa grafica fedele
// della presentazione resta a Hype (`hype export`) sul lato Omarchy.
//
// Marchio invisibile: testo scritto in modalità di resa 3 (`Tr`, invisibile
// per lo standard PDF, usata di norma per i layer OCR) — letteralmente un
// "testo trasparente" presente nel content stream ma mai disegnato sullo
// schermo/stampa — più il codice copia nel dizionario /Info (metadati).

import { randomUUID } from 'node:crypto';
import type { ParsedPresentation, ParsedSlide } from './presentationContent.ts';
import { leggiTabella } from '../../client/src/viewer/markdown.ts';

export interface CopyMark {
  /** Codice breve mostrato nel marchio visibile (primi 8 esadecimali, maiuscolo). */
  shortCode: string;
  /** Codice univoco completo: metadati + testo invisibile + registro. */
  fullCode: string;
}

export function generateCopyMark(): CopyMark {
  const fullCode = randomUUID();
  const shortCode = fullCode.slice(0, 8).toUpperCase();
  return { shortCode, fullCode };
}

export interface MarkedPdfParams {
  presentation: ParsedPresentation;
  /** Nome/etichetta del destinatario mostrato nel marchio visibile. */
  recipientLabel: string;
  /** Istante dello scaricamento (mostrato convertito in Europe/Rome). */
  downloadedAt: Date;
  mark: CopyMark;
}

// --- Mappatura minima WinAnsiEncoding per i caratteri tipografici usati
// più comunemente in testo italiano oltre al Latin-1 diretto (0x00-0xFF,
// che coincide byte-per-byte con WinAnsi per l'intervallo che ci serve).
const UNICODE_TO_WINANSI_EXTRA: Record<number, number> = {
  0x20ac: 0x80, // €
  0x2018: 0x91, // '
  0x2019: 0x92, // '
  0x201c: 0x93, // "
  0x201d: 0x94, // "
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x2026: 0x85, // …
};

function toWinAnsiBytes(text: string): Buffer {
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0x3f;
    if (code <= 0xff) {
      bytes.push(code);
    } else if (UNICODE_TO_WINANSI_EXTRA[code] !== undefined) {
      bytes.push(UNICODE_TO_WINANSI_EXTRA[code]);
    } else {
      bytes.push(0x3f); // '?' per i caratteri non mappati (fuori scope qui)
    }
  }
  return Buffer.from(bytes);
}

function escapeForPdfLiteral(bytes: Buffer): Buffer {
  const out: number[] = [];
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c); // \( \) \\
    out.push(b);
  }
  return Buffer.from(out);
}

/** Stringa PDF letterale `(...)`, con escaping e codifica WinAnsi. */
function pdfLiteral(text: string): Buffer {
  return Buffer.concat([
    Buffer.from('(', 'latin1'),
    escapeForPdfLiteral(toWinAnsiBytes(text)),
    Buffer.from(')', 'latin1'),
  ]);
}

function asciiLine(...parts: Array<string | Buffer>): Buffer {
  const bufs = parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p));
  const joined: Buffer[] = [];
  bufs.forEach((b, i) => {
    if (i > 0) joined.push(Buffer.from(' ', 'latin1'));
    joined.push(b);
  });
  joined.push(Buffer.from('\n', 'latin1'));
  return Buffer.concat(joined);
}

const PAGE_WIDTH = 960;
const PAGE_HEIGHT = 540;
const MARGIN = 48;
const CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN;

/** Approssimazione della larghezza media di un carattere Helvetica. */
function maxCharsFor(fontSize: number): number {
  return Math.max(10, Math.floor(CONTENT_WIDTH / (fontSize * 0.55)));
}

function wrapLine(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length > maxChars && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) lines.push(current);
  return lines;
}

function wrapParagraphs(text: string, maxChars: number): string[] {
  const sourceLines = text.length > 0 ? text.split('\n') : [];
  const out: string[] = [];
  for (const srcLine of sourceLines) {
    if (srcLine.trim().length === 0) continue;
    out.push(...wrapLine(srcLine, maxChars));
  }
  return out;
}

/** Riga di testo, oppure riga di tabella con le colonne allineate. */
type RigaPdf = string | { celle: string[]; testa: boolean };

function senzaMarcatura(riga: string): string {
  return riga.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^>\s?/, '').replace(/`([^`]+)`/g, '$1');
}

/**
 * Il corpo di una pagina: testo a capo, tabelle in colonne, e ciò che qui non
 * si disegna detto a parole (titolo dei disegni, luoghi della tela).
 */
function corpoPagina(slide: ParsedSlide, tutte: ParsedSlide[]): RigaPdf[] {
  const out: RigaPdf[] = [];
  const righe = slide.text.split('\n');
  for (let i = 0; i < righe.length; i += 1) {
    if (!righe[i].startsWith('|')) {
      out.push(...wrapParagraphs(senzaMarcatura(righe[i]), maxCharsFor(16)));
      continue;
    }
    let fine = i;
    while (fine < righe.length && righe[fine].startsWith('|')) fine += 1;
    const t = leggiTabella(righe.slice(i, fine).join('\n'));
    if (!t) out.push(...wrapParagraphs(righe[i], maxCharsFor(16)));
    else {
      out.push({ celle: t.intestazioni.map(senzaMarcatura), testa: true });
      out.push(...t.righe.map((r) => ({ celle: r.map(senzaMarcatura), testa: false })));
      i = fine - 1;
    }
  }
  for (const f of slide.vista?.figure ?? []) out.push(...wrapParagraphs(`[Disegno: ${f}]`, maxCharsFor(16)));
  const tela = slide.vista?.tela?.id;
  if (tela !== undefined) {
    tutte.filter((s) => s.vista?.luogo?.tela === tela).forEach((s, k) => out.push(`${k + 1}. ${s.title ?? ''}`));
  }
  return out;
}

function formatRomeTimestamp(date: Date): string {
  const formatter = new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome',
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  return formatter.format(date);
}

function buildPageContentStream(params: {
  title?: string;
  bodyLines: RigaPdf[];
  visibleWatermark: string;
  invisibleCode: string;
}): Buffer {
  const parts: Buffer[] = [];

  let cursorY = PAGE_HEIGHT - MARGIN - 40;

  if (params.title !== undefined) {
    parts.push(asciiLine('BT'));
    parts.push(asciiLine('/F2', '26', 'Tf'));
    parts.push(asciiLine(String(MARGIN), String(cursorY), 'Td'));
    const titleLines = wrapLine(params.title, maxCharsFor(26));
    parts.push(asciiLine('30', 'TL'));
    titleLines.forEach((line, idx) => {
      if (idx > 0) parts.push(asciiLine('T*'));
      parts.push(asciiLine(pdfLiteral(line), 'Tj'));
    });
    parts.push(asciiLine('ET'));
    cursorY -= 30 * titleLines.length + 30;
  }

  if (params.bodyLines.length > 0) {
    parts.push(asciiLine('BT'));
    parts.push(asciiLine('/F1', '16', 'Tf'));
    parts.push(asciiLine(String(MARGIN), String(cursorY), 'Td'));
    parts.push(asciiLine('22', 'TL'));
    params.bodyLines.forEach((line, idx) => {
      if (idx > 0) parts.push(asciiLine('T*'));
      if (typeof line === 'string') {
        parts.push(asciiLine(pdfLiteral(line), 'Tj'));
        return;
      }
      // Una cella per colonna, tutte alla stessa altezza; poi si torna al margine.
      const passo = Math.floor(CONTENT_WIDTH / line.celle.length);
      const massimo = Math.max(4, Math.floor(passo / (16 * 0.52)));
      if (line.testa) parts.push(asciiLine('/F2', '16', 'Tf'));
      line.celle.forEach((cella, c) => {
        if (c > 0) parts.push(asciiLine(String(passo), '0', 'Td'));
        parts.push(asciiLine(pdfLiteral(cella.length > massimo ? `${cella.slice(0, massimo - 1)}…` : cella), 'Tj'));
      });
      if (line.testa) parts.push(asciiLine('/F1', '16', 'Tf'));
      parts.push(asciiLine(String(-passo * (line.celle.length - 1)), '0', 'Td'));
    });
    parts.push(asciiLine('ET'));
  }

  // Marchio visibile: destinatario, data/ora Europe/Rome, codice breve.
  parts.push(asciiLine('BT'));
  parts.push(asciiLine('/F1', '9', 'Tf'));
  parts.push(asciiLine(String(MARGIN), String(MARGIN - 28), 'Td'));
  parts.push(asciiLine(pdfLiteral(params.visibleWatermark), 'Tj'));
  parts.push(asciiLine('ET'));

  // Marchio invisibile: modalità di resa 3 (testo trasparente, mai
  // disegnato), codice copia completo. Resettiamo a 0 Tr dopo, per igiene.
  parts.push(asciiLine('BT'));
  parts.push(asciiLine('/F1', '8', 'Tf'));
  parts.push(asciiLine('3', 'Tr'));
  parts.push(asciiLine(String(MARGIN), String(PAGE_HEIGHT - 20), 'Td'));
  parts.push(asciiLine(pdfLiteral(params.invisibleCode), 'Tj'));
  parts.push(asciiLine('0', 'Tr'));
  parts.push(asciiLine('ET'));

  return Buffer.concat(parts);
}

/** Costruisce il PDF marchiato: una pagina per slide, zero dipendenze. */
export function renderMarkedPdf(params: MarkedPdfParams): Buffer {
  const { presentation, recipientLabel, downloadedAt, mark } = params;
  const slides = presentation.slides.length > 0 ? presentation.slides : [{ index: 0, text: '', notes: [], title: undefined }];

  const visibleWatermark = `Per: ${recipientLabel} · ${formatRomeTimestamp(downloadedAt)} · Copia ${mark.shortCode}`;
  const invisibleCode = `differen-live:copia:${mark.fullCode}`;

  const objects: Buffer[] = []; // index 0 non usato, oggetti da 1 in poi
  const pageObjNums: number[] = [];

  // 1 Catalog, 2 Pages, 3 Font F1, 4 Font F2 — allocati dopo, calcoliamo
  // prima i content stream (coppia pagina+contenuto per slide, a partire
  // da oggetto 5).
  let nextObjNum = 5;
  const pageEntries: Array<{ pageNum: number; contentNum: number; content: Buffer }> = [];
  for (const slide of slides) {
    const bodyLines = corpoPagina(slide, slides);
    const content = buildPageContentStream({
      title: slide.title,
      bodyLines,
      visibleWatermark,
      invisibleCode,
    });
    const pageNum = nextObjNum;
    const contentNum = nextObjNum + 1;
    nextObjNum += 2;
    pageEntries.push({ pageNum, contentNum, content });
    pageObjNums.push(pageNum);
  }
  const infoNum = nextObjNum;
  const totalObjects = infoNum; // ultimo numero oggetto usato

  function setObj(num: number, body: Buffer): void {
    objects[num] = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`, 'latin1'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
  }

  setObj(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'));
  setObj(
    2,
    Buffer.from(
      `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`,
      'latin1',
    ),
  );
  setObj(3, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1'));
  setObj(
    4,
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1'),
  );

  for (const entry of pageEntries) {
    setObj(
      entry.pageNum,
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${entry.contentNum} 0 R >>`,
        'latin1',
      ),
    );
    setObj(
      entry.contentNum,
      Buffer.concat([
        Buffer.from(`<< /Length ${entry.content.length} >>\nstream\n`, 'latin1'),
        entry.content,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );
  }

  const creationDate = downloadedAt
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  setObj(
    infoNum,
    Buffer.concat([
      Buffer.from('<< ', 'latin1'),
      Buffer.from('/Title ', 'latin1'),
      pdfLiteral(presentation.title ?? 'Presentazione'),
      Buffer.from(' /Producer ', 'latin1'),
      pdfLiteral('differen live!'),
      Buffer.from(' /CreationDate ', 'latin1'),
      Buffer.from(`(D:${creationDate})`, 'latin1'),
      Buffer.from(' /DifferenLiveCopyCode ', 'latin1'),
      pdfLiteral(mark.fullCode),
      Buffer.from(' >>', 'latin1'),
    ]),
  );

  // Assemblaggio finale + xref.
  const header = Buffer.from('%PDF-1.4\n%âãÏÓ\n', 'latin1');
  const chunks: Buffer[] = [header];
  const offsets: number[] = new Array(totalObjects + 1).fill(0);
  let runningOffset = header.length;
  for (let n = 1; n <= totalObjects; n += 1) {
    offsets[n] = runningOffset;
    const obj = objects[n];
    if (!obj) throw new Error(`oggetto PDF ${n} mancante (bug interno del generatore)`);
    chunks.push(obj);
    runningOffset += obj.length;
  }

  const xrefOffset = runningOffset;
  const xrefLines: Buffer[] = [Buffer.from(`xref\n0 ${totalObjects + 1}\n`, 'latin1')];
  xrefLines.push(Buffer.from('0000000000 65535 f \n', 'latin1'));
  for (let n = 1; n <= totalObjects; n += 1) {
    xrefLines.push(Buffer.from(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`, 'latin1'));
  }
  chunks.push(Buffer.concat(xrefLines));

  chunks.push(
    Buffer.from(
      `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R /Info ${infoNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      'latin1',
    ),
  );

  return Buffer.concat(chunks);
}
