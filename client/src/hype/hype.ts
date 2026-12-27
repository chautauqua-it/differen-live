// Import/export del formato Markdown "Hype" (omacom/hype, MIT).
//
// Verificato il 26/12/2026 contro il README ufficiale
// (raw.githubusercontent.com/omacom/hype/master/README.md), dopo una prima
// versione basata solo sulla descrizione:
// - Slide separate da una riga "---" con una riga vuota prima e dopo.
// - Note del relatore: commenti HTML nascosti <!-- ... --> (confermato:
//   "speaker notes written as `<!-- comments -->`" nella sezione Presenter
//   View del README).
// - Media (immagine, video, gif/webp animate): sintassi nativa
//   `![opzioni](file)`. Tra le quadre NON c'è testo alternativo ma opzioni
//   di layout separate da spazi (fit, span, loop, muted, autoplay=false,
//   background=..., position=..., size=N%); l'export le riscrive identiche
//   (stessi token, stesso ordine). Una slide ammette un solo media: Hype lo
//   dichiara esplicitamente ("Each slide supports one image or video").
// - Blocchi ```lang (codice con syntax highlighting) e ```svg (disegno
//   vettoriale che prende il posto del media della slide, con colori tema
//   `var(--accent)` ecc.): preservati intatti, comprese eventuali righe
//   "---" al loro interno, che NON vanno interpretate come separatori di
//   slide.
// - Tabelle in sintassi pipe GitHub: non richiedono un blocco dedicato,
//   restano intatte dentro il testo del blocco 'text' in cui compaiono
//   (nessuna riga di tabella viene mai scambiata per intestazione, media o
//   fence, quindi il parser esistente non le tocca).
// - Estensione nostra "differen-live:<tipo> {json}" in un commento HTML:
//   resta riservata a ciò che Hype non ha (dato vivo, sondaggio, e le
//   direttive descritte in FORMATO.md: widget, tela, marchio).
//   Video non è più un'estensione: ha sintassi nativa (vedi sopra).
//
// Compatibilità completa con Hype resta da validare con `hype check` su
// una macchina Omarchy reale (vedi README.md "Cosa manca").

import type { Block, FrontMatter, MediaKind, Presentation, Slide } from '../schema/types.ts';
import { FORMAT_VERSION } from '../schema/types.ts';

/** Errore di import: slide non valida per un vincolo del formato Hype. */
export class HypeImportError extends Error {}

const SLIDE_SEPARATOR = /\r?\n\r?\n---\r?\n\r?\n/;
const EXT_PREFIX = 'differen-live:';
const COMMENT_RE = /<!--([\s\S]*?)-->/g;
const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const MEDIA_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;
const FENCE_OPEN_RE = /^```(\S*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const FENCE_PLACEHOLDER_RE = /^\u0000FENCE_(\d+)\u0000$/;

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v']);

function inferMediaKind(url: string): MediaKind {
  const ext = url.split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS.has(ext) ? 'video' : 'image';
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

interface FenceInfo {
  lang: string;
  content: string;
}

interface ParsedFrontMatter {
  title?: string;
  theme?: string;
  font?: string;
  colors?: Record<string, string>;
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"');
  }
  return value;
}

/**
 * Front matter Hype: blocco `---\n chiave: valore \n---` solo all'inizio
 * del file (nessuna riga vuota prima). Formato YAML minimale, piatto,
 * solo `chiave: valore` (niente liste/annidamenti): basta per title,
 * theme, font, color_* (verificato in `hype help format`).
 */
function parseFrontMatter(text: string): { frontMatter: ParsedFrontMatter | null; rest: string } {
  const lines = text.split('\n');
  if (lines[0] !== '---') return { frontMatter: null, rest: text };

  let closeIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '---') {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) return { frontMatter: null, rest: text };

  const fm: ParsedFrontMatter = {};
  const colors: Record<string, string> = {};
  for (const line of lines.slice(1, closeIdx)) {
    const sepIdx = line.indexOf(':');
    if (sepIdx === -1) continue;
    const key = line.slice(0, sepIdx).trim();
    const value = unquoteYamlScalar(line.slice(sepIdx + 1));
    if (key === 'title') fm.title = value;
    else if (key === 'theme') fm.theme = value;
    else if (key === 'font') fm.font = value;
    else if (key.startsWith('color_')) colors[key.slice('color_'.length)] = value;
  }
  if (Object.keys(colors).length > 0) fm.colors = colors;

  let restLines = lines.slice(closeIdx + 1);
  if (restLines[0] === '') restLines = restLines.slice(1);
  return { frontMatter: fm, rest: restLines.join('\n') };
}

function quoteYamlScalar(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

/** Ricostruisce il blocco front matter: title sempre presente e tra
 * virgolette; theme/color_* senza virgolette (identificatori/hex); font
 * tra virgolette (può contenere spazi, come "JetBrains Mono"). */
function buildFrontMatterBlock(title: string, frontMatter?: FrontMatter): string {
  const lines: string[] = ['---', `title: ${quoteYamlScalar(title)}`];
  if (frontMatter?.theme) lines.push(`theme: ${frontMatter.theme}`);
  if (frontMatter?.font) lines.push(`font: ${quoteYamlScalar(frontMatter.font)}`);
  if (frontMatter?.colors) {
    for (const [key, value] of Object.entries(frontMatter.colors)) {
      lines.push(`color_${key}: ${value}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

