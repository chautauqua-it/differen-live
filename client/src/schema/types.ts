// Formato a blocchi di "differen live!" — fase 1.
// Gli agenti modificano blocchi, non HTML libero (vedi PROGETTO.md).
// Niente enum/namespace: solo tipi erasable, per restare eseguibile con il
// type-stripping nativo di Node senza passo di build.

export const FORMAT_VERSION = '0.1.0';

export type BlockType =
  | 'title'
  | 'text'
  | 'media'
  | 'code'
  | 'svg'
  | 'live-data'
  | 'poll'
  | 'direttiva'
  | 'speaker-notes';

export interface BaseBlock {
  id: string;
  type: BlockType;
}

export interface TitleBlock extends BaseBlock {
  type: 'title';
  text: string;
  level?: 1 | 2 | 3;
}

export interface TextBlock extends BaseBlock {
  type: 'text';
  markdown: string;
}

export type MediaKind = 'image' | 'video';

/**
 * Media nativo di Hype: `![opzioni](file)`. Tra le parentesi quadre NON
 * c'è testo alternativo ma opzioni di layout separate da spazi (fit, span,
 * loop, muted, autoplay=false, background=#hex|blur|auto, overlay=0..1,
 * poster=file [solo video], position=..., size=N%). `options` conserva i
 * token grezzi così come scritti, per un export identico (verificato
 * contro `hype help format` (specifica ufficiale, hype 0.7.1),
 * 26/12/2026). Immagini, video, gif e webp animate condividono questo
 * stesso blocco; `kind` è dedotto dall'estensione del file solo a scopo
 * informativo. Hype ammette un solo media per slide (vedi `importHype`) e
 * non ammette `position`/`size` insieme a `fit`/`span`/`background`/
 * `overlay` sullo stesso media (vedi `validateMediaOptions` in hype.ts).
 */
export interface MediaBlock extends BaseBlock {
  type: 'media';
  kind: MediaKind;
  url: string;
  options: string[];
}

/** Blocco di codice ```lang — preservato intatto, incluse righe "---". */
export interface CodeBlock extends BaseBlock {
  type: 'code';
  lang: string; // stringa vuota se il fence non specifica un linguaggio
  code: string;
}

/**
 * Blocco ```svg: prende il posto del media della slide, resta vettoriale.
 * Il markup può usare `var(--accent)` ecc. (colori del tema Hype) e viene
 * preservato senza modifiche.
 */
export interface SvgBlock extends BaseBlock {
  type: 'svg';
  markup: string;
}

/**
 * Dato vivo: il server lo ricalcola a ogni apertura del link; l'esportazione
 * in PDF "congela" lastFetchedAt/fallbackValue come fotografia immutabile
 * (vedi PROGETTO.md, "Dati vivi con data di lettura").
 */
export interface LiveDataBlock extends BaseBlock {
  type: 'live-data';
  source: string;
  query?: string;
  lastFetchedAt?: string; // ISO 8601, assente finché non è stato risolto
  fallbackValue?: string;
}

export interface PollBlock extends BaseBlock {
  type: 'poll';
  question: string;
  options: string[];
}

export interface SpeakerNotesBlock extends BaseBlock {
  type: 'speaker-notes';
  markdown: string;
}

/**
 * Direttiva di differen live! (vedi FORMATO.md): un commento che Hype
 * nasconde e che vale per il blocco seguente. `grezzo` è presente solo se il
 * JSON non si legge: si riesporta identico e il Verificatore lo segnala.
 */
export interface DirettivaBlock extends BaseBlock {
  type: 'direttiva';
  nome: string;
  dati: Record<string, unknown>;
  grezzo?: string;
}

export type Block =
  | TitleBlock
  | TextBlock
  | MediaBlock
  | CodeBlock
  | SvgBlock
  | LiveDataBlock
  | PollBlock
  | DirettivaBlock
  | SpeakerNotesBlock;

export interface Slide {
  id: string;
  blocks: Block[];
}

/**
 * Front matter Hype (YAML semplice, solo chiave: valore, all'inizio del
 * file). `colors` usa le chiavi SENZA il prefisso "color_" (es. `accent`
 * per `color_accent`). Verificato contro `hype help format`.
 */
export interface FrontMatter {
  theme?: string;
  font?: string;
  colors?: Record<string, string>;
}

export interface Presentation {
  formatVersion: typeof FORMAT_VERSION;
  id: string;
  title: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  slides: Slide[];
  frontMatter?: FrontMatter;
}

export function createEmptyPresentation(id: string, title: string): Presentation {
  const now = new Date().toISOString();
  return {
    formatVersion: FORMAT_VERSION,
    id,
    title,
    createdAt: now,
    updatedAt: now,
    slides: [],
  };
}
