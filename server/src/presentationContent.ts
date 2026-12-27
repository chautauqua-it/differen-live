// Lettura minima del formato Hype per il servizio (PDF marchiato e canale
// Live): titolo, testo e note di ogni slide. La resa grafica per le pagine
// Live («vista») viene invece dal parser a blocchi del client, vedi
// `loadParsedPresentation`; se quello rifiuta il file, resta questo testo.
//
// Stessi vincoli di correttezza del parser di client/src/hype/hype.ts,
// riprodotti qui in forma minima: una riga "---" dentro un blocco ```
// (incluso ```svg) non separa le slide; un commento <!-- --> dentro un
// blocco ``` non è una nota del relatore (il blocco viene mascherato
// PRIMA di cercare sia i separatori di slide sia i commenti).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { importHype } from '../../client/src/hype/hype.ts';
import { caricaMarchio, fileConfinato, fileMarchio, ID_MARCHIO_RE, type Marchio } from '../../client/src/brand/marchio.ts';
import type { Slide } from '../../client/src/schema/types.ts';
import { coloriEffettivi, type Colori } from '../../client/src/viewer/temi.ts';
import { NOME_MEDIA_RE, vistaSlide, type VistaSlide } from '../../client/src/viewer/vista.ts';

export interface ParsedSlide {
  /** Indice 0-based della slide nella presentazione. */
  index: number;
  title?: string;
  /** Testo semplice della slide (markdown non interpretato oltre righe/titolo/media). */
  text: string;
  /** Note del relatore: commenti <!-- --> che non iniziano con "differen-live:". */
  notes: string[];
  /** Resa grafica pubblica (HTML già pulito, senza note). */
  vista?: VistaSlide;
}

export interface ParsedPresentation {
  title?: string;
  slides: ParsedSlide[];
  colori?: Colori;
  marchio?: Marchio;
  /** Problemi che non impediscono di presentare, da riferire a chi avvia la sessione. */
  avvisi?: string[];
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
  /** Id di tutte le presentazioni, in ordine. */
  elenco?(): string[];
  /** Percorso reale di un media citato dalla presentazione, se c'è. */
  media?(presentationId: string, nome: string): string | undefined;
  /** Cartella di un pacchetto marchio, se c'è. */
  cartellaMarchio?(presentationId: string, marchioId: string): string | undefined;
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

/** Un id di presentazione è un nome, mai un percorso. */
const ID_PRESENTAZIONE_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,120}$/u;
const VIDEO_RE = /\.(mp4|m4v|mov|webm)$/i;
const MAX_MARKDOWN = 5_000_000;
const MAX_IMMAGINE = 30_000_000;
const MAX_VIDEO = 2_000_000_000;

/**
 * Sorgente su file, in due disposizioni: `<baseDir>/<id>.hype.md` con
 * `images/`, `videos/` e `marchi/` accanto (come `examples/`), oppure quella
 * di Hype, `<baseDir>/<id>/presentation.md` con le cartelle dentro `<id>/`.
 * Ogni file deve stare davvero nella sua cartella, link simbolici compresi.
 */
export class FilePresentationSource implements PresentationSource {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = baseDir;
  }

  elenco(): string[] {
    const nomi = readdirSync(this.baseDir, { withFileTypes: true }).map((v) => (v.isDirectory() ? v.name : v.name.endsWith('.hype.md') ? v.name.slice(0, -'.hype.md'.length) : ''));
    return [...new Set(nomi)].filter((id) => id !== '' && this.trova(id) !== undefined).sort((a, b) => a.localeCompare(b, 'it'));
  }

  private trova(presentationId: string): { file: string; cartella: string } | undefined {
    if (!ID_PRESENTAZIONE_RE.test(presentationId)) return undefined;
    const singolo = fileConfinato(this.baseDir, `${presentationId}.hype.md`, MAX_MARKDOWN);
    if (singolo) return { file: singolo, cartella: this.baseDir };
    const cartella = join(this.baseDir, presentationId);
    const file = fileConfinato(cartella, 'presentation.md', MAX_MARKDOWN);
    return file ? { file, cartella } : undefined;
  }

  load(presentationId: string): string | undefined {
    const trovato = this.trova(presentationId);
    return trovato && readFileSync(trovato.file, 'utf8');
  }

  media(presentationId: string, nome: string): string | undefined {
    const trovato = NOME_MEDIA_RE.test(nome) ? this.trova(presentationId) : undefined;
    if (!trovato) return undefined;
    const video = VIDEO_RE.test(nome);
    return fileConfinato(join(trovato.cartella, video ? 'videos' : 'images'), nome, video ? MAX_VIDEO : MAX_IMMAGINE);
  }

  cartellaMarchio(presentationId: string, marchioId: string): string | undefined {
    const trovato = ID_MARCHIO_RE.test(marchioId) ? this.trova(presentationId) : undefined;
    return trovato && join(trovato.cartella, 'marchi', marchioId);
  }
}

/** Vista di una slide di cui si conosce solo il testo (slide dal vivo, o file che il parser a blocchi rifiuta). */
export function vistaDaTesto(slide: { title?: string; text: string }, indice: number): VistaSlide {
  const blocks: Slide['blocks'] = [];
  if (slide.title !== undefined) blocks.push({ id: 't', type: 'title', text: slide.title, level: 2 });
  if (slide.text) blocks.push({ id: 'x', type: 'text', markdown: slide.text });
  return vistaSlide({ id: `s${indice}`, blocks }, indice);
}

/** Carica e parsa in un solo passo; undefined se la presentazione non esiste. */
export function loadParsedPresentation(
  source: PresentationSource,
  presentationId: string,
): ParsedPresentation | undefined {
  const markdown = source.load(presentationId);
  if (markdown === undefined) return undefined;
  const parsed = parsePresentationMarkdown(markdown);
  const avvisi: string[] = [];
  let marchio: Marchio | undefined;
  let colori = coloriEffettivi();
  try {
    const p = importHype(markdown, presentationId, parsed.title ?? '');
    const slides = p.slides.filter((s) => s.blocks.length > 0);
    if (slides.length !== parsed.slides.length) throw new Error('slide contate in modo diverso dai due lettori');
    slides.forEach((s, i) => {
      parsed.slides[i].vista = vistaSlide(s, i);
    });
    const dichiarato = slides.flatMap((s) => s.blocks).find((b) => b.type === 'direttiva' && b.nome === 'marchio');
    if (dichiarato?.type === 'direttiva') {
      const cartella = source.cartellaMarchio?.(presentationId, String(dichiarato.dati.id));
      try {
        if (!cartella) throw new Error(`Marchio "${String(dichiarato.dati.id)}" non disponibile.`);
        marchio = caricaMarchio(cartella);
      } catch (err) {
        avvisi.push(err instanceof Error ? err.message : String(err));
      }
    }
    colori = coloriEffettivi(p.frontMatter?.theme, p.frontMatter?.colors, marchio?.colori);
  } catch (err) {
    avvisi.push(`Resa solo testuale: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { ...parsed, colori, ...(marchio ? { marchio } : {}), ...(avvisi.length > 0 ? { avvisi } : {}) };
}

/** Percorso di un file del marchio, solo se il pacchetto lo cita. */
export function percorsoFileMarchio(source: PresentationSource, presentationId: string, marchio: Marchio, nome: string): string | undefined {
  if (!fileMarchio(marchio).includes(nome)) return undefined;
  const cartella = source.cartellaMarchio?.(presentationId, marchio.id);
  return cartella && fileConfinato(cartella, nome);
}