/**
 * Sostituisce ogni fence ```lang ... ``` (incluso ```svg) con un token
 * opaco a riga singola, nella stessa posizione. Questo protegge il loro
 * contenuto sia dallo split delle slide su "---" sia dall'estrazione dei
 * commenti nascosti: un "---" o un "<!-- -->" dentro un fence restano testo
 * letterale, mai interpretati come struttura del documento.
 */
function extractFences(markdown: string): { text: string; fences: Map<string, FenceInfo> } {
  const lines = markdown.split('\n');
  const fences = new Map<string, FenceInfo>();
  const outLines: string[] = [];
  let i = 0;
  let fenceIndex = 0;

  while (i < lines.length) {
    const openMatch = lines[i].match(FENCE_OPEN_RE);
    if (openMatch) {
      const lang = openMatch[1] ?? '';
      const contentLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (FENCE_CLOSE_RE.test(lines[j])) {
          closed = true;
          break;
        }
        contentLines.push(lines[j]);
        j += 1;
      }
      if (!closed) {
        // Fence mai chiuso: lo lasciamo come testo normale invece di
        // inghiottire il resto del documento.
        outLines.push(lines[i]);
        i += 1;
        continue;
      }
      const placeholder = `\u0000FENCE_${fenceIndex}\u0000`;
      fences.set(placeholder, { lang, content: contentLines.join('\n') });
      fenceIndex += 1;
      outLines.push(placeholder);
      i = j + 1;
      continue;
    }
    outLines.push(lines[i]);
    i += 1;
  }

  return { text: outLines.join('\n'), fences };
}

/** Normalizza un commento di estensione "differen-live:tipo {json}"; null se non è un'estensione. */
function parseExtensionComment(raw: string): Block | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(EXT_PREFIX)) return null;
  const rest = trimmed.slice(EXT_PREFIX.length).trim();
  const m = rest.match(/^(\S+)\s*([\s\S]*)$/);
  const nome = m?.[1] ?? '';
  const jsonPart = m?.[2] ?? '';
  let payload: unknown;
  try {
    payload = jsonPart === '' ? {} : JSON.parse(jsonPart);
  } catch {
    payload = undefined;
  }
  // Mai una nota del relatore: un'estensione rotta si conserva com'è e si segnala.
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { id: nextId('direttiva'), type: 'direttiva', nome, dati: {}, grezzo: rest };
  }
  if (nome === 'live-data' || nome === 'poll') {
    return { ...payload, id: nextId(nome), type: nome } as Block;
  }
  return { id: nextId('direttiva'), type: 'direttiva', nome, dati: payload as Record<string, unknown> };
}

/** JSON per un commento HTML: nessun ">" letterale, quindi nessuna chiusura anticipata. */
function jsonPerCommento(value: unknown): string {
  return JSON.stringify(value).replace(/>/g, '\\u003e');
}

