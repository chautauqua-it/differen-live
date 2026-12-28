// La regia che ascolta: mentre il relatore parla, segue il punto e aiuta
// solo lui. Logica pura senza HTTP (come live.ts); l'audio arriva a pezzi già
// tagliati e il testo resta in memoria, per i pochi secondi che servono.
//
// Regole che non cambiano:
// - spenta finché il relatore non la accende, e spegnendola si cancella tutto;
// - un comando manuale vince sempre: annulla suggerimenti e parole già dette;
// - da sola va soltanto avanti, di un passo, e si può annullare.

import { randomUUID } from 'node:crypto';

import { scriviNumero, type Lingua, leggi } from './ascoltoNumeri.ts';
import { diceNumero, Indice, linguaDelleSlide, numeriDiversi, puntoToccato, radici, type Meta } from './ascoltoTesto.ts';
import type { CommandResult, LiveSession } from './live.ts';
import { BYTE_AL_SECONDO, MANCA_MOTORE, TrascrizioneError, TrascrizioneInterrotta, type Trascrittore } from './trascrittore.ts';

export type ModoAscolto = 'suggerisci' | 'da-sola';

export interface StatoAscolto {
  acceso: boolean;
  /** Il motore c'è: senza, il pulsante spiega che cosa manca. */
  disponibile: boolean;
  /** L'audio passa anche da un'altra macchina di chi gestisce il server. */
  remoto?: true;
  /** Perché si è spenta da sola, o perché non riesce. */
  avviso?: string;
  /** Chi sta usando il microfono: serve al browser per riconoscersi. */
  id?: string;
  modo?: ModoAscolto;
  suggerimento?: { id: string; tipo: 'slide' | 'voce' | 'finita'; numero: number; titolo?: string } | null;
  /** Ultimo passo fatto da sola, ancora annullabile. */
  mossa?: { id: string; numero: number; titolo?: string; voce?: number } | null;
  punti?: { testo: string; detto: boolean }[];
  /** Slide già lasciate con qualcosa di non detto. */
  indietro?: { numero: number; titolo?: string; punti: string[] }[];
  numero?: { id: string; detto: string; scritto: string; che: string } | null;
  /** Secondi di margine (positivi) o di ritardo (negativi); null se il relatore non ha detto quanto tempo resta. */
  margine?: number | null;
}

export interface OpzioniAscolto {
  trascrittore?: Trascrittore;
  /** Falso se sul servizio ci sono già troppi ascolti accesi. */
  posto?: () => boolean;
  /** Chiamata quando cambia qualcosa da mostrare al relatore. */
  onChange: () => void;
  adesso?: () => number;
  /** Ogni quanto si controllano scadenze e inattività. */
  controlloMs?: number;
}

/** Quanto indietro guardano le parole che decidono la slide. */
const FINESTRA_MS = 14_000;
const MAX_FINESTRA = 6;
const MAX_CODA = 3;
const MAX_TESTO = 1_000;
const DURATA_SUGGERIMENTO_MS = 20_000;
const DURATA_NUMERO_MS = 25_000;
const PAUSA_DOPO_MANUALE_MS = 8_000;
const INATTIVITA_MS = 45_000;
const ERRORI_DI_FILA = 3;
/** Sotto questa energia media è silenzio: whisper sul silenzio inventa frasi. */
const SILENZIO = 0.003;

interface Audio {
  pcm: Buffer;
  /** Il taglio è caduto mentre si parlava: l'ultima parola può essere a metà. */
  netto: boolean;
  slide: string;
  mosse: number;
  inizio: number;
  arrivo: number;
}

interface Detto {
  radici: string[];
  quando: number;
}

export function energia(pcm: Buffer): number {
  let somma = 0;
  const n = Math.floor(pcm.length / 2);
  for (let i = 0; i < n; i += 1) somma += (pcm.readInt16LE(i * 2) / 32768) ** 2;
  return n === 0 ? 0 : Math.sqrt(somma / n);
}

