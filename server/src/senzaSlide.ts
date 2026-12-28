// Incontri «senza slide»: chi parla ha appunti personali (testo libero,
// diviso in punti) invece di una presentazione. Si riusa tutta la macchina
// del canale Live: ogni punto diventa una "slide" con testo pubblico
// VUOTO e l'appunto nelle note — lo stesso canale che schermo e pubblico
// non vedono mai per costruzione (vedi THREAT-MODEL.md, "Schermi
// abbinati"; schermi.ts azzera sempre `slide.text`). Regia e vista lenti
// leggono il punto corrente da `notes`, come farebbero con le note di
// qualunque altra presentazione.
//
// I dati (titolo, punti, sondaggi preparati) si salvano come un file Hype
// Markdown dentro la cartella delle presentazioni già usata da «Una storia,
// molte versioni» (`cartellaPresentazioni`): così «avvia sala» riusa
// `avviaLive` senza nessuna modifica a live.ts/httpServer.ts. Una seconda
// cartella, a fianco, tiene la definizione originale (titolo + punti +
// sondaggi separati) per poterla riaprire e modificarla senza dover
// "rileggere" gli appunti dal Markdown generato.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const MAX_TITOLO_APPUNTI = 150;
export const MAX_PUNTI = 200;
export const MAX_LUNGHEZZA_PUNTO = 4000;
export const MAX_SONDAGGI_PREPARATI = 20;
export const MAX_OPZIONI_SONDAGGIO = 10;
export const MAX_LUNGHEZZA_SONDAGGIO = 300;
export const MAX_LUNGHEZZA_OPZIONE = 120;
export const MAX_INCONTRI_SENZA_SLIDE = 200;

export interface SondaggioPreparato {
  domanda: string;
  opzioni: string[];
}

export interface IncontroSenzaSlide {
  id: string;
  titolo: string;
  punti: string[];
  sondaggi: SondaggioPreparato[];
  /** Le domande del pubblico sono aperte fin dall'avvio della sala. */
  domandeAperteAllAvvio: boolean;
  creato: string;
  modificato: string;
}

export class RifiutoAppunti extends Error {}

/** Toglie i caratteri di controllo (spazi non ambigui compresi) riga per riga, mai gli «a capo» fra le righe. */
function senzaControllo(testo: string): string {
  return testo.split('\n').map((riga) => riga.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()).join('\n').trim();
}

function validaTesto(valore: unknown, campo: string, massimo: number, obbligatorio: boolean): string {
  const t = typeof valore === 'string' ? senzaControllo(valore) : '';
  if (obbligatorio && t.length === 0) throw new RifiutoAppunti(`scrivi ${campo}`);
  if (t.length > massimo) throw new RifiutoAppunti(`${campo}: al massimo ${massimo} caratteri`);
  return t;
}

/** Converte ciò che arriva dal modulo (JSON non fidato) in una definizione valida, o rifiuta con un messaggio chiaro. */
export function validaIncontro(dati: Record<string, unknown>): Pick<IncontroSenzaSlide, 'titolo' | 'punti' | 'sondaggi' | 'domandeAperteAllAvvio'> {
  const titolo = validaTesto(dati.titolo, 'il titolo', MAX_TITOLO_APPUNTI, true);
  const puntiGrezzi = Array.isArray(dati.punti) ? dati.punti : [];
  const punti = puntiGrezzi.map((p) => validaTesto(p, 'un punto degli appunti', MAX_LUNGHEZZA_PUNTO, false)).filter((p) => p.length > 0);
  if (punti.length === 0) throw new RifiutoAppunti('scrivi almeno un punto negli appunti');
  if (punti.length > MAX_PUNTI) throw new RifiutoAppunti(`al massimo ${MAX_PUNTI} punti`);
  const sondaggiGrezzi = Array.isArray(dati.sondaggi) ? dati.sondaggi : [];
  if (sondaggiGrezzi.length > MAX_SONDAGGI_PREPARATI) throw new RifiutoAppunti(`al massimo ${MAX_SONDAGGI_PREPARATI} sondaggi preparati`);
  const sondaggi: SondaggioPreparato[] = sondaggiGrezzi.map((s) => {
    const rec = s && typeof s === 'object' ? (s as Record<string, unknown>) : {};
    const domanda = validaTesto(rec.domanda, 'la domanda di un sondaggio', MAX_LUNGHEZZA_SONDAGGIO, true);
    const opzioniGrezze = Array.isArray(rec.opzioni) ? rec.opzioni : [];
    const opzioni = opzioniGrezze.map((o) => validaTesto(o, 'un\'opzione del sondaggio', MAX_LUNGHEZZA_OPZIONE, false)).filter((o) => o.length > 0);
    if (opzioni.length < 2) throw new RifiutoAppunti(`il sondaggio «${domanda}» ha bisogno di almeno due opzioni`);
    if (opzioni.length > MAX_OPZIONI_SONDAGGIO) throw new RifiutoAppunti(`il sondaggio «${domanda}»: al massimo ${MAX_OPZIONI_SONDAGGIO} opzioni`);
    return { domanda, opzioni };
  });
  return { titolo, punti, sondaggi, domandeAperteAllAvvio: dati.domandeAperteAllAvvio === true };
}