/** Divide il testo di una slide in segmenti: testo normale vs commenti. */
function splitCommentsAndText(
  slideMarkdown: string,
): Array<{ kind: 'text'; value: string } | { kind: 'comment'; value: string }> {
  const segments: Array<{ kind: 'text' | 'comment'; value: string }> = [];
  let lastIndex = 0;
  COMMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = COMMENT_RE.exec(slideMarkdown)) !== null) {
    if (m.index > lastIndex) {
      segments.push({ kind: 'text', value: slideMarkdown.slice(lastIndex, m.index) });
    }
    segments.push({ kind: 'comment', value: m[1] });
    lastIndex = COMMENT_RE.lastIndex;
  }
  if (lastIndex < slideMarkdown.length) {
    segments.push({ kind: 'text', value: slideMarkdown.slice(lastIndex) });
  }
  return segments;
}

/**
 * Il placement (`position=`/`size=`) non è combinabile con `fit`, `span`,
 * `background=` o `overlay=` (`hype help format`: "Placement
 * is for images only and cannot be combined with fit, span, background,
 * or overlay"). Lancia HypeImportError se la combinazione non è valida.
 */
function validateMediaOptions(options: string[], slideIndex: number): void {
  const hasPlacement = options.some((o) => o.startsWith('position=') || o.startsWith('size='));
  if (!hasPlacement) return;
  const conflicting = options.filter(
    (o) => o === 'fit' || o === 'span' || o.startsWith('background=') || o.startsWith('overlay='),
  );
  if (conflicting.length > 0) {
    throw new HypeImportError(
      `slide ${slideIndex + 1}: il placement (position/size) non è combinabile con ${conflicting.join(', ')}`,
    );
  }
}

function parseTextSegmentToBlocks(
  text: string,
  fences: Map<string, FenceInfo>,
  slideIndex: number,
): Block[] {
  const blocks: Block[] = [];
  const lines = text.split(/\r?\n/);
  let textBuffer: string[] = [];

  function flushText() {
    const joined = textBuffer.join('\n').trim();
    if (joined.length > 0) {
      blocks.push({ id: nextId('text'), type: 'text', markdown: joined });
    }
    textBuffer = [];
  }

  for (const line of lines) {
    const trimmedLine = line.trim();
    const fenceMatch = trimmedLine.match(FENCE_PLACEHOLDER_RE);
    const headingMatch = line.match(HEADING_RE);
    const mediaMatch = line.match(MEDIA_RE);

    if (fenceMatch) {
      flushText();
      const fence = fences.get(trimmedLine);
      if (!fence) {
        throw new HypeImportError(`placeholder di fence non risolto: ${trimmedLine}`);
      }
      if (fence.lang === 'svg') {
        blocks.push({ id: nextId('svg'), type: 'svg', markup: fence.content });
      } else {
        blocks.push({ id: nextId('code'), type: 'code', lang: fence.lang, code: fence.content });
      }
    } else if (headingMatch) {
      flushText();
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({ id: nextId('title'), type: 'title', text: headingMatch[2].trim(), level });
    } else if (mediaMatch) {
      flushText();
      const optionsRaw = mediaMatch[1].trim();
      const options = optionsRaw.length > 0 ? optionsRaw.split(/\s+/) : [];
      const url = mediaMatch[2];
      validateMediaOptions(options, slideIndex);
      blocks.push({ id: nextId('media'), type: 'media', kind: inferMediaKind(url), url, options });
    } else if (line.trim() === '') {
      if (textBuffer.length > 0) flushText();
    } else {
      textBuffer.push(line);
    }
  }
  flushText();
  return blocks;
}