/** Toglie indicazioni come «[Musica]» o «(applausi)», che nessuno ha detto. */
const soloParlato = (testo: string): string => testo.replace(/\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TESTO);

export class AscoltoLive {
  private readonly session: LiveSession;
  private readonly o: OpzioniAscolto;
  private readonly adesso: () => number;

  private id: string | undefined;
  private modo: ModoAscolto = 'suggerisci';
  private avviso: string | undefined;
  private fermo = new AbortController();
  private orologio: NodeJS.Timeout | undefined;
  private coda: Audio[] = [];
  private lavora = false;
  private errori = 0;
  private ultimoSegno = 0;

  private finestra: Detto[] = [];
  /** Coda del pezzo precedente, se il taglio è caduto a metà frase: serve solo ai numeri. */
  private sospeso = '';
  /** Punti già toccati, solo per le slide su cui si è parlato. */
  private toccati = new Map<string, Set<number>>();
  private indice: Indice | undefined;
  private slideIndicizzate = '';
  private lingua: Lingua = 'it';

  private posto = { slide: '', passo: 0, da: 0 };
  private mosse = 0;
  private ultimaMossa = 0;
  private mia = false;
  private autoDa = 0;
  private suggerimento: { id: string; tipo: 'slide' | 'voce' | 'finita'; slide: string; voce?: number; scade: number } | null = null;
  private mossa: { id: string; da: { slide: string; passo: number }; slide: string; voce?: number } | null = null;
  private rifiutati = new Set<string>();
  private numero: { id: string; detto: string; scritto: string; che: string; valore: number; scade: number } | null = null;
  private numeriVisti = new Set<string>();
  private ultimoStato = '';

  constructor(session: LiveSession, opzioni: OpzioniAscolto) {
    this.session = session;
    this.o = opzioni;
    this.adesso = opzioni.adesso ?? Date.now;
    session.on('change', () => this.sessioneCambiata());
    session.on('fine', () => this.spegni());
  }

  get acceso(): boolean {
    return this.id !== undefined;
  }

  // --- Accendere e spegnere ------------------------------------------------

