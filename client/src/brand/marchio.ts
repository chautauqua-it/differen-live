// Pacchetto marchio: lettura e controllo di `marchio.json` (vedi FORMATO.md).
// Un pacchetto con contrasti insufficienti o file fuori dalla cartella non si
// carica: meglio un errore subito che una sala che non legge.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

import { CHIAVI_COLORE, COLORE_RE, contrasto, type Colori } from '../viewer/temi.ts';
import type { Layout } from '../viewer/vista.ts';

export const FORMATO_MARCHIO = 'differen-live/marchio@1';
export const ID_MARCHIO_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const LAYOUT: Layout[] = ['copertina', 'testo', 'figura', 'immagine', 'dati', 'codice', 'citazione', 'tela'];
const FILE_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\.(svg|png|webp|jpg|woff2|ttf|otf)$/;
const POSIZIONI_LOGO = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'nessuna'];
const MAX_FILE = 5_000_000;

export interface Carattere {
  famiglia: string;
  ripieghi: string[];
  licenza: string;
  file?: string;
  /** File per i pesi da 600 in su; con un carattere variabile, lo stesso di `file`. */
  grassetto?: string;
}

export interface Logo {
  file: string;
  uso: 'chiaro' | 'scuro';
  rispetto: number;
  larghezzaMinima: number;
}

export interface Marchio {
  formato: string;
  id: string;
  nome: string;
  colori: Colori;
  caratteri: { titoli: Carattere; testo: Carattere; codice: Carattere };
  loghi: Logo[];
  posizioneLogo: string;
  tono: { indicazioni: string[]; evitare: string[]; esclamativi: boolean };
  layout: Layout[];
  limiti: { titolo: number; parole: number; righe: number };
  piePagina: { testo: string; numero: boolean };
}

export class MarchioError extends Error {}

const oggetto = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const testi = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

/** Legge e controlla un `marchio.json` già in memoria. Lancia MarchioError con tutti i problemi trovati. */
export function leggiMarchio(raw: unknown): Marchio {
  const r = oggetto(raw);
  const errori: string[] = [];
  if (r.formato !== FORMATO_MARCHIO) errori.push(`"formato" deve essere "${FORMATO_MARCHIO}"`);
  const id = typeof r.id === 'string' ? r.id : '';
  if (!ID_MARCHIO_RE.test(id)) errori.push('"id" deve avere solo minuscole, cifre e trattini');
  const nome = typeof r.nome === 'string' && r.nome.trim() ? r.nome.trim() : id;

  const colori: Colori = {};
  for (const [k, v] of Object.entries(oggetto(r.colori))) {
    if (!(CHIAVI_COLORE as readonly string[]).includes(k)) errori.push(`colore sconosciuto: "${k}"`);
    else if (typeof v !== 'string' || !COLORE_RE.test(v)) errori.push(`il colore "${k}" deve essere #rrggbb`);
    else colori[k] = v.toLowerCase();
  }
  for (const k of ['background', 'foreground', 'accent', 'dark_foreground']) if (!colori[k]) errori.push(`manca il colore "${k}"`);
  if (colori.background) {
    for (const [k, minimo] of [['foreground', 4.5], ['dark_foreground', 4.5], ['accent', 3]] as const) {
      if (!colori[k]) continue;
      const c = contrasto(colori[k], colori.background);
      if (c < minimo) errori.push(`contrasto di "${k}" sul fondo ${c.toFixed(1)}:1, servono almeno ${minimo}:1`);
    }
  }

  const file = (v: unknown, dove: string): string | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === 'string' && FILE_RE.test(v)) return v;
    errori.push(`${dove}: "file" deve essere il nome di un file della cartella, senza percorsi`);
    return undefined;
  };
  const c = oggetto(r.caratteri);
  const carattere = (chiave: string): Carattere => {
    const x = oggetto(c[chiave]);
    const famiglia = typeof x.famiglia === 'string' ? x.famiglia.trim() : '';
    if (!/^[\p{L}\p{N} _-]{1,60}$/u.test(famiglia)) errori.push(`carattere "${chiave}": manca una "famiglia" valida`);
    if (typeof x.licenza !== 'string' || !x.licenza.trim()) errori.push(`carattere "${chiave}": manca la "licenza"`);
    const ripieghi = testi(x.ripieghi);
    if (ripieghi.length === 0) errori.push(`carattere "${chiave}": serve almeno un ripiego`);
    if (ripieghi.some((f) => !/^[\p{L}\p{N} _-]{1,60}$/u.test(f))) errori.push(`carattere "${chiave}": ripiego non valido`);
    const f = file(x.file, `carattere "${chiave}"`);
    const g = file(x.grassetto, `carattere "${chiave}", grassetto`);
    for (const n of [f, g]) if (n && !/\.(woff2|ttf|otf)$/.test(n)) errori.push(`carattere "${chiave}": il file deve essere woff2, ttf o otf`);
    return { famiglia, ripieghi, licenza: String(x.licenza ?? ''), ...(f ? { file: f } : {}), ...(g ? { grassetto: g } : {}) };
  };
  const caratteri = { titoli: carattere('titoli'), testo: carattere('testo'), codice: carattere('codice') };

  const loghi: Logo[] = [];
  for (const [i, l] of (Array.isArray(r.loghi) ? r.loghi : []).entries()) {
    const x = oggetto(l);
    const f = file(x.file, `logo ${i + 1}`);
    if (!f || !/\.(svg|png|webp|jpg)$/.test(f)) {
      errori.push(`logo ${i + 1}: serve un file immagine`);
      continue;
    }
    if (x.uso !== 'chiaro' && x.uso !== 'scuro') errori.push(`logo ${i + 1}: "uso" deve essere "chiaro" o "scuro"`);
    loghi.push({
      file: f,
      uso: x.uso === 'chiaro' ? 'chiaro' : 'scuro',
      rispetto: typeof x.rispetto === 'number' && x.rispetto >= 0 ? x.rispetto : 0.5,
      larghezzaMinima: typeof x.larghezzaMinima === 'number' && x.larghezzaMinima > 0 && x.larghezzaMinima <= 50 ? x.larghezzaMinima : 8,
    });
  }
  const posizioneLogo = typeof r.posizioneLogo === 'string' ? r.posizioneLogo : loghi.length > 0 ? 'top-right' : 'nessuna';
  if (!POSIZIONI_LOGO.includes(posizioneLogo)) errori.push(`"posizioneLogo" deve essere una di: ${POSIZIONI_LOGO.join(', ')}`);

  const tono = oggetto(r.tono);
  const layout = r.layout === undefined ? LAYOUT : testi(r.layout);
  for (const l of layout) if (!(LAYOUT as string[]).includes(l)) errori.push(`layout sconosciuto: "${l}"`);
  const lim = oggetto(r.limiti);
  const limite = (k: string, base: number): number => {
    if (lim[k] === undefined) return base;
    if (Number.isInteger(lim[k]) && (lim[k] as number) > 0) return lim[k] as number;
    errori.push(`limite "${k}": serve un intero positivo`);
    return base;
  };
  const limiti = { titolo: limite('titolo', 60), parole: limite('parole', 55), righe: limite('righe', 5) };
  const pie = oggetto(r.piePagina);

  if (errori.length > 0) throw new MarchioError(`Pacchetto marchio non valido: ${errori.join('; ')}.`);
  return {
    formato: FORMATO_MARCHIO, id, nome, colori, caratteri, loghi, posizioneLogo,
    tono: { indicazioni: testi(tono.indicazioni), evitare: testi(tono.evitare), esclamativi: tono.esclamativi === true },
    layout: layout as Layout[],
    limiti,
    piePagina: { testo: typeof pie.testo === 'string' ? pie.testo.trim() : '', numero: pie.numero !== false },
  };
}

