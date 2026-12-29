// Schermi di sala abbinati con un codice: anche di terzi, senza login. Logica
// pura, indipendente dal trasporto (HTTP e cookie in schermiApi.ts).
//
// Uno schermo nasce con un segreto suo, che da solo vale solo per mostrare il
// proprio codice. Chi ha la regia lo lega alla SUA sala scrivendo il codice:
// da quel momento il segreto dà la sola visualizzazione di quella sala. Alla
// fine (sala chiusa, regia revocata o scaduta, scollegamento) il segreto muore.
//
// Ciò che arriva allo schermo si costruisce qui campo per campo: note, token,
// domande e slide successive non hanno modo di entrarci.

import { SENZA_MANO, type MessaggioMano, type StatoMano } from './mano.ts';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { SenzaPubblica } from './senzaSlideSala.ts';
import type { StatoSpecchioSchermo } from './specchio.ts';
import type { AspettoPubblico, CommandResult, ImmagineScelta, LivePollSnapshot, LiveSession, LiveSlideView, TelaPubblica } from './live.ts';

/** Consonanti maiuscole: niente O/0, I/1 e niente parole per caso; sul telefono non serve cambiare tastiera. */
export const ALFABETO_CODICE = 'BCDFGHJKLMNPQRSTVWXZ';
export const LUNGHEZZA_CODICE = 6; // 20^6 = 64 milioni
export const DURATA_CODICE_MS = 5 * 60 * 1000;
/** Codici sbagliati ammessi a una sala in una finestra; quelli giusti non contano. */
export const MAX_CODICI_SBAGLIATI = 10;
export const FINESTRA_CODICI_MS = 10 * 60 * 1000;
export const MAX_SCHERMI_IN_ATTESA = 200;
export const MAX_IN_ATTESA_PER_IP = 20;
export const MAX_SCHERMI_PER_SALA = 20;
/** Uno schermo in attesa che non è più collegato libera il posto dopo questo tempo: basta per una ricarica. */
export const ATTESA_SENZA_COLLEGAMENTO_MS = 60 * 1000;
export const MAX_NOME_SCHERMO = 40;
export const MAX_MINUTI_TIMER = 600;
/** Per quanto lo schermo mostra la propria parola, dopo l'abbinamento o con «Riconosci». */
export const DURATA_PAROLA_MS = 8000;

const PAROLE = ('Faro Nave Lupo Rosa Pino Luna Sole Vela Onda Gufo Riva Orso Fiore Ponte Torre Stella Cervo Drago Falco Gatto Isola Limone Monte Neve ' +
  'Olivo Panda Quercia Radio Sasso Tigre Uva Volpe Zebra Abete Barca Campana Delfino Elica Fungo Giglio Lago Mela Nido Oca Piuma Rana Treno Zaino').split(' ');

export type Modo = 'segui' | 'nero' | 'slide' | 'immagine' | 'qr' | 'timer';

/** Una slide come la vede la sala: nessuna nota, nessuna domanda, niente su ciò che viene dopo. */
export interface Scena {
  currentIndex: number;
  totalSlides: number;
  slide: LiveSlideView;
  passo: number;
  aspetto: AspettoPubblico;
  tela?: TelaPubblica;
  poll?: LivePollSnapshot;
  /** Il pubblico può fare domande: lo schermo mostra il QR. */
  domandeAperte: boolean;
  /** Incontro senza slide: che cosa è in onda, al posto della slide. */
  senza?: SenzaPubblica;
}

type Contenuto =
  | { mostra: 'scena'; scena: Scena }
  | { mostra: 'nero' }
  | { mostra: 'immagine'; file: string }
  | { mostra: 'qr'; aspetto: AspettoPubblico }
  | { mostra: 'timer'; restaSecondi: number; aspetto: AspettoPubblico };

/** Qualcosa che copre per un po' lo schermo (la «Demo», specchio.ts): ciò che c'era sotto resta intatto e poi ritorna. */
export interface Sovrapposto {
  perSchermo(schermo: Schermo): StatoSpecchioSchermo;
  togli(schermo: Schermo): void;
}

export type StatoSchermo =
  | { fase: 'attesa'; codice: string; parola: string }
  | ({ fase: 'sala'; id: string; parola?: string; fermo?: true } & Contenuto)
  | { fase: 'sala'; id: string; parola?: string; mostra: 'specchio'; specchio: StatoSpecchioSchermo }
  | { fase: 'fine' };

