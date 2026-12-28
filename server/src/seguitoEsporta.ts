// Ciò che esce da «Seguito»: solo voci approvate, passando sempre da
// `documentoSeguito`. Formato descritto in SEGUITO.md.

import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SessioneSeguito, TipoVoce } from './seguitoStore.ts';

export const FORMATO_SEGUITO = 'differen-live/seguito';
export const VERSIONE_SEGUITO = 1;

export interface VoceEsportata {
  /** Stabile fra un'esportazione e l'altra: serve a non creare doppioni. */
  id: string;
  tipo: TipoVoce;
  testo: string;
  responsabile: string | null;
  /** AAAA-MM-GG */
  scadenza: string | null;
  slide: { numero: number; titolo: string | null } | null;
  quando: string;
  /** Solo per i sondaggi, altrimenti null. */
  opzioni: { testo: string; voti: number }[] | null;
}

export interface DocumentoSeguito {
  formato: typeof FORMATO_SEGUITO;
  versione: typeof VERSIONE_SEGUITO;
  esportato: string;
  presentazione: { id: string; titolo: string };
  sessione: { id: string; iniziata: string; chiusa: string | null };
  voci: VoceEsportata[];
}

/** Unico passaggio fra le voci salvate e l'esterno: campo per campo, e solo se approvate. */
export function documentoSeguito(presentazione: { id: string; titolo: string }, s: SessioneSeguito, ora: Date = new Date()): DocumentoSeguito {
  return {
    formato: FORMATO_SEGUITO,
    versione: VERSIONE_SEGUITO,
    esportato: ora.toISOString(),
    presentazione: { id: presentazione.id, titolo: presentazione.titolo },
    sessione: { id: s.id, iniziata: s.iniziata, chiusa: s.chiusa ?? null },
    voci: s.voci.filter((v) => v.stato === 'approvata').map((v) => ({
      id: v.id,
      tipo: v.tipo,
      testo: v.testo,
      responsabile: v.responsabile ?? null,
      scadenza: v.scadenza ?? null,
      slide: v.slide ? { numero: v.slide.numero, titolo: v.slide.titolo ?? null } : null,
      quando: v.quando,
      opzioni: v.opzioni?.map((o) => ({ testo: o.testo, voti: o.voti })) ?? null,
    })),
  };
}

/** AAAA-MM-GG sull'orologio del server: in UTC, un incontro serale può cadere nel giorno sbagliato. */
export const giornoLocale = (iso: string): string => new Date(iso).toLocaleDateString('sv-SE');

const TITOLI: [TipoVoce, string][] = [['decisione', 'Decisioni'], ['promessa', 'Promesse'], ['domanda', 'Domande aperte'], ['sondaggio', 'Sondaggi']];

/** Il testo può venire dal pubblico: niente formattazione, link o HTML attivi. */
const md = (t: string): string => t.replace(/[\\`*_{}[\]()<>#+!|~&]/g, '\\$&').replace(/^(\s*)(-|\d+\.)/, '$1\\$2').replace(/:\/\//g, '\\://').replace(/@/g, '\\@');

export function inMarkdown(d: DocumentoSeguito): string {
  const righe = [`# Seguito: ${md(d.presentazione.titolo)}`, '', `Sessione del ${giornoLocale(d.sessione.iniziata)}`];
  for (const [tipo, titolo] of TITOLI) {
    const voci = d.voci.filter((v) => v.tipo === tipo);
    if (voci.length === 0) continue;
    righe.push('', `## ${titolo}`, '');
    for (const v of voci) {
      const dettagli = [
        v.responsabile && `responsabile: ${md(v.responsabile)}`,
        v.scadenza && `entro: ${v.scadenza}`,
        v.slide && `slide ${v.slide.numero}${v.slide.titolo ? ` «${md(v.slide.titolo)}»` : ''}`,
      ].filter(Boolean).join('; ');
      righe.push(`- ${tipo === 'promessa' || tipo === 'domanda' ? '[ ] ' : ''}${md(v.testo)}${dettagli ? ` (${dettagli})` : ''}`);
      for (const o of v.opzioni ?? []) righe.push(`  - ${md(o.testo)}: ${o.voti}`);
    }
  }
  return `${righe.join('\n')}\n`;
}

/**
 * Un foglio di calcolo esegue le celle che iniziano così, anche dopo degli spazi: l'apostrofo le rende testo.
 * Vale anche dentro il testo dopo «;», «,» o tabulazione: Excel in italiano divide sul punto e virgola, e lì
 * comincerebbe una cella nuova.
 */
function cella(v: string | number): string {
  const t = String(v).replace(/([;,\t]\s*)(?=[=+\-@＝＋－＠])/g, "$1'");
  return `"${(/^[\s]*[=+\-@＝＋－＠]/.test(t) || /^[\t\r\n]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
}

/** Con BOM: senza, Excel legge male gli accenti. */
export function inCsv(d: DocumentoSeguito): string {
  const righe: (string | number)[][] = [['id', 'tipo', 'testo', 'responsabile', 'scadenza', 'slide', 'titolo_slide', 'quando', 'esito']];
  for (const v of d.voci) {
    righe.push([
      v.id, v.tipo, v.testo, v.responsabile ?? '', v.scadenza ?? '', v.slide?.numero ?? '', v.slide?.titolo ?? '', v.quando,
      (v.opzioni ?? []).map((o) => `${o.testo}: ${o.voti}`).join('; '),
    ]);
  }
  return `\uFEFF${righe.map((r) => r.map(cella).join(',')).join('\r\n')}\r\n`;
}

// --- Connettori ------------------------------------------------------------

/**
 * Porta le voci approvate in un altro strumento. Parte solo quando chi
 * presenta tocca «Consegna». La stessa sessione può arrivare più volte: gli
 * id delle voci non cambiano, quindi si aggiorna invece di duplicare.
 */
export interface ConnettoreSeguito {
  /** Mostrato sul pulsante: dice a chi presenta dove vanno i dati. */
  readonly nome: string;
  /** Un'eccezione vale «non consegnato»; il suo messaggio non arriva alla pagina. */
  consegna(documento: DocumentoSeguito, opzioni: { signal: AbortSignal }): Promise<void>;
}

/** Esempio: un file JSON per sessione in una cartella locale, sostituito a ogni consegna. */
export class ConnettoreFile implements ConnettoreSeguito {
  readonly nome = 'cartella sul server';
  private readonly cartella: string;

  constructor(cartella: string) {
    this.cartella = cartella;
  }

  async consegna(d: DocumentoSeguito): Promise<void> {
    mkdirSync(this.cartella, { recursive: true, mode: 0o700 });
    // L'id della sessione è un UUID scelto dal server: nessun nome di file viene da fuori.
    const file = join(this.cartella, `${d.sessione.id}.json`);
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(d, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  }
}