/** Percorso reale di un file dentro `cartella`; undefined se manca, esce dalla cartella (anche via link) o è troppo grande. */
export function fileConfinato(cartella: string, nome: string, massimo = MAX_FILE): string | undefined {
  if (nome === '' || nome.startsWith('.') || /[\\/\0]/.test(nome) || !existsSync(cartella)) return undefined;
  const percorso = join(cartella, nome);
  if (!existsSync(percorso)) return undefined;
  const base = realpathSync(cartella);
  const vero = realpathSync(percorso);
  if (!vero.startsWith(base + sep)) return undefined;
  const s = statSync(vero);
  return s.isFile() && s.size <= massimo ? vero : undefined;
}

/** File citati dal pacchetto: gli unici che il servizio può consegnare. */
export function fileMarchio(m: Marchio): string[] {
  return [...m.loghi.map((l) => l.file), ...Object.values(m.caratteri).flatMap((c) => [c.file, c.grassetto].filter((f): f is string => f !== undefined))];
}

/** Carica un pacchetto da una cartella, controllando che i file citati ci siano davvero. */
export function caricaMarchio(cartella: string): Marchio {
  const json = fileConfinato(cartella, 'marchio.json', 100_000);
  if (!json) throw new MarchioError('Pacchetto marchio non valido: marchio.json non trovato nella cartella.');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(json, 'utf8'));
  } catch {
    throw new MarchioError('Pacchetto marchio non valido: marchio.json non è JSON.');
  }
  const m = leggiMarchio(raw);
  const mancanti = fileMarchio(m).filter((f) => !fileConfinato(cartella, f));
  if (mancanti.length > 0) throw new MarchioError(`Pacchetto marchio non valido: file mancanti o non ammessi: ${mancanti.join(', ')}.`);
  return m;
}

/** Il logo giusto per il fondo del marchio. */
export function logoPerFondo(m: Marchio): Logo | undefined {
  const scuro = contrasto(m.colori.background, '#ffffff') >= contrasto(m.colori.background, '#000000');
  return m.loghi.find((l) => (l.uso === 'scuro') === scuro);
}