/** Riga Hype Markdown: un'escaping minimo perché l'appunto non rompa il commento che lo porta. */
function noteSicure(testo: string): string {
  return testo.replace(/-->/g, '— >').replace(/\r\n/g, '\n');
}

/**
 * Markdown Hype equivalente: un front-matter col titolo, poi una slide per
 * punto con testo pubblico vuoto e l'appunto come unico commento (nota). Un
 * sondaggio preparato si dichiara come direttiva, letta solo dalla regia
 * (vedi gestioneApi.ts): qui basta che il parser normale lo ignori, ed è
 * così perché non è né testo né commento riconosciuto come nota ordinaria.
 */
export function markdownDiIncontro(def: Pick<IncontroSenzaSlide, 'titolo' | 'punti'>): string {
  const slides = def.punti.map((p) => p.split('\n').map((riga) => `<!-- ${noteSicure(riga)} -->`).join('\n'));
  return `---\ntitle: "${def.titolo.replace(/"/g, '\\"')}"\n---\n\n${slides.join('\n\n---\n\n')}\n`;
}

const ID_RE = /^[a-f0-9]{16}$/;

/** Appunti e definizione originale, sulla stessa cartella delle presentazioni (`cartellaPresentazioni`). */
export class ArchivioAppunti {
  private readonly cartella: string;

  constructor(cartellaPresentazioni: string) {
    this.cartella = cartellaPresentazioni;
    mkdirSync(join(this.cartella, '.appunti'), { recursive: true });
  }

  private percorsoDef(id: string): string {
    return join(this.cartella, '.appunti', `${id}.json`);
  }

  private percorsoMarkdown(id: string): string {
    return join(this.cartella, `${id}.hype.md`);
  }

  /** Vero se questa presentazione è nata da «senza slide» (ha la definizione originale accanto). */
  eAppunti(id: string): boolean {
    return ID_RE.test(id) && existsSync(this.percorsoDef(id));
  }

  elenco(): IncontroSenzaSlide[] {
    if (!existsSync(join(this.cartella, '.appunti'))) return [];
    return readdirSync(join(this.cartella, '.appunti'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.leggi(f.slice(0, -'.json'.length)))
      .filter((d): d is IncontroSenzaSlide => d !== undefined)
      .sort((a, b) => b.modificato.localeCompare(a.modificato));
  }

  leggi(id: string): IncontroSenzaSlide | undefined {
    if (!this.eAppunti(id)) return undefined;
    try {
      return JSON.parse(readFileSync(this.percorsoDef(id), 'utf8')) as IncontroSenzaSlide;
    } catch {
      return undefined;
    }
  }

  private scriviAtomico(percorso: string, contenuto: string, mode = 0o600): void {
    const tmp = `${percorso}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, contenuto, { encoding: 'utf8', mode, flag: 'wx' });
    renameSync(tmp, percorso);
  }

  /** Crea (senza `id`) o modifica (con `id`, che deve già esistere come appunti) un incontro; scrive sempre anche il Markdown. */
  salva(dati: Record<string, unknown>, id?: string): IncontroSenzaSlide {
    if (id !== undefined && !this.eAppunti(id)) throw new RifiutoAppunti('questo incontro non esiste più');
    if (id === undefined && this.elenco().length >= MAX_INCONTRI_SENZA_SLIDE) throw new RifiutoAppunti('troppi incontri senza slide salvati: eliminane uno');
    const validato = validaIncontro(dati);
    const ora = new Date().toISOString();
    const esistente = id ? this.leggi(id) : undefined;
    const finale: IncontroSenzaSlide = { id: id ?? randomBytes(8).toString('hex'), ...validato, creato: esistente?.creato ?? ora, modificato: ora };
    this.scriviAtomico(this.percorsoDef(finale.id), JSON.stringify(finale, null, 1));
    this.scriviAtomico(this.percorsoMarkdown(finale.id), markdownDiIncontro(finale), 0o644);
    return finale;
  }

  /** Toglie sia la definizione sia il Markdown: non lascia una presentazione "orfana" nella cartella. */
  elimina(id: string): boolean {
    if (!this.eAppunti(id)) return false;
    rmSync(this.percorsoDef(id), { force: true });
    rmSync(this.percorsoMarkdown(id), { force: true });
    return true;
  }
}