  async accendi(modo: ModoAscolto): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    const problema = this.o.trascrittore ? await this.o.trascrittore.problema() : MANCA_MOTORE;
    if (problema) return { ok: false, message: problema };
    if (!this.acceso && this.o.posto?.() === false) return { ok: false, message: 'Su questo server ci sono già troppi ascolti accesi: riprova tra poco.' };
    // Un altro dispositivo del relatore può subentrare: si riparte da zero e il primo si ferma.
    this.spegni();
    this.id = randomUUID();
    this.modo = modo;
    this.avviso = undefined;
    this.fermo = new AbortController();
    this.ultimoSegno = this.adesso();
    const p = this.session.perAscolto();
    this.posto = { slide: p.slides[p.indice].chiave, passo: p.passo, da: this.adesso() };
    this.orologio = setInterval(() => this.controlla(), this.o.controlloMs ?? 5_000);
    this.orologio.unref();
    const { id } = this;
    this.avvisa();
    return { ok: true, id };
  }

  /** Ferma la trascrizione in corso e cancella tutto ciò che si è sentito. */
  spegni(avviso?: string): void {
    if (!this.id) return;
    this.id = undefined;
    this.avviso = avviso;
    this.fermo.abort();
    clearInterval(this.orologio);
    this.coda = [];
    this.finestra = [];
    this.sospeso = '';
    this.toccati = new Map();
    this.indice = undefined;
    this.slideIndicizzate = '';
    this.suggerimento = null;
    this.mossa = null;
    this.numero = null;
    this.numeriVisti = new Set();
    this.rifiutati = new Set();
    this.errori = 0;
    this.avvisa();
  }

  private controlla(): void {
    const ora = this.adesso();
    if (!this.session.isRegiaToken(this.session.regiaToken)) this.spegni();
    else if (ora - this.ultimoSegno > INATTIVITA_MS) this.spegni('Il microfono non risponde più: ascolto spento.');
    else {
      if (this.suggerimento && ora > this.suggerimento.scade) this.suggerimento = null;
      if (this.numero && ora > this.numero.scade) this.numero = null;
      this.finestra = this.finestra.filter((d) => ora - d.quando <= FINESTRA_MS);
      this.avvisa();
    }
  }

  // --- Audio ----------------------------------------------------------------

  /** Il browser è vivo anche quando il relatore tace. */
  battito(id: string): boolean {
    if (id !== this.id) return false;
    this.ultimoSegno = this.adesso();
    return true;
  }

  /** Mette in fila un pezzo; falso se l'ascolto è spento o è passato a un altro dispositivo. */
  senti(id: string, pcm: Buffer, netto: boolean): boolean {
    if (!this.battito(id)) return false;
    if (energia(pcm) < SILENZIO) return true;
    // Se il motore non sta al passo si perde l'audio più vecchio: un aiuto in ritardo non aiuta.
    if (this.coda.length >= MAX_CODA) this.coda.shift();
    this.coda.push({ pcm, netto, slide: this.posto.slide, mosse: this.mosse, inizio: this.adesso() - (pcm.length / BYTE_AL_SECONDO) * 1000, arrivo: this.adesso() });
    if (!this.lavora) void this.smaltisci();
    return true;
  }

  private async smaltisci(): Promise<void> {
    this.lavora = true;
    try {
      while (this.coda.length > 0) {
        const pezzo = this.coda.shift()!;
        // Rimasto in fila dietro un motore lento o fermo: ormai parla d'altro.
        if (this.adesso() - pezzo.arrivo > FINESTRA_MS) continue;
        const { id, fermo } = this;
        this.preparaIndice();
        try {
          const testo = await this.o.trascrittore!.trascrivi(pezzo.pcm, { lingua: this.lingua, segnale: fermo.signal });
          if (id !== this.id) continue;
          this.errori = 0;
          this.avviso = undefined;
          this.capisci(soloParlato(testo), pezzo);
        } catch (err) {
          if (id !== this.id) continue;
          this.sospeso = '';
          const motivo = err instanceof TrascrizioneError ? err.message : 'La trascrizione non riesce.';
          if (err instanceof TrascrizioneInterrotta) {
            this.avviso = `${motivo} Riprovo da solo mentre parli: le slide funzionano come sempre.`;
            this.avvisa();
            continue;
          }
          this.errori += 1;
          if (this.errori >= ERRORI_DI_FILA) this.spegni(`${motivo} Ascolto spento.`);
          else this.avviso = motivo;
        }
        this.avvisa();
      }
    } finally {
      this.lavora = false;
    }
  }

  private preparaIndice(): Indice {
    const { slides } = this.session.perAscolto();
    const chiave = slides.map((s) => s.chiave).join();
    if (!this.indice || chiave !== this.slideIndicizzate) {
      this.lingua = linguaDelleSlide(slides);
      this.indice = new Indice(slides, this.lingua);
      this.slideIndicizzate = chiave;
    }
    return this.indice;
  }

  // --- Capire ---------------------------------------------------------------

  private capisci(testo: string, pezzo: Audio): void {
    if (!testo) return;
    const ora = this.adesso();
    const indice = this.preparaIndice();
    const p = this.session.perAscolto();
    const parole = radici(leggi(testo, this.lingua));

    // Detto a cavallo di un cambio di slide: vale per i punti di entrambe, non per decidere dove andare.
    if (pezzo.mosse !== this.mosse || pezzo.inizio < this.ultimaMossa) {
      this.sospeso = '';
      const prima = p.slides.findIndex((s) => s.chiave === pezzo.slide);
      for (const i of new Set([prima, p.indice])) if (i >= 0) this.segnaPunti(i, new Set(parole));
      return;
    }

    this.finestra = [...this.finestra.filter((d) => ora - d.quando <= FINESTRA_MS), { radici: parole, quando: ora }].slice(-MAX_FINESTRA);
    const sentite = new Set(this.finestra.flatMap((d) => d.radici));
    const nuovi = this.segnaPunti(p.indice, sentite);
    this.controllaNumeri(testo, pezzo.netto, p.slides[p.indice]);

    // Prima l'ultima frase da sola: quando si cambia argomento, quelle di prima parlano ancora della slide mostrata.
    const percorribile = (i: number) => !p.slides[i].chiusa;
    const meta = indice.meta(new Set(parole), p, percorribile) ?? indice.meta(sentite, p, percorribile);
    if (meta) {
      const slide = p.slides[meta.indice].chiave;
      const nome = `${slide}|${meta.voce ?? ''}`;
      if (this.rifiutati.has(nome)) return;
      if (this.modo === 'da-sola' && meta.forte && !p.deviazione && ora >= this.autoDa) {
        this.vaiDaSola(meta, p.slides[p.indice].chiave, p.passo);
        return;
      }
      if (this.suggerimento?.slide === slide && this.suggerimento.voce === meta.voce) this.suggerimento.scade = ora + DURATA_SUGGERIMENTO_MS;
      else this.suggerimento = { id: randomUUID(), tipo: meta.voce ? 'voce' : 'slide', slide, voce: meta.voce, scade: ora + DURATA_SUGGERIMENTO_MS };
      return;
    }
    const punti = indice.punti(p.indice);
    const finita = nuovi && punti.length > 0 && this.toccati.get(this.posto.slide)?.size === punti.length && p.passo >= p.slides[p.indice].passi;
    if (finita && p.prossima !== null && !p.deviazione && !this.rifiutati.has('finita')) {
      this.suggerimento = { id: randomUUID(), tipo: 'finita', slide: p.slides[p.prossima].chiave, scade: ora + DURATA_SUGGERIMENTO_MS };
    }
  }

  /** Vero se si è toccato almeno un punto nuovo. */
  private segnaPunti(indice: number, sentite: ReadonlySet<string>): boolean {
    const { slides } = this.session.perAscolto();
    const { chiave } = slides[indice];
    const presi = this.toccati.get(chiave) ?? new Set<number>();
    const prima = presi.size;
    this.preparaIndice().punti(indice).forEach((punto, k) => {
      if (puntoToccato(punto, sentite)) presi.add(k);
    });
    this.toccati.set(chiave, presi);
    return presi.size > prima;
  }

  private controllaNumeri(testo: string, netto: boolean, slide: ReturnType<LiveSession['perAscolto']>['slides'][number]): void {
    const intero = `${this.sospeso} ${testo}`.trim();
    // Con un taglio netto l'ultima frase continua nel pezzo dopo: «quaranta | duemila» non è quaranta.
    const fine = netto ? Math.max(...['. ', '! ', '? '].map((s) => intero.lastIndexOf(s))) + 1 : intero.length;
    const certo = intero.slice(0, fine);
    this.sospeso = intero.slice(fine).slice(-MAX_TESTO / 2);
    if (this.numero && diceNumero(certo, this.numero.valore, this.lingua)) this.numero = null;
    for (const d of numeriDiversi(certo, slide, this.lingua)) {
      const id = `${d.che}|${d.scritto.valore}|${d.detto.valore}`;
      // Se poi nello stesso pezzo si è corretto, non serve dirglielo.
      if (this.numeriVisti.has(id) || diceNumero(certo, d.scritto.valore, this.lingua)) continue;
      this.numeriVisti.add(id);
      this.numero = {
        id: randomUUID(), detto: scriviNumero(d.detto, this.lingua), scritto: scriviNumero(d.scritto, this.lingua), che: d.che,
        valore: d.scritto.valore, scade: this.adesso() + DURATA_NUMERO_MS,
      };
    }
  }

  // --- Muoversi -------------------------------------------------------------

  private muovi(fai: () => void): void {
    this.mia = true;
    try {
      fai();
    } finally {
      this.mia = false;
    }
  }

  private vai(slide: string, voce?: number): boolean {
    const p = this.session.perAscolto();
    const i = p.slides.findIndex((s) => s.chiave === slide);
    if (i < 0) return false;
    this.muovi(() => {
      if (voce !== undefined) {
        for (let k = p.passo; k < voce; k += 1) this.session.next();
      } else if (!this.session.vaiALuogo(i + 1).ok) this.session.goTo(i);
    });
    return true;
  }

  private vaiDaSola(meta: Meta, slide: string, passo: number): void {
    const arrivo = this.session.perAscolto().slides[meta.indice].chiave;
    if (!this.vai(arrivo, meta.voce)) return;
    this.mossa = { id: randomUUID(), da: { slide, passo }, slide: arrivo, voce: meta.voce };
  }

  private annulla(): CommandResult {
    const { mossa } = this;
    if (!mossa) return { ok: false, message: 'non c’è più niente da annullare' };
    const p = this.session.perAscolto();
    const i = p.slides.findIndex((s) => s.chiave === mossa.da.slide);
    if (i < 0) return { ok: false, message: 'la slide di prima non c’è più' };
    this.muovi(() => {
      if (mossa.voce !== undefined) {
        for (let k = p.passo; k > mossa.da.passo; k -= 1) this.session.prev();
        return;
      }
      const tutte = mossa.da.passo >= p.slides[i].passi;
      this.session.goTo(i, tutte);
      if (!tutte) for (let k = 0; k < mossa.da.passo; k += 1) this.session.next();
    });
    this.mossa = null;
    this.finestra = [];
    this.rifiutati.add(`${mossa.slide}|${mossa.voce ?? ''}`);
    this.autoDa = this.adesso() + PAUSA_DOPO_MANUALE_MS;
    return { ok: true };
  }

  private sessioneCambiata(): void {
    if (!this.id) return;
    const p = this.session.perAscolto();
    const slide = p.slides[p.indice].chiave;
    if (slide === this.posto.slide && p.passo === this.posto.passo) {
      this.avvisa();
      return;
    }
    const ora = this.adesso();
    const altraSlide = slide !== this.posto.slide;
    this.posto = { slide, passo: p.passo, da: altraSlide ? ora : this.posto.da };
    this.suggerimento = null;
    this.mossa = null;
    if (altraSlide) {
      this.numero = null;
      this.rifiutati = new Set();
    }
    this.mosse += 1;
    this.ultimaMossa = ora;
    if (this.mia) {
      // Solo l'ultima frase, quella che ha portato qui, parla già di questa slide.
      this.finestra = this.finestra.slice(-1);
      this.segnaPunti(p.indice, new Set(this.finestra.flatMap((d) => d.radici)));
    } else {
      this.finestra = [];
      this.autoDa = ora + PAUSA_DOPO_MANUALE_MS;
    }
    this.avvisa();
  }

  // --- Comandi del relatore -------------------------------------------------

  comando(c: { azione?: unknown; id?: unknown; modo?: unknown }): CommandResult {
    if (c.azione === 'spegni') {
      this.spegni();
      this.avviso = undefined;
      this.avvisa();
      return { ok: true };
    }
    if (!this.id) return { ok: false, message: 'l’ascolto è spento' };
    const esito = this.applica(c);
    this.avvisa();
    return esito;
  }

  private applica(c: { azione?: unknown; id?: unknown; modo?: unknown }): CommandResult {
    switch (c.azione) {
      case 'battito':
        return this.battito(String(c.id)) ? { ok: true } : { ok: false, message: 'il microfono è passato a un altro dispositivo' };
      case 'modo':
        if (c.modo !== 'suggerisci' && c.modo !== 'da-sola') return { ok: false, message: 'modo non valido' };
        this.modo = c.modo;
        return { ok: true };
      case 'conferma': {
        const s = this.suggerimento;
        if (!s || s.id !== c.id) return { ok: false, message: 'questo suggerimento non è più valido' };
        return this.vai(s.slide, s.voce) ? { ok: true } : { ok: false, message: 'questa slide non c’è più' };
      }
      case 'ignora': {
        if (this.suggerimento && this.suggerimento.id === c.id) {
          this.rifiutati.add(this.suggerimento.tipo === 'finita' ? 'finita' : `${this.suggerimento.slide}|${this.suggerimento.voce ?? ''}`);
          this.suggerimento = null;
        } else if (this.numero && this.numero.id === c.id) this.numero = null;
        return { ok: true };
      }
      case 'annulla':
        if (this.mossa && this.mossa.id !== c.id) return { ok: false, message: 'non c’è più niente da annullare' };
        return this.annulla();
      default:
        return { ok: false, message: 'azione sconosciuta' };
    }
  }

  // --- Stato per il relatore ------------------------------------------------

  private avvisa(): void {
    const stato = JSON.stringify(this.stato());
    if (stato === this.ultimoStato) return;
    this.ultimoStato = this.id ? stato : '';
    this.o.onChange();
  }

  /** Solo per la vista relatore. Il testo trascritto non c'è: resta sul server. */
  stato(): StatoAscolto {
    const base = { acceso: this.acceso, disponibile: this.o.trascrittore !== undefined, ...(this.o.trascrittore?.remoto ? { remoto: true as const } : {}), ...(this.avviso ? { avviso: this.avviso } : {}) };
    if (!this.id) return base;
    const p = this.session.perAscolto();
    const indice = this.preparaIndice();
    const posizione = (slide: string) => {
      const i = p.slides.findIndex((s) => s.chiave === slide);
      return { numero: i + 1, titolo: p.slides[i]?.title };
    };
    const qui = this.toccati.get(this.posto.slide);
    const indietro = [...this.toccati].filter(([slide]) => slide !== this.posto.slide).flatMap(([slide, presi]) => {
      const dove = posizione(slide);
      const punti = indice.punti(dove.numero - 1).filter((_, k) => !presi.has(k)).map((x) => x.testo);
      return punti.length > 0 ? [{ ...dove, punti }] : [];
    });
    const { suggerimento: s, mossa: m, numero: n } = this;
    return {
      ...base,
      id: this.id,
      modo: this.modo,
      suggerimento: s && { id: s.id, tipo: s.tipo, ...(s.voce ? { numero: s.voce } : posizione(s.slide)) },
      mossa: m && { id: m.id, ...posizione(m.slide), ...(m.voce ? { voce: m.voce } : {}) },
      punti: indice.punti(p.indice).map((x, k) => ({ testo: x.testo, detto: qui?.has(k) === true })),
      indietro,
      numero: n && { id: n.id, detto: n.detto, scritto: n.scritto, che: n.che },
      margine: this.margine(p),
    };
  }

  /** Confronta il tempo rimasto («Tempo residuo») con le stime già usate per proporre il percorso ridotto. A passi di 15 s. */
  private margine(p: ReturnType<LiveSession['perAscolto']>): number | null {
    if (p.scadenza === null) return null;
    const ora = this.adesso();
    const restante = (p.scadenza - ora) / 1000;
    const qui = Math.max(0, p.slides[p.indice].secondi - (ora - this.posto.da) / 1000);
    const dopo = p.slides.slice(p.indice + 1).filter((s) => !s.chiusa).reduce((t, s) => t + s.secondi, 0);
    return Math.round((restante - qui - dopo) / 15) * 15;
  }
}