/** Converte il Markdown Hype di una presentazione in formato a blocchi. */
export function importHype(markdown: string, id: string, title: string): Presentation {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  const { frontMatter, rest } = parseFrontMatter(normalized);
  const bodyText = frontMatter ? rest.trim() : normalized;
  const { text: withPlaceholders, fences } = extractFences(bodyText);
  const slideChunks = withPlaceholders.length > 0 ? withPlaceholders.split(SLIDE_SEPARATOR) : [];

  const slides: Slide[] = slideChunks.map((chunk, idx) => {
    const segments = splitCommentsAndText(chunk);
    const blocks: Block[] = [];
    let mediaCount = 0;

    for (const seg of segments) {
      if (seg.kind === 'text') {
        const parsed = parseTextSegmentToBlocks(seg.value, fences, idx);
        for (const b of parsed) {
          if (b.type === 'media') mediaCount += 1;
          blocks.push(b);
        }
      } else {
        const ext = parseExtensionComment(seg.value);
        if (ext) {
          blocks.push(ext);
        } else {
          const noteText = seg.value.trim();
          if (noteText.length > 0) {
            blocks.push({ id: nextId('notes'), type: 'speaker-notes', markdown: noteText });
          }
        }
      }
    }

    if (mediaCount > 1) {
      throw new HypeImportError(
        `slide ${idx + 1}: più di un media per slide non è supportato da Hype (trovati ${mediaCount})`,
      );
    }

    return { id: nextId(`slide-${idx}`), blocks };
  });

  const now = new Date().toISOString();
  const resolvedTitle = frontMatter?.title ?? title;
  const resultFrontMatter: FrontMatter | undefined =
    frontMatter && (frontMatter.theme || frontMatter.font || frontMatter.colors)
      ? { theme: frontMatter.theme, font: frontMatter.font, colors: frontMatter.colors }
      : undefined;

  return {
    formatVersion: FORMAT_VERSION,
    id,
    title: resolvedTitle,
    createdAt: now,
    updatedAt: now,
    slides,
    ...(resultFrontMatter ? { frontMatter: resultFrontMatter } : {}),
  };
}

function blockToHypeMarkdown(block: Block, _i = 0, tutti: Block[] = []): string {
  // Un file già esportato e riletto ha il testo di riserva come blocco a sé: non si scrive due volte.
  const giaVisibile = (testo: string) => tutti.some((b) => b.type === 'text' && b.markdown.trim() === testo);
  switch (block.type) {
    case 'title':
      return `${'#'.repeat(block.level ?? 1)} ${block.text}`;
    case 'text':
      return block.markdown;
    case 'media': {
      const optsPart = block.options.length > 0 ? block.options.join(' ') : '';
      return `![${optsPart}](${block.url})`;
    }
    case 'code':
      return `\`\`\`${block.lang}\n${block.code}\n\`\`\``;
    case 'svg':
      return `\`\`\`svg\n${block.markup}\n\`\`\``;
    case 'live-data': {
      const { id: _id, type: _type, ...payload } = block;
      // Testo di riserva VISIBILE: in Hype puro (che non conosce questa
      // estensione) la slide non deve restare vuota (ESITO 26/12, punto 3).
      const visible = block.fallbackValue ? `**${block.fallbackValue}**` : `_dato vivo: ${block.source}_`;
      return `${giaVisibile(visible) ? '' : `${visible}\n\n`}<!-- ${EXT_PREFIX}live-data ${jsonPerCommento(payload)} -->`;
    }
    case 'poll': {
      const { id: _id, type: _type, ...payload } = block;
      const optionsList = block.options.map((o) => `- ${o}`).join('\n');
      const visible = `**${block.question}**\n\n${optionsList}`;
      return `${giaVisibile(`**${block.question}**`) ? '' : `${visible}\n\n`}<!-- ${EXT_PREFIX}poll ${jsonPerCommento(payload)} -->`;
    }
    case 'direttiva':
      return `<!-- ${EXT_PREFIX}${block.grezzo ?? `${block.nome} ${jsonPerCommento(block.dati)}`} -->`;
    case 'speaker-notes':
      return `<!-- ${block.markdown} -->`;
    default: {
      const exhaustive: never = block;
      throw new Error(`Tipo di blocco sconosciuto: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/**
 * Converte una presentazione in formato a blocchi nel Markdown Hype.
 * Scrive sempre il front matter (almeno `title`): un file senza title
 * fa vedere a Hype "presentation" come titolo (ESITO 26/12, punto 2).
 */
export function exportHype(presentation: Presentation): string {
  const slideTexts = presentation.slides.map((slide) =>
    slide.blocks.map(blockToHypeMarkdown).join('\n\n'),
  );
  const body = slideTexts.join('\n\n---\n\n');
  const frontMatterBlock = buildFrontMatterBlock(presentation.title, presentation.frontMatter);
  return `${frontMatterBlock}\n\n${body}`;
}
