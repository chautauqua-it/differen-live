// Mossa: abbinamento degli elementi fra due slide consecutive (per il volo
// FLIP) e LCS fra righe di codice (per far scivolare le righe comuni). Tutte
// funzioni pure, provabili in node senza DOM: il palco (palco.js) applica lo
// stesso ordine di priorità sul DOM vero.

export interface ElementoMossa {
  /** Indice nel documento: decide l'ordine quando c'è ambiguità. */ 
  indice: number;
  src?: string;
  testo?: string;
  id?: string;
  codice?: string;
}

export interface Abbinamento {
  da: number;
  a: number;
  chiave: 'src' | 'testo' | 'id' | 'codice';
}

/** Spazi e maiuscole non contano per l'abbinamento del testo. */
export function normalizzaTesto(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Toglie il prefisso che vista.ts mette agli id dentro gli SVG (es. "s3-foo" -> "foo"). */
export function spogliaPrefisso(id: string, prefisso?: string): string {
  if (prefisso && id.startsWith(prefisso)) return id.slice(prefisso.length);
  return id.replace(/^s\d+-/, '');
}

/**
 * Abbina gli elementi della slide precedente a quelli della nuova, nell'ordine di
 * priorità del formato: stesso media, stesso testo normalizzato, stesso id originale,
 * stessa riga di codice. Ogni elemento si usa una volta sola; ad ambiguità vince
 * l'ordine nel documento (il primo libero, in entrambe le liste).
 */
export function abbinaMossa(prima: ElementoMossa[], dopo: ElementoMossa[]): Abbinamento[] {
  const usatiPrima = new Set<number>();
  const usatiDopo = new Set<number>();
  const risultato: Abbinamento[] = [];

  const chiavi: Array<{ nome: Abbinamento['chiave']; leggi: (e: ElementoMossa) => string | undefined }> = [
    { nome: 'src', leggi: (e) => e.src },
    { nome: 'testo', leggi: (e) => (e.testo !== undefined ? normalizzaTesto(e.testo) : undefined) },
    { nome: 'id', leggi: (e) => e.id },
    { nome: 'codice', leggi: (e) => e.codice },
  ];

  for (const { nome, leggi } of chiavi) {
    // Raggruppa gli elementi liberi di "prima" per valore di chiave, in ordine di documento.
    const gruppi = new Map<string, number[]>();
    for (const e of prima) {
      if (usatiPrima.has(e.indice)) continue;
      const v = leggi(e);
      if (v === undefined || v === '') continue;
      const g = gruppi.get(v) ?? [];
      g.push(e.indice);
      gruppi.set(v, g);
    }
    const indicePrima = new Map(prima.map((e) => [e.indice, e]));
    for (const e of dopo) {
      if (usatiDopo.has(e.indice)) continue;
      const v = leggi(e);
      if (v === undefined || v === '') continue;
      const candidati = gruppi.get(v);
      if (!candidati || candidati.length === 0) continue;
      const daIndice = candidati.shift() as number;
      if (!indicePrima.has(daIndice)) continue;
      usatiPrima.add(daIndice);
      usatiDopo.add(e.indice);
      risultato.push({ da: daIndice, a: e.indice, chiave: nome });
    }
  }
  return risultato.sort((a, b) => a.a - b.a);
}

export type OperazioneRiga = { tipo: 'uguale' | 'rimossa' | 'aggiunta'; riga: string };

/** Oltre, l'LCS costerebbe troppo: niente volo riga per riga, si tratta tutto come nuovo. */
const TETTO_LCS = 400;

/**
 * LCS fra le righe di due blocchi di codice: quali righe restano (scivolano al loro
 * posto), quali spariscono, quali compaiono. Confronto esatto, carattere per carattere.
 */
export function lcsRighe(prima: string[], dopo: string[]): OperazioneRiga[] {
  const n = prima.length;
  const m = dopo.length;
  if (n * m > TETTO_LCS * TETTO_LCS || n > TETTO_LCS || m > TETTO_LCS) {
    return [
      ...prima.map((riga): OperazioneRiga => ({ tipo: 'rimossa', riga })),
      ...dopo.map((riga): OperazioneRiga => ({ tipo: 'aggiunta', riga })),
    ];
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = prima[i] === dopo[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: OperazioneRiga[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (prima[i] === dopo[j]) {
      out.push({ tipo: 'uguale', riga: prima[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ tipo: 'rimossa', riga: prima[i] });
      i++;
    } else {
      out.push({ tipo: 'aggiunta', riga: dopo[j] });
      j++;
    }
  }
  while (i < n) out.push({ tipo: 'rimossa', riga: prima[i++] });
  while (j < m) out.push({ tipo: 'aggiunta', riga: dopo[j++] });
  return out;
}

/** Numero massimo di passi per `righe`: oltre, il rilievo in controllaDirettive. */
export const MAX_PASSI_RIGHE = 20;

/** "1-3,5" -> [1,2,3,5]; undefined se la stringa non è una lista di righe valida. */
function leggiRangeRighe(s: string): number[] | undefined {
  if (typeof s !== 'string' || !/^\s*\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*\s*$/.test(s)) return undefined;
  const out: number[] = [];
  for (const pezzo of s.split(',')) {
    const m = pezzo.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) return undefined;
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    if (a < 1 || b < a) return undefined;
    for (let r = a; r <= b; r++) out.push(r);
  }
  return [...new Set(out)];
}

/**
 * Legge `{"passi": ["1-3", "5", "7-9,12"]}`: un array di righe per passo.
 * `undefined` se il JSON è rotto, la lista non è un array di stringhe valide, ci sono
 * più di MAX_PASSI_RIGHE passi, o una riga è fuori dal codice (richiede `numRighe`).
 */
export function leggiPassiRighe(passi: unknown, numRighe: number): number[][] | undefined {
  if (!Array.isArray(passi) || passi.length === 0 || passi.length > MAX_PASSI_RIGHE) return undefined;
  const out: number[][] = [];
  for (const voce of passi) {
    const righe = typeof voce === 'string' ? leggiRangeRighe(voce) : undefined;
    if (!righe || righe.some((r) => r > numRighe)) return undefined;
    out.push(righe);
  }
  return out;
}
