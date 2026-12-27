// Lettura minima del formato Hype per il servizio (PDF marchiato e canale
// Live). Deliberatamente NON importa da client/ (pacchetto separato, MIT,
// disaccoppiato dal pacchetto client):
// qui basta estrarre titolo, testo e note di ogni slide, non l'intero
// modello a blocchi. La resa grafica fedele resta a Hype (hype export) sul
// lato Omarchy — vedi README "Cosa manca".
//
// Stessi vincoli di correttezza del parser di client/src/hype/hype.ts,
// riprodotti qui in forma minima: una riga "---" dentro un blocco ```
// (incluso ```svg) non separa le slide; un commento <!-- --> dentro un
// blocco ``` non è una nota del relatore (il blocco viene mascherato
// PRIMA di cercare sia i separatori di slide sia i commenti).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ParsedSlide {
  /** Indice 0-based della slide nella presentazione. */
  index: number;
  title?: string;
  /** Testo semplice della slide (markdown non interpretato oltre righe/titolo/media). */
  text: string;
  /** Note del relatore: commenti <!-- --> che non iniziano con "differen-live:". */
  notes: string[];
}

export interface ParsedPresentation {
  title?: string;
  slides: ParsedSlide[];
}

const FENCE_OPEN_RE = /^```/;
const FENCE_CLOSE_RE = /^```\s*$/;
const COMMENT_RE = /<!--([\s\S]*?)-->/g;
const HEADING_RE = /^#{1,3}\s+(.*)$/;
const MEDIA_RE = /^!\[[^\]]*\]\([^)]+\)$/;
const EXT_PREFIX = 'differen-live:';
const FENCE_PLACEHOLDER = '\u0000FENCE\u0000';
const SLIDE_SEPARATOR_RE = /\n\n---\n\n/;

/**
 * Sostituisce ogni blocco ``` ... ``` (incluso ```svg) con una riga
 * segnaposto a riga singola, nella stessa posizione. Protegge il loro
 * contenuto sia dallo split delle slide su "---" sia dall'estrazione dei
 * commenti nascosti.
 */
function maskFences(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (FENCE_OPEN_RE.test(lines[i].trim())) {
      let j = i + 1;
      while (j < lines.length && !FENCE_CLOSE_RE.test(lines[j].trim())) j += 1;
      out.push(FENCE_PLACEHOLDER);
      i = j < lines.length ? j + 1 : lines.length;
      continue;
    }
    out.push(lines[i]);
    i += 1;
  }
  return out.join('\n');
}

function extractFrontMatterTitle(markdown: string): { title?: string; rest: string } {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { rest: markdown };
  const titleMatch = match[1].match(/^title:\s*"?([^"\n]*)"?\s*$/m);
  return { title: titleMatch?.[1]?.trim(), rest: markdown.slice(match[0].length) };
}

function parseSlide(rawChunk: string, index: number): ParsedSlide {
  const notes: string[] = [];
  let withoutComments = '';
  let lastIndex = 0;
  COMMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMMENT_RE.exec(rawChunk)) !== null) {
    withoutComments += rawChunk.slice(lastIndex, m.index);
    const noteText = m[1].trim();
    if (noteText.length > 0 && !noteText.startsWith(EXT_PREFIX)) {
      notes.push(noteText);
    }
    lastIndex = COMMENT_RE.lastIndex;
  }
  withoutComments += rawChunk.slice(lastIndex);

  let title: string | undefined;
  const bodyLines: string[] = [];
  for (const line of withoutComments.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (trimmed === FENCE_PLACEHOLDER) continue;
    if (MEDIA_RE.test(trimmed)) continue;
    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch && title === undefined) {
      title = headingMatch[1].trim();
      continue;
    }
    bodyLines.push(trimmed);
  }

  return { index, title, text: bodyLines.join('\n'), notes };
}

/** Converte il Markdown Hype di una presentazione in titolo + slide semplici. */
export function parsePresentationMarkdown(markdown: string): ParsedPresentation {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  const { title: frontMatterTitle, rest } = extractFrontMatterTitle(normalized);
  const masked = maskFences(rest.trim());
  const chunks = masked
    .split(SLIDE_SEPARATOR_RE)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  const effectiveChunks = chunks.length > 0 ? chunks : [masked];
  const slides = effectiveChunks.map((chunk, idx) => parseSlide(chunk, idx));
  const title = frontMatterTitle ?? slides[0]?.title;
  return { title, slides };
}

/** Sorgente del Markdown Hype di una presentazione, dato il suo id. */
export interface PresentationSource {
  load(presentationId: string): string | undefined;
}

/** Sorgente in memoria: comoda per i test, nessun I/O. */
export class InMemoryPresentationSource implements PresentationSource {
  private readonly markdownById: Map<string, string>;

  constructor(entries: Record<string, string> | Map<string, string> = {}) {
    this.markdownById = entries instanceof Map ? entries : new Map(Object.entries(entries));
  }

  load(presentationId: string): string | undefined {
    return this.markdownById.get(presentationId);
  }

  set(presentationId: string, markdown: string): void {
    this.markdownById.set(presentationId, markdown);
  }
}

/**
 * Sorgente su file: un file `<baseDir>/<presentationId>.hype.md` per
 * presentazione, stessa convenzione di `examples/*.hype.md`.
 */
export class FilePresentationSource implements PresentationSource {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = baseDir;
  }

  load(presentationId: string): string | undefined {
    const path = join(this.baseDir, `${presentationId}.hype.md`);
    if (!existsSync(path)) return undefined;
    return readFileSync(path, 'utf8');
  }
}

/** Carica e parsa in un solo passo; undefined se la presentazione non esiste. */
export function loadParsedPresentation(
  source: PresentationSource,
  presentationId: string,
): ParsedPresentation | undefined {
  const markdown = source.load(presentationId);
  if (markdown === undefined) return undefined;
  return parsePresentationMarkdown(markdown);
}