export interface SchermoPerRegia {
  id: string;
  nome: string;
  parola: string;
  collegato: boolean;
  modo: Modo;
  bloccato: boolean;
  /** Che cosa mostra, in breve: numero di slide, nome dell'immagine, minuti. */
  dettaglio?: string;
  /** Sta mostrando la «Demo», sopra a tutto il resto. */
  demo?: true;
}

const impronta = (segreto: string): string => createHash('sha256').update(segreto).digest('hex');

function nuovoCodice(): string {
  return Array.from({ length: LUNGHEZZA_CODICE }, () => ALFABETO_CODICE[randomInt(ALFABETO_CODICE.length)]).join('');
}

/** «ktr-wxm» e «KTR WXM» sono lo stesso codice. */
export function normalizzaCodice(testo: unknown): string {
  return typeof testo === 'string' ? testo.slice(0, 40).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

interface Sala {
  session: LiveSession;
  schermi: Map<string, Schermo>;
  scadenza: NodeJS.Timeout;
}

/** Uno schermo. Emette 'change' quando ciò che deve mostrare può essere cambiato. */
export class Schermo extends EventEmitter {
  /** Identifica lo schermo per la regia e nei suoi indirizzi: non è un segreto. */
  readonly id = randomBytes(6).toString('hex');
  readonly improntaSegreto: string;
  readonly ip: string;
  parola = PAROLE[randomInt(PAROLE.length)];
  nome = '';
  codice = '';
  sala?: Sala;
  finito = false;
  modo: Modo = 'segui';
  scelta?: { scena: Scena; media: string[] } | { file: string };
  fineTimer = 0;
  fermo?: Contenuto;
  sovrapposto?: Sovrapposto;
  dettaglio?: string;
  /** Collegamenti aperti e ultimo segno di vita. */
  collegamenti = 0;
  vistoIl = Date.now();
  orologio?: NodeJS.Timeout;
  private parolaFino = 0;

  constructor(improntaSegreto: string, ip: string) {
    super();
    this.improntaSegreto = improntaSegreto;
    this.ip = ip;
  }

  mostraParola(): void {
    this.parolaFino = Date.now() + DURATA_PAROLA_MS;
    setTimeout(() => this.emit('change'), DURATA_PAROLA_MS + 50).unref();
    this.emit('change');
  }

  contenuto(): Contenuto {
    if (this.fermo) return this.fermo;
    const session = this.sala!.session;
    if (this.modo === 'nero') return { mostra: 'nero' };
    if (this.modo === 'slide' && this.scelta && 'scena' in this.scelta) return { mostra: 'scena', scena: this.scelta.scena };
    if (this.modo === 'immagine' && this.scelta && 'file' in this.scelta) return { mostra: 'immagine', file: this.scelta.file };
    const { currentIndex, totalSlides, slide, passo, aspetto, tela, poll, domande, senza } = session.viewerSnapshot();
    if (this.modo === 'qr') return { mostra: 'qr', aspetto };
    if (this.modo === 'timer') return { mostra: 'timer', restaSecondi: Math.max(0, Math.ceil((this.fineTimer - Date.now()) / 1000)), aspetto };
    return {
      mostra: 'scena',
      scena: { currentIndex, totalSlides, slide: { ...slide, text: '' }, passo, aspetto, ...(tela ? { tela } : {}), ...(poll ? { poll } : {}), domandeAperte: domande.aperte, ...(senza ? { senza } : {}) },
    };
  }

  /** La mano di chi presenta si vede solo dove si vede la slide in corso. */
  private segueLaMano(): boolean {
    return !!this.sala && !this.finito && this.modo === 'segui' && !this.fermo && !this.sovrapposto && !this.sala.session.senza;
  }

  rev(): string {
    return this.segueLaMano() ? this.sala!.session.mano.rev() : SENZA_MANO;
  }

  statoMano(): StatoMano {
    return this.segueLaMano() ? this.sala!.session.mano.stato() : { tratti: [], sipario: null };
  }

  passaMano(m?: MessaggioMano): void {
    if (this.segueLaMano()) this.emit('mano', m);
  }

  stato(): StatoSchermo {
    if (this.finito) return { fase: 'fine' };
    if (!this.sala) return { fase: 'attesa', codice: this.codice, parola: this.parola };
    const parola = Date.now() < this.parolaFino ? { parola: this.parola } : {};
    if (this.sovrapposto) return { fase: 'sala', id: this.id, ...parola, mostra: 'specchio', specchio: this.sovrapposto.perSchermo(this) };
    return {
      fase: 'sala',
      id: this.id,
      ...parola,
      ...(this.fermo ? { fermo: true as const } : {}),
      ...this.contenuto(),
    };
  }

  /** Solo i media già mostrati in sala e quelli che il relatore ha scelto per questo schermo. */
  puoVedereMedia(nome: string): boolean {
    if (!this.sala) return false;
    if (this.sala.session.puoVedereMedia(nome, false)) return true;
    if (!this.scelta) return false;
    return 'file' in this.scelta ? this.scelta.file === nome : this.scelta.media.includes(nome);
  }
}

export interface ComandoSchermi {
  azione?: unknown;
  /** Uno schermo, oppure 'tutti'. */
  id?: unknown;
  codice?: unknown;
  nome?: unknown;
  modo?: unknown;
  /** Per 'slide': numero 1-based. */
  numero?: unknown;
  /** Per 'immagine'. */
  file?: unknown;
  /** Per 'timer'. */
  minuti?: unknown;
}

export type EsitoSchermi = { ok: true; abbinato?: { id: string; parola: string } } | { ok: false; message: string; troppi?: true };

const MODI: readonly string[] = ['segui', 'nero', 'slide', 'immagine', 'qr', 'timer'];

export interface OpzioniSchermi {
  durataCodiceMs?: number;
  attesaSenzaCollegamentoMs?: number;
  /** Oltre questo silenzio uno schermo risulta «perso», anche se il collegamento sembra aperto. */
  silenzioMs?: number;
}

export class GestoreSchermi {
  private readonly perSegreto = new Map<string, Schermo>();
  private readonly perCodice = new Map<string, Schermo>();
  private readonly sale = new Map<LiveSession, Sala>();
  private readonly errori = new Map<string, { quanti: number; da: number }>();
  private readonly opzioni: Required<OpzioniSchermi>;

  constructor(opzioni: OpzioniSchermi = {}) {
    this.opzioni = {
      durataCodiceMs: opzioni.durataCodiceMs ?? DURATA_CODICE_MS,
      attesaSenzaCollegamentoMs: opzioni.attesaSenzaCollegamentoMs ?? ATTESA_SENZA_COLLEGAMENTO_MS,
      silenzioMs: opzioni.silenzioMs ?? 25_000,
    };
  }

  /** Un nuovo schermo in attesa e il suo segreto, che esiste solo qui e nel cookie. Undefined = troppi in attesa. */
  nuovo(ip: string): { schermo: Schermo; segreto: string } | undefined {
    const inAttesa = [...this.perCodice.values()];
    if (inAttesa.length >= MAX_SCHERMI_IN_ATTESA || inAttesa.filter((s) => s.ip === ip).length >= MAX_IN_ATTESA_PER_IP) return undefined;
    const segreto = randomBytes(32).toString('base64url');
    const schermo = new Schermo(impronta(segreto), ip);
    this.perSegreto.set(schermo.improntaSegreto, schermo);
    this.assegnaCodice(schermo);
    this.controllaAttesa(schermo);
    return { schermo, segreto };
  }

  daSegreto(segreto: string | undefined): Schermo | undefined {
    return segreto ? this.perSegreto.get(impronta(segreto)) : undefined;
  }

  /** Un collegamento aperto; la funzione resa lo chiude. */
  collega(schermo: Schermo): () => void {
    schermo.collegamenti += 1;
    schermo.vistoIl = Date.now();
    return () => {
      schermo.collegamenti -= 1;
      if (!schermo.sala) this.controllaAttesa(schermo);
    };
  }

  private controllaAttesa(schermo: Schermo): void {
    setTimeout(() => {
      const fermoDa = Date.now() - schermo.vistoIl;
      if (schermo.finito || schermo.sala || schermo.collegamenti > 0) return;
      if (fermoDa < this.opzioni.attesaSenzaCollegamentoMs) this.controllaAttesa(schermo);
      else this.termina(schermo);
    }, this.opzioni.attesaSenzaCollegamentoMs).unref();
  }

  private assegnaCodice(schermo: Schermo): void {
    this.togliCodice(schermo);
    do schermo.codice = nuovoCodice(); while (this.perCodice.has(schermo.codice));
    this.perCodice.set(schermo.codice, schermo);
    schermo.orologio = setTimeout(() => {
      this.assegnaCodice(schermo);
      schermo.emit('change');
    }, this.opzioni.durataCodiceMs);
    schermo.orologio.unref();
  }

  private togliCodice(schermo: Schermo): void {
    clearTimeout(schermo.orologio);
    this.perCodice.delete(schermo.codice);
    schermo.codice = '';
  }

  /** Il segreto non vale più; chi è collegato riceve 'fine' e torna al codice. */
  private termina(schermo: Schermo): void {
    if (schermo.finito) return;
    schermo.sovrapposto?.togli(schermo);
    this.togliCodice(schermo);
    this.perSegreto.delete(schermo.improntaSegreto);
    schermo.sala?.schermi.delete(schermo.id);
    schermo.sala = undefined;
    schermo.fermo = undefined;
    schermo.scelta = undefined;
    schermo.finito = true;
    schermo.emit('change');
  }

  private salaDi(session: LiveSession): Sala {
    const gia = this.sale.get(session);
    if (gia) return gia;
    const chiudi = () => {
      clearTimeout(sala.scadenza);
      session.off('change', aggiorna);
      session.mano.off('mano', passa);
      session.off('fine', chiudi);
      this.sale.delete(session);
      for (const s of [...sala.schermi.values()]) this.termina(s);
    };
    const aggiorna = () => {
      for (const s of sala.schermi.values()) if (s.modo === 'segui' && !s.fermo) s.emit('change');
    };
    const passa = (m?: MessaggioMano) => {
      for (const s of sala.schermi.values()) s.passaMano(m);
    };
    // Scaduta la regia nessuno potrebbe più comandare lo schermo di un altro: si libera.
    const scadenza = setTimeout(chiudi, Math.min(2 ** 31 - 1, Math.max(0, session.regiaTokenExpiresAt.getTime() - Date.now())));
    scadenza.unref();
    const sala: Sala = { session, schermi: new Map(), scadenza };
    session.on('change', aggiorna);
    session.mano.on('mano', passa);
    session.on('fine', chiudi);
    this.sale.set(session, sala);
    return sala;
  }

  /** Chi chiama ha già verificato che la richiesta venga dalla regia di `session`. */
  abbina(session: LiveSession, testo: unknown): EsitoSchermi {
    const ora = Date.now();
    // Per presentazione e non per sala: riaprirla non regala altri tentativi.
    let errori = this.errori.get(session.presentationId);
    if (!errori || ora - errori.da >= FINESTRA_CODICI_MS) errori = { quanti: 0, da: ora };
    if (errori.quanti >= MAX_CODICI_SBAGLIATI) {
      const minuti = Math.ceil((FINESTRA_CODICI_MS - (ora - errori.da)) / 60_000);
      return { ok: false, troppi: true, message: `Troppi codici sbagliati: riprova fra ${minuti} ${minuti === 1 ? 'minuto' : 'minuti'}.` };
    }
    const schermo = this.perCodice.get(normalizzaCodice(testo));
    if (!schermo) {
      errori.quanti += 1;
      this.errori.set(session.presentationId, errori);
      return { ok: false, message: 'Codice sbagliato o scaduto: guarda quello che c’è ora sullo schermo.' };
    }
    const sala = this.salaDi(session);
    if (sala.schermi.size >= MAX_SCHERMI_PER_SALA) return { ok: false, message: `Al massimo ${MAX_SCHERMI_PER_SALA} schermi per sala: scollegane uno.` };
    this.togliCodice(schermo);
    // La stessa parola sui due lati, diversa da quelle già in questa sala.
    const usate = new Set([...sala.schermi.values()].map((s) => s.parola));
    const parola = schermo.parola;
    for (let n = 2; usate.has(schermo.parola); n += 1) schermo.parola = `${parola} ${n}`;
    schermo.nome = schermo.parola;
    schermo.sala = sala;
    sala.schermi.set(schermo.id, schermo);
    schermo.mostraParola();
    return { ok: true, abbinato: { id: schermo.id, parola: schermo.parola } };
  }

  schermoDi(session: LiveSession, id: unknown): Schermo | undefined {
    return typeof id === 'string' ? this.sale.get(session)?.schermi.get(id) : undefined;
  }

  elenco(session: LiveSession): SchermoPerRegia[] {
    return [...(this.sale.get(session)?.schermi.values() ?? [])].map((s) => ({
      id: s.id,
      nome: s.nome,
      parola: s.parola,
      collegato: s.collegamenti > 0 && Date.now() - s.vistoIl < this.opzioni.silenzioMs,
      modo: s.modo,
      bloccato: s.fermo !== undefined,
      ...(s.dettaglio ? { dettaglio: s.dettaglio } : {}),
      ...(s.sovrapposto ? { demo: true as const } : {}),
    }));
  }

  comanda(session: LiveSession, c: ComandoSchermi): EsitoSchermi {
    if (c.azione === 'abbina') return this.abbina(session, c.codice);
    const sala = this.sale.get(session);
    const uno = typeof c.id === 'string' ? sala?.schermi.get(c.id) : undefined;
    const schermi = c.id === 'tutti' ? [...(sala?.schermi.values() ?? [])] : uno ? [uno] : [];
    if (schermi.length === 0) return { ok: false, message: 'Questo schermo non è più collegato alla sala.' };
    switch (c.azione) {
      case 'rinomina': {
        const nome = typeof c.nome === 'string' ? c.nome.replace(/\s+/g, ' ').trim().slice(0, MAX_NOME_SCHERMO) : '';
        if (!uno || !nome) return { ok: false, message: 'Scrivi un nome.' };
        uno.nome = nome;
        return { ok: true };
      }
      case 'riconosci':
        schermi.forEach((s) => s.mostraParola());
        return { ok: true };
      case 'scollega':
        schermi.forEach((s) => this.termina(s));
        return { ok: true };
      case 'blocca':
        // Bloccare ciò che sta sotto un video dal vivo non fermerebbe il video.
        if (schermi.every((s) => s.sovrapposto)) return { ok: false, message: 'C’è una demo in corso: usa «Pausa» nella barra rossa.' };
        for (const s of schermi) {
          if (s.sovrapposto) continue;
          s.fermo ??= s.contenuto();
          s.emit('change');
        }
        return { ok: true };
      case 'mostra':
        return this.mostra(session, schermi, c);
      default:
        return { ok: false, message: 'azione sconosciuta' };
    }
  }

  private mostra(session: LiveSession, schermi: Schermo[], c: ComandoSchermi): CommandResult {
    if (typeof c.modo !== 'string' || !MODI.includes(c.modo)) return { ok: false, message: 'modo sconosciuto' };
    const modo = c.modo as Modo;
    let scelta: Schermo['scelta'];
    let dettaglio: string | undefined;
    let fineTimer = 0;
    if (modo === 'slide') {
      const presa = Number.isInteger(c.numero) ? session.slidePerSchermo(c.numero as number) : undefined;
      if (!presa) return { ok: false, message: 'Questa slide non c’è.' };
      const { media, ...scena } = presa;
      scelta = { media, scena: { ...scena, slide: { ...scena.slide, text: '' }, domandeAperte: false } };
      dettaglio = String(c.numero);
    } else if (modo === 'immagine') {
      const presa: ImmagineScelta | undefined = session.immaginiPerSchermo().find((i) => i.file === c.file);
      if (!presa) return { ok: false, message: 'Questa immagine non è nella presentazione.' };
      scelta = { file: presa.file };
      dettaglio = presa.file;
    } else if (modo === 'timer') {
      if (typeof c.minuti !== 'number' || !(c.minuti > 0) || c.minuti > MAX_MINUTI_TIMER) return { ok: false, message: `Scrivi i minuti, fino a ${MAX_MINUTI_TIMER}.` };
      fineTimer = Date.now() + c.minuti * 60_000;
      dettaglio = String(c.minuti);
    }
    for (const s of schermi) {
      Object.assign(s, { modo, scelta, dettaglio, fineTimer, fermo: undefined });
      // Un comando esplicito vince sulla demo: «Nero» deve fare nero subito.
      s.sovrapposto?.togli(s);
      s.emit('change');
    }
    return { ok: true };
  }
}
