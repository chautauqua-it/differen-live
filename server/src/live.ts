// Canale Live: presentatore (regia) + pubblico, logica pura indipendente
// dal trasporto (lo stesso principio di service.ts). `httpServer.ts` la
// espone via SSE (spettatori/regia) e POST (comandi, voto): vedi README
// "Canale Live" per la scelta SSE+POST al posto di WebSocket.

import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { fontiDichiarate, slideHype, type Materiale } from '../../copione/src/domandaSlide.ts';
import { SECONDI_FISSI_PER_SLIDE, stimaSecondiTesto } from '../../copione/src/versioni.ts';
import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import { exportHype } from '../../client/src/hype/hype.ts';
import { DomandeLive, type DomandePubblico, type DomandeRelatore } from './domande.ts';
import { SalaSenzaSlide, comandoSenzaSlide, type SenzaPubblica, type SenzaRelatore } from './senzaSlideSala.ts';
import { Mano } from './mano.ts';
import type { IncontroSenzaSlide } from './senzaSlide.ts';
import type { Marchio } from '../../client/src/brand/marchio.ts';
import { logoPerFondo } from '../../client/src/brand/marchio.ts';
import { coloriEffettivi, type Colori } from '../../client/src/viewer/temi.ts';
import type { Layout, VistaSlide } from '../../client/src/viewer/vista.ts';
import { vistaDaTesto, type ParsedPresentation, type ParsedSlide } from './presentationContent.ts';
import {
  DEFAULT_REGIA_TOKEN_TTL_MS,
  MAX_DOMANDA_LENGTH,
  MAX_OPTION_LENGTH,
  MAX_PERSONE_PER_IP,
  MAX_POLL_OPTIONS,
  MAX_QUESTION_LENGTH,
  MAX_SESSIONS,
  MAX_SLIDE_DAL_VIVO,
  MAX_VOTERS_PER_POLL,
  safeEqual,
} from './security.ts';

export interface VistaPubblica {
  /** Impronta dell'HTML: chi l'ha già ricevuto lo riusa (vedi `creaAlleggeritore`). */
  chiave: string;
  html?: string;
  layout: Layout;
  passi: number;
  /** Arrivando dalla slide prima, gli elementi uguali volano. */
  mossa?: true;
}

export interface LuogoPubblico {
  /** Numero della slide, 1-based. */
  numero: number;
  titolo: string;
  x: number;
  y: number;
  l: number;
  visto: boolean;
}

/** La tela della slide corrente: solo titoli e posizioni, mai il contenuto dei luoghi non ancora aperti. */
export interface TelaPubblica {
  id: string;
  titolo: string;
  dissolvenza: boolean;
  chiave: string;
  sfondo?: string;
  luoghi: LuogoPubblico[];
  /** Luogo in cui si trova la camera; null = vista d'insieme. */
  corrente: number | null;
}

export interface AspettoPubblico {
  colori: Colori;
  caratteri?: Record<'titoli' | 'testo' | 'codice', { famiglia: string; ripieghi: string[]; file?: string; grassetto?: string }>;
  logo?: { file: string; posizione: string; quota: number; rispetto: number };
  piede?: { testo: string; numero: boolean };
}

export interface LiveSlideView {
  index: number;
  title?: string;
  text: string;
  vista: VistaPubblica;
  /** Slide nata da una domanda durante il Live. */
  dalVivo?: true;
}

export interface LivePollSnapshot {
  question: string;
  options: string[];
  open: boolean;
  votes: number[];
  totalVotes: number;
}

export interface ViewerSnapshot {
  presentationId: string;
  currentIndex: number;
  totalSlides: number;
  slide: LiveSlideView;
  /** Voci già mostrate della slide corrente. */
  passo: number;
  aspetto: AspettoPubblico;
  tela?: TelaPubblica;
  poll?: LivePollSnapshot;
  /** Solo domande approvate. */
  domande: DomandePubblico;
  /** Solo negli incontri senza slide: che cosa è in onda. */
  senza?: SenzaPubblica;
}

/** Proposta di «mi restano N minuti»: solo per il relatore, mai per il pubblico (vedi PresenterSnapshot). */
export interface PercorsoResiduo {
  minuti: number;
  /** Secondi stimati per il percorso proposto (slide tenute dopo quella corrente, chiusura compresa). */
  secondiStimati: number;
  /** Slide (dopo quella corrente) che verrebbero saltate: numero 1-based e titolo, per farle vedere a chi parla. */
  daSaltare: { numero: number; titolo?: string }[];
  /** Falso se anche solo la chiusura (sempre tenuta) supera il tempo richiesto. */
  raggiungibile: boolean;
  /** Già confermata (applicata) o ancora da confermare/annullare. */
  confermato: boolean;
}

interface PercorsoInterno {
  minuti: number;
  secondiStimati: number;
  saltate: SlideInScena[];
  raggiungibile: boolean;
  /** Quando il relatore ha detto «mi restano N minuti». */
  chiestoIl: number;
}

export interface PresenterSnapshot extends Omit<ViewerSnapshot, 'domande' | 'senza'> {
  senza?: SenzaRelatore;
  /** Anche domande in attesa e proposta di slide: mai esposto al pubblico. */
  domande: DomandeRelatore;
  /** Numero (1-based) della slide a cui riporta «Torna al filo», se si è su una slide nata dal vivo. */
  filo: number | null;
  /** Slide nate dal vivo mostrate finora (esportabili). */
  slideDalVivo: number;
  /** La camera è sulla vista d'insieme della tela, aperta dal relatore. */
  insieme: boolean;
  next: LiveSlideView | null;
  /** Note del relatore della slide corrente; mai esposte al pubblico. */
  notes: string[];
  elapsedSeconds: number;
  /** «Mi restano N minuti»: proposta in corso, se c'è. */
  percorsoResiduo: PercorsoResiduo | null;
}

export type VoteResult = 'ok' | 'already-voted' | 'no-open-poll' | 'invalid-option' | 'poll-full' | 'ip-full';

export type OpenPollResult =
  | { ok: true }
  | { ok: false; reason: 'too-few-options' | 'too-many-options' | 'question-too-long' | 'option-too-long' };

interface InternalPoll {
  question: string;
  options: string[];
  open: boolean;
  votes: number[];
  voters: Set<string>;
  /** Voti per indirizzo: chi cancella i cookie non può superare una sala piena. */
  perIp: Map<string, number>;
}

export interface LiveSessionParams {
  presentationId: string;
  slides: ParsedSlide[];
  regiaToken: string;
  now?: Date;
  /** Default 8 ore (DEFAULT_REGIA_TOKEN_TTL_MS): esposizione pubblica, token con scadenza. */
  regiaTokenTtlMs?: number;
  /** Default MAX_VOTERS_PER_POLL: tetto anti-abuso sulla memoria di un sondaggio. */
  maxVotersPerPoll?: number;
  /** Titolo della presentazione, per il materiale dato al copione e per l'esportazione. */
  title?: string;
  /** Modello per preparare slide dalle domande; se manca, le domande funzionano ma «Prepara slide» no. */
  domandaProvider?: LlmProvider;
  preparazioneTimeoutMs?: number;
  colori?: Colori;
  marchio?: Marchio;
  /** Incontro senza slide: le `slides` portano solo gli appunti, nelle note. */
  senzaSlide?: IncontroSenzaSlide;
}

/** Slide in sequenza: originale, oppure nata dal vivo. */
interface SlideInScena extends ParsedSlide {
  vista: VistaSlide;
  chiave: string;
  chiaveSfondo?: string;
  dalVivo?: true;
  /** Già chiusa con «Torna al filo»: avanti/indietro la saltano. */
  chiusa?: boolean;
}

function impronta(html: string): string {
  return createHash('sha256').update(html).digest('hex').slice(0, 16);
}

function inScena(slide: ParsedSlide, indice: number): SlideInScena {
  const vista = slide.vista ?? vistaDaTesto(slide, indice);
  return { ...slide, vista, chiave: impronta(vista.html), ...(vista.tela ? { chiaveSfondo: impronta(`${vista.tela.id}|${vista.sfondo ?? ''}`) } : {}) };
}

function aspettoDi(colori: Colori | undefined, marchio: Marchio | undefined): AspettoPubblico {
  const base = { colori: colori ?? coloriEffettivi(undefined, undefined, marchio?.colori) };
  if (!marchio) return base;
  const logo = logoPerFondo(marchio);
  const carattere = ({ famiglia, ripieghi, file, grassetto }: Marchio['caratteri']['testo']) => ({ famiglia, ripieghi, ...(file ? { file } : {}), ...(grassetto ? { grassetto } : {}) });
  return {
    ...base,
    caratteri: { titoli: carattere(marchio.caratteri.titoli), testo: carattere(marchio.caratteri.testo), codice: carattere(marchio.caratteri.codice) },
    ...(logo && marchio.posizioneLogo !== 'nessuna'
      ? { logo: { file: logo.file, posizione: marchio.posizioneLogo, quota: logo.larghezzaMinima, rispetto: logo.rispetto } }
      : {}),
    piede: marchio.piePagina,
  };
}

/**
 * Toglie da uno stato l'HTML che questa connessione ha già ricevuto: senza,
 * ogni voto rimanderebbe a tutta la sala la slide e la mappa intere.
 */
export function creaAlleggeritore(): <T extends ViewerSnapshot>(s: T) => T {
  const inviati = new Set<string>();
  const nuovo = (chiave: string): boolean => {
    if (inviati.has(chiave)) return false;
    inviati.add(chiave);
    return true;
  };
  const slide = (v: LiveSlideView): LiveSlideView =>
    nuovo(v.vista.chiave) ? v : { ...v, vista: { ...v.vista, html: undefined } };
  return (s) => {
    const out = { ...s, slide: slide(s.slide) };
    if (s.tela && !nuovo(s.tela.chiave)) out.tela = { ...s.tela, sfondo: undefined };
    const next = (s as unknown as { next?: LiveSlideView | null }).next;
    if (next) (out as unknown as { next: LiveSlideView }).next = slide(next);
    return out;
  };
}

export interface MazzoPubblico {
  titolo: string;
  aspetto: AspettoPubblico;
  slides: { index: number; title?: string; vista: VistaPubblica; telaId?: string }[];
  tele: Record<string, { numero: number; titolo: string; dissolvenza: boolean; chiave: string; sfondo: string; luoghi: Omit<LuogoPubblico, 'visto'>[] }>;
}

/** La presentazione intera per chi ha un link personale. Si costruisce campo per campo: le note non hanno modo di entrarci. */
export function mazzoPubblico(p: ParsedPresentation): MazzoPubblico {
  const slides = p.slides.map(inScena);
  const tele: MazzoPubblico['tele'] = Object.create(null);
  slides.forEach((s, i) => {
    const t = s.vista.tela;
    if (!t || tele[t.id]) return;
    tele[t.id] = {
      numero: i + 1,
      titolo: s.title ?? '',
      dissolvenza: t.dissolvenza,
      chiave: s.chiaveSfondo ?? '',
      sfondo: t.sfondo ? (s.vista.sfondo ?? '') : '',
      luoghi: slides.flatMap((l, k) => (l.vista.luogo?.tela === t.id
        ? [{ numero: k + 1, titolo: l.title ?? '', x: l.vista.luogo.x, y: l.vista.luogo.y, l: l.vista.luogo.l }]
        : [])),
    };
  });
  return {
    titolo: p.title ?? '',
    aspetto: aspettoDi(p.colori, p.marchio),
    slides: slides.map((s, index) => {
      const telaId = s.vista.tela?.id ?? s.vista.luogo?.tela;
      return {
        index,
        ...(s.title === undefined ? {} : { title: s.title }),
        vista: { chiave: s.chiave, html: s.vista.html, layout: s.vista.layout, passi: s.vista.passi, ...(s.vista.mossa ? { mossa: true as const } : {}) },
        ...(telaId !== undefined && Object.hasOwn(tele, telaId) ? { telaId } : {}),
      };
    }),
    tele,
  };
}

/** Ciò che il copione può leggere: testo pubblico e fonti dichiarate, mai le altre note. */
export function materialeDa(title: string | undefined, slides: ParsedSlide[]): Materiale {
  return {
    titolo: title ?? '',
    slide: slides.map((s, i) => ({
      numero: i + 1,
      titolo: s.title ?? '',
      testo: s.text,
      fonti: fontiDichiarate(s.notes),
    })),
  };
}

/** Una sessione Live di una presentazione: slide corrente, sondaggio, token di regia. */
export class LiveSession extends EventEmitter {
  readonly presentationId: string;
  readonly regiaToken: string;
  readonly startedAt: Date;
  /** Copia della sequenza: le slide dal vivo si inseriscono qui, mai nella presentazione originale. */
  private readonly slides: SlideInScena[];
  readonly title: string | undefined;
  readonly domande: DomandeLive;
  readonly senza: SalaSenzaSlide | undefined;
  /** Laser, inchiostro e sipario: su un canale loro, mai negli snapshot. */
  readonly mano: Mano;
  private filo: SlideInScena | null = null;
  /** Slide dal vivo nell'ordine in cui sono state mostrate. */
  private readonly nate: SlideInScena[] = [];
  private readonly regiaTokenExpiresAtMs: number;
  private readonly maxVotersPerPoll: number;
  private regiaTokenRevoked = false;
  private currentIndex = 0;
  private passo = 0;
  private insieme = false;
  private readonly viste = new Set<SlideInScena>();
  /** «Mi restano N minuti»: anteprima da confermare e percorso già attivo. Tengono le slide, non i numeri: dal vivo se ne inseriscono altre. */
  private anteprimaTempo: PercorsoInterno | null = null;
  private percorsoAttivo: PercorsoInterno | null = null;
  readonly marchio: Marchio | undefined;
  private readonly aspetto: AspettoPubblico;
  private poll?: InternalPoll;

  constructor(params: LiveSessionParams) {
    super();
    if (params.slides.length === 0) {
      throw new Error('una sessione Live richiede almeno una slide');
    }
    this.presentationId = params.presentationId;
    this.slides = params.slides.map(inScena);
    this.viste.add(this.slides[0]);
    this.mano = new Mano(this.slides[0]);
    this.marchio = params.marchio;
    this.aspetto = aspettoDi(params.colori, params.marchio);
    this.title = params.title;
    this.domande = new DomandeLive({
      materiale: materialeDa(params.title, params.slides),
      provider: params.domandaProvider,
      timeoutMs: params.preparazioneTimeoutMs,
      marchio: params.marchio,
      onChange: () => this.emit('change'),
    });
    this.senza = params.senzaSlide && new SalaSenzaSlide(params.senzaSlide, this.domande);
    this.regiaToken = params.regiaToken;
    this.startedAt = params.now ?? new Date();
    this.regiaTokenExpiresAtMs = this.startedAt.getTime() + (params.regiaTokenTtlMs ?? DEFAULT_REGIA_TOKEN_TTL_MS);
    this.maxVotersPerPoll = params.maxVotersPerPoll ?? MAX_VOTERS_PER_POLL;
  }

  /**
   * Confronto a tempo costante, scadenza (TTL, default 8h) e revoca esplicita —
   * esposizione pubblica: un token leaked non deve restare valido per sempre.
   */
  isRegiaToken(token: string | undefined, now: Date = new Date()): boolean {
    if (this.regiaTokenRevoked) return false;
    if (now.getTime() > this.regiaTokenExpiresAtMs) return false;
    return typeof token === 'string' && token.length > 0 && safeEqual(token, this.regiaToken);
  }

  /** Revoca immediata del token di regia (es. incidente, token condiviso per errore). Irreversibile per questa sessione. */
  revokeRegiaToken(): void {
    this.regiaTokenRevoked = true;
    this.chiudi();
  }

  /** Ferma ogni preparazione in corso (sessione sostituita, tolta o regia revocata). */
  chiudi(): void {
    this.domande.chiudi();
    this.mano.chiudi();
    this.emit('fine');
  }

  /** Per la regia che ascolta (`ascolto.ts`): solo sul server, non entra in nessuno snapshot. */
  perAscolto() {
    const p = this.percorsoAttivo;
    return {
      indice: this.currentIndex,
      passo: this.passo,
      prossima: this.vicina(1),
      /** Fuori dal percorso normale: qui non ci si muove mai da soli. */
      deviazione: this.insieme || this.mano.sipario !== null || this.filo !== null || this.slides[this.currentIndex].dalVivo === true,
      /** Fine del tempo indicato dal relatore, in millisecondi. */
      scadenza: p ? p.chiestoIl + p.minuti * 60_000 : null,
      slides: this.slides.map((s) => ({
        chiave: s.chiave, title: s.title, text: s.text, notes: s.notes, passi: s.vista.passi, chiusa: s.chiusa === true, secondi: this.secondiStimatiSlide(s),
      })),
    };
  }

  get regiaTokenExpiresAt(): Date {
    return new Date(this.regiaTokenExpiresAtMs);
  }

  private clampIndex(index: number): number {
    return Math.max(0, Math.min(this.slides.length - 1, index));
  }

  private slideView(index: number): LiveSlideView {
    const slide = this.slides[index];
    const { html, layout, passi, mossa } = slide.vista;
    return {
      index,
      title: slide.title,
      text: slide.text,
      vista: { chiave: slide.chiave, html, layout, passi, ...(mossa ? { mossa: true as const } : {}) },
      ...(slide.dalVivo ? { dalVivo: true as const } : {}),
    };
  }

  /** Dichiarazione della tela a cui appartiene una slide (la mappa stessa o un suo luogo). */
  private telaDi(slide: SlideInScena): SlideInScena | undefined {
    const id = slide.vista.tela?.id ?? slide.vista.luogo?.tela;
    return id === undefined ? undefined : this.slides.find((s) => s.vista.tela?.id === id);
  }

  private luoghiDi(tela: SlideInScena): SlideInScena[] {
    return this.slides.filter((s) => s.vista.luogo?.tela === tela.vista.tela?.id);
  }

  private telaPubblica(indice = this.currentIndex): TelaPubblica | undefined {
    const corrente = this.slides[indice];
    const tela = this.telaDi(corrente);
    if (!tela?.vista.tela) return undefined;
    return {
      id: tela.vista.tela.id,
      titolo: tela.title ?? '',
      dissolvenza: tela.vista.tela.dissolvenza,
      chiave: tela.chiaveSfondo ?? '',
      sfondo: tela.vista.tela.sfondo ? (tela.vista.sfondo ?? '') : '',
      luoghi: this.luoghiDi(tela).map((s) => {
        const { x, y, l } = s.vista.luogo!;
        return { numero: this.slides.indexOf(s) + 1, titolo: s.title ?? '', x, y, l, visto: this.viste.has(s) };
      }),
      corrente: corrente === tela || this.insieme ? null : indice + 1,
    };
  }

  /** `daFondo`: si arriva tornando indietro, quindi le voci sono già tutte aperte. */
  goTo(index: number, daFondo = false): void {
    // Una proposta non ancora confermata è solo un'anteprima: cambiare slide la supera, non la applica in ritardo.
    this.anteprimaTempo = null;
    this.currentIndex = this.clampIndex(index);
    const slide = this.slides[this.currentIndex];
    this.passo = daFondo ? slide.vista.passi : 0;
    this.insieme = false;
    this.viste.add(slide);
    // Tornati su una slide della presentazione, il filo è già ripreso.
    if (!slide.dalVivo) this.filo = null;
    this.emit('change');
    this.mano.cambiaSlide(slide);
  }

  /** Prima slide percorribile in una direzione, saltando quelle dal vivo già chiuse. */
  private vicina(passo: 1 | -1): number | null {
    for (let i = this.currentIndex + passo; i >= 0 && i < this.slides.length; i += passo) {
      if (!this.slides[i].chiusa) return i;
    }
    return null;
  }

  next(): void {
    if (!this.insieme && this.passo < this.slides[this.currentIndex].vista.passi) {
      this.passo += 1;
      this.emit('change');
      return;
    }
    const i = this.vicina(1);
    if (i !== null) this.goTo(i);
    else this.emit('change');
  }

  prev(): void {
    if (this.insieme) {
      this.mostraInsieme(false);
      return;
    }
    if (this.passo > 0) {
      this.passo -= 1;
      this.emit('change');
      return;
    }
    const i = this.vicina(-1);
    if (i !== null) this.goTo(i, true);
    else this.emit('change');
  }

  /** Apre o chiude la vista d'insieme della tela, senza cambiare slide. */
  mostraInsieme(attiva: boolean): CommandResult {
    const corrente = this.slides[this.currentIndex];
    if (!corrente.vista.luogo || !this.telaDi(corrente)) {
      return { ok: false, message: 'la slide corrente non è un luogo di una tela' };
    }
    this.insieme = attiva;
    this.emit('change');
    return { ok: true };
  }

  /** Entra in un luogo della tela corrente; se è una deviazione, «Torna al filo» riporta da dove si è partiti. */
  vaiALuogo(numero: number): CommandResult {
    const partenza = this.slides[this.currentIndex];
    const tela = this.telaDi(partenza);
    const meta = this.slides[numero - 1];
    if (!tela || !meta || !this.luoghiDi(tela).includes(meta)) {
      return { ok: false, message: 'questo luogo non è sulla tela corrente' };
    }
    const seguente = this.vicina(1);
    const filo = this.filo ?? partenza;
    this.goTo(numero - 1);
    // Il luogo successivo è il percorso normale, non una deviazione.
    if (meta !== filo && numero - 1 !== seguente) {
      this.filo = filo;
      this.emit('change');
    }
    return { ok: true };
  }

  /** Il pubblico può chiedere solo i media delle slide già mostrate; la regia tutti quelli citati. */
  puoVedereMedia(nome: string, regia: boolean): boolean {
    return this.slides.some((s) => (regia || this.viste.has(s)) && s.vista.media.includes(nome));
  }

  /** Le slide fra cui il relatore sceglie per uno schermo (schermi.ts): solo per la regia. */
  elencoSlide(): { numero: number; titolo?: string; vista: boolean }[] {
    if (this.senza) return [];
    return this.slides.map((s, i) => ({ numero: i + 1, ...(s.title !== undefined ? { titolo: s.title } : {}), vista: this.viste.has(s) }));
  }

  /** Tutte le slide con il loro aspetto, per la griglia e la ricerca della regia: mai per il pubblico. */
  mazzoRegia() {
    if (this.senza) return undefined;
    return {
      aspetto: this.aspetto,
      slides: this.slides.map((s, i) => ({ ...this.slideView(i), ...(s.vista.tela ? { tela: this.telaPubblica(i) } : {}), viste: this.viste.has(s), ...(s.chiusa ? { saltata: true as const } : {}) })),
    };
  }

  /** Una slide sola, con le voci tutte aperte, per lo schermo a cui il relatore la destina. Non cambia ciò che vede la sala. */
  slidePerSchermo(numero: number) {
    const slide = this.slides[numero - 1];
    if (!slide || this.senza) return undefined;
    const tela = slide.vista.tela ? this.telaPubblica(numero - 1) : undefined;
    return {
      currentIndex: numero - 1,
      totalSlides: this.slides.length,
      slide: this.slideView(numero - 1),
      passo: slide.vista.passi,
      aspetto: this.aspetto,
      ...(tela ? { tela } : {}),
      media: [...slide.vista.media],
    };
  }

  /** Immagini citate nella presentazione, ognuna con la prima slide in cui compare: solo per la regia. */
  immaginiPerSchermo(): ImmagineScelta[] {
    const viste = new Map<string, number>();
    this.slides.forEach((s, i) => s.vista.media.forEach((m) => {
      if (/\.(png|jpe?g|gif|webp|svg)$/i.test(m) && !viste.has(m)) viste.set(m, i + 1);
    }));
    return [...viste].map(([file, numero]) => ({ file, numero }));
  }

  /** «Mostra»: inserisce la proposta subito dopo la slide corrente e ci va. Unico punto in cui una proposta diventa pubblica. */
  mostraProposta(propostaId: string | undefined): CommandResult {
    if (this.nate.length >= MAX_SLIDE_DAL_VIVO) {
      return { ok: false, message: `al massimo ${MAX_SLIDE_DAL_VIVO} slide dal vivo per sessione` };
    }
    const proposta = this.domande.prendiPerMostrare(propostaId);
    if (!proposta) return { ok: false, message: 'questa proposta non è più disponibile' };
    const corrente = this.slides[this.currentIndex];
    // Da una slide dal vivo a un'altra, il filo resta la slide di partenza.
    const filo = corrente.dalVivo
      ? (this.filo ?? this.slides.slice(0, this.currentIndex).findLast((s) => !s.dalVivo) ?? null)
      : corrente;
    const index = this.currentIndex + 1;
    const nuova: SlideInScena = {
      ...inScena({ index, title: proposta.titolo, text: proposta.testo, notes: proposta.note ? [proposta.note] : [] }, index),
      dalVivo: true,
    };
    this.slides.splice(index, 0, nuova);
    this.nate.push(nuova);
    this.goTo(index);
    this.filo = filo;
    this.emit('change');
    return { ok: true };
  }

  /** Secondi stimati per una slide originale: stessa regola dichiarata di copione/src/versioni.ts. */
  private secondiStimatiSlide(s: SlideInScena): number {
    return stimaSecondiTesto(this.senza ? s.notes.join('\n') : `${s.title ?? ''}\n${s.text}`) + SECONDI_FISSI_PER_SLIDE;
  }

  /**
   * «Mi restano N minuti»: calcola SENZA modello quali slide (dopo quella
   * corrente) salterebbe per rientrare nel tempo indicato. La chiusura
   * (l'ultima slide originale) resta sempre tenuta, come apertura/chiusura
   * in versioni.ts. Non tocca nulla: solo una proposta nello snapshot del
   * relatore (mai nel pubblico), da confermare o annullare esplicitamente.
   */
  proponiTempoResiduo(minuti: number): CommandResult {
    if (!Number.isFinite(minuti) || minuti <= 0) return { ok: false, message: 'i minuti devono essere un numero maggiore di zero' };
    const budgetSecondi = Math.round(minuti * 60);
    const restanti = this.slides
      .map((s, i) => ({ s, numero: i + 1 }))
      .filter(({ s, numero }) => numero > this.currentIndex + 1 && !s.dalVivo && (!s.chiusa || this.percorsoAttivo?.saltate.includes(s)));
    if (restanti.length === 0) {
      this.anteprimaTempo = { minuti, secondiStimati: 0, saltate: [], raggiungibile: true, chiestoIl: Date.now() };
      this.emit('change');
      return { ok: true };
    }
    const chiusura = restanti.at(-1)!;
    const secondiChiusura = this.secondiStimatiSlide(chiusura.s);
    const raggiungibile = budgetSecondi >= secondiChiusura;
    const corpo = restanti.slice(0, -1);
    let usati = secondiChiusura;
    const tenute = new Set<number>([chiusura.numero]);
    for (const { s, numero } of corpo) {
      const secondi = this.secondiStimatiSlide(s);
      if (usati + secondi <= budgetSecondi) {
        tenute.add(numero);
        usati += secondi;
      }
    }
    const saltate = restanti.filter(({ numero }) => !tenute.has(numero)).map(({ s }) => s);
    this.anteprimaTempo = { minuti, secondiStimati: usati, saltate, raggiungibile, chiestoIl: Date.now() };
    this.emit('change');
    return { ok: true };
  }

  /** Applica l'anteprima, al posto del percorso ridotto eventualmente già attivo: `vicina()` salta le slide «chiuse». */
  confermaTempoResiduo(): CommandResult {
    if (!this.anteprimaTempo) return { ok: false, message: 'nessuna proposta da confermare' };
    for (const s of this.percorsoAttivo?.saltate ?? []) s.chiusa = false;
    for (const s of this.anteprimaTempo.saltate) s.chiusa = true;
    this.percorsoAttivo = this.anteprimaTempo;
    this.anteprimaTempo = null;
    this.emit('change');
    return { ok: true };
  }

  /** Scarta l'anteprima; se non c'è, torna dal percorso ridotto a quello completo. */
  annullaTempoResiduo(): CommandResult {
    if (this.anteprimaTempo) this.anteprimaTempo = null;
    else if (this.percorsoAttivo) {
      for (const s of this.percorsoAttivo.saltate) s.chiusa = false;
      this.percorsoAttivo = null;
    } else return { ok: false, message: 'nessuna proposta da annullare' };
    this.emit('change');
    return { ok: true };
  }

  private percorsoVisibile(): PercorsoResiduo | null {
    const p = this.anteprimaTempo ?? this.percorsoAttivo;
    return p && {
      minuti: p.minuti,
      secondiStimati: p.secondiStimati,
      daSaltare: p.saltate.map((s) => ({ numero: this.slides.indexOf(s) + 1, ...(s.title !== undefined ? { titolo: s.title } : {}) })),
      raggiungibile: p.raggiungibile,
      confermato: this.anteprimaTempo === null,
    };
  }

  /** Torna alla slide da cui si era partiti; da lì «Avanti» prosegue la presentazione. */
  tornaAlFilo(): CommandResult {
    if (this.insieme && !this.filo) return this.mostraInsieme(false);
    const index = this.filo ? this.slides.indexOf(this.filo) : -1;
    if (index === -1) return { ok: false, message: 'sei già nel filo della presentazione' };
    for (const s of this.nate) s.chiusa = true;
    this.goTo(index);
    return { ok: true };
  }

  /** Markdown Hype delle sole slide nate dal vivo e mostrate, in ordine di apparizione (con note); undefined se non ce ne sono. */
  esportaSlideDalVivo(): string | undefined {
    if (this.nate.length === 0) return undefined;
    const base = createEmptyPresentation(`${this.presentationId}-dal-vivo`, `${this.title ?? this.presentationId} (slide dal vivo)`);
    return exportHype({
      ...base,
      slides: this.nate.map((s, i) =>
        slideHype(`dal-vivo-${i + 1}`, { titolo: s.title ?? '', testo: s.text, note: s.notes.join('\n') }),
      ),
    });
  }

  /**
   * Apre un sondaggio con limiti di dimensione (anti-abuso, esposizione
   * pubblica): non lancia più un'eccezione, restituisce un risultato —
   * stesso stile di `vote()`, così il chiamante HTTP non rischia un'eccezione
   * non gestita a metà di una promise.
   */
  openPoll(question: string, options: string[]): OpenPollResult {
    if (options.length < 2) return { ok: false, reason: 'too-few-options' };
    if (options.length > MAX_POLL_OPTIONS) return { ok: false, reason: 'too-many-options' };
    if (question.length > MAX_QUESTION_LENGTH) return { ok: false, reason: 'question-too-long' };
    if (options.some((o) => o.length > MAX_OPTION_LENGTH)) return { ok: false, reason: 'option-too-long' };
    this.poll = { question, options, open: true, votes: options.map(() => 0), voters: new Set(), perIp: new Map() };
    this.emit('change');
    return { ok: true };
  }

  closePoll(): void {
    if (this.poll) this.poll.open = false;
    this.emit('change');
  }

  vote(voterId: string, optionIndex: number, ip?: string, massimoDaIp = MAX_PERSONE_PER_IP): VoteResult {
    if (!this.poll || !this.poll.open) return 'no-open-poll';
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= this.poll.options.length) {
      return 'invalid-option';
    }
    if (this.poll.voters.has(voterId)) return 'already-voted';
    if (this.poll.voters.size >= this.maxVotersPerPoll) return 'poll-full';
    if (ip !== undefined) {
      const daQui = this.poll.perIp.get(ip) ?? 0;
      if (daQui >= massimoDaIp) return 'ip-full';
      this.poll.perIp.set(ip, daQui + 1);
    }
    this.poll.voters.add(voterId);
    this.poll.votes[optionIndex] += 1;
    this.emit('change');
    return 'ok';
  }

  private pollSnapshot(): LivePollSnapshot | undefined {
    if (!this.poll) return undefined;
    const totalVotes = this.poll.votes.reduce((a, b) => a + b, 0);
    return {
      question: this.poll.question,
      options: [...this.poll.options],
      open: this.poll.open,
      votes: [...this.poll.votes],
      totalVotes,
    };
  }

  viewerSnapshot(): ViewerSnapshot {
    const tela = this.telaPubblica();
    return {
      presentationId: this.presentationId,
      currentIndex: this.currentIndex,
      totalSlides: this.slides.length,
      slide: this.slideView(this.currentIndex),
      passo: this.passo,
      aspetto: this.aspetto,
      ...(tela ? { tela } : {}),
      poll: this.pollSnapshot(),
      domande: this.domande.vistaPubblico(),
      // Il punto degli appunti non si rivela nemmeno come numero: per il pubblico lo stato non cambia mai con «Avanti».
      ...(this.senza ? { currentIndex: 0, totalSlides: 1, slide: this.slideView(0), passo: 0, senza: this.senza.vistaPubblica() } : {}),
    };
  }

  /** Le prime parole del punto che segue: il titolo se c'è, altrimenti la prima riga delle note. Solo per chi presenta. */
  inizioProssima(): string | null {
    const i = this.vicina(1);
    if (i === null) return null;
    const { title, notes } = this.slides[i];
    return title?.trim() || notes.join('\n').split('\n').map((r) => r.trim()).find(Boolean) || '…';
  }

  presenterSnapshot(now: Date = new Date()): PresenterSnapshot {
    const successiva = this.vicina(1);
    return {
      ...this.viewerSnapshot(),
      currentIndex: this.currentIndex,
      totalSlides: this.slides.length,
      slide: this.slideView(this.currentIndex),
      passo: this.passo,
      senza: this.senza?.vistaRelatore(this.currentIndex + 1, this.slides.length, this.inizioProssima()),
      domande: this.domande.vistaRelatore(now),
      filo: this.filo ? this.slides.indexOf(this.filo) + 1 : this.insieme ? this.currentIndex + 1 : null,
      insieme: this.insieme,
      slideDalVivo: this.nate.length,
      next: successiva === null ? null : this.slideView(successiva),
      notes: [...this.slides[this.currentIndex].notes],
      elapsedSeconds: Math.max(0, Math.floor((now.getTime() - this.startedAt.getTime()) / 1000)),
      percorsoResiduo: this.percorsoVisibile(),
    };
  }
}

export interface ImmagineScelta {
  file: string;
  numero: number;
}

export class TooManySessionsError extends Error {}

/** Chi segue l'apertura e la chiusura delle sale (vedi seguitoApi.ts). `chiusa` arriva una volta sola per sessione. */
export interface OsservatoreSale {
  aperta(session: LiveSession): void;
  chiusa(session: LiveSession): void;
}

/** Sessioni Live attive, una per presentazione. */
export class LiveRegistry {
  private osservatore?: OsservatoreSale;
  private readonly sessions = new Map<string, LiveSession>();
  private readonly maxSessions: number;

  constructor(maxSessions: number = MAX_SESSIONS) {
    this.maxSessions = maxSessions;
  }

  /** Vale anche per le sale già aperte. */
  osserva(osservatore: OsservatoreSale): void {
    this.osservatore = osservatore;
    for (const s of this.sessions.values()) osservatore.aperta(s);
  }

  /** Rifiuta nuove sessioni oltre il limite (anti-abuso); ricreare una sessione ESISTENTE resta sempre permesso. */
  create(params: LiveSessionParams): LiveSession {
    if (!this.sessions.has(params.presentationId) && this.sessions.size >= this.maxSessions) {
      throw new TooManySessionsError(`limite di ${this.maxSessions} sessioni Live attive raggiunto`);
    }
    const session = new LiveSession(params);
    this.delete(params.presentationId);
    this.sessions.set(params.presentationId, session);
    this.osservatore?.aperta(session);
    return session;
  }

  get(presentationId: string): LiveSession | undefined {
    return this.sessions.get(presentationId);
  }

  delete(presentationId: string): void {
    const session = this.sessions.get(presentationId);
    if (!session) return;
    session.chiudi();
    this.sessions.delete(presentationId);
    this.osservatore?.chiusa(session);
  }

  /** Ids of the open rooms. */
  aperte(): string[] {
    return [...this.sessions.keys()];
  }

  /** Quando il servizio si ferma: ogni sala si chiude come se l'avesse chiusa chi presenta. */
  chiudiTutte(): void {
    for (const id of [...this.sessions.keys()]) this.delete(id);
  }
}

export function generateRegiaToken(): string {
  return randomUUID();
}

export function generateVoterId(): string {
  return randomUUID();
}

export interface LiveCommand {
  azione:
    | 'vai-a-slide'
    | 'avanti'
    | 'indietro'
    | 'apri-sondaggio'
    | 'chiudi-sondaggio'
    | 'domanda-aggiungi'
    | 'domanda-approva'
    | 'domanda-scarta'
    | 'domande-aperte'
    | 'domande-moderazione'
    | 'slide-prepara'
    | 'slide-rifai'
    | 'slide-annulla'
    | 'slide-scarta'
    | 'slide-mostra'
    | 'vista-insieme'
    | 'vai-a-luogo'
    | 'torna-al-filo'
    | 'tempo-proponi'
    | 'tempo-conferma'
    | 'tempo-annulla'
    // Solo negli incontri senza slide (senzaSlideSala.ts).
    | 'schermo-titolo'
    | 'schermo-nero'
    | 'schermo-messaggio'
    | 'schermo-domanda'
    | 'schermo-sondaggio'
    | 'sondaggio-preparato';
  /** Per 'vai-a-slide' e 'vai-a-luogo': numero di slide 1-based (come lo direbbe un umano). */
  numero?: number;
  /** Per 'domanda-approva', 'domanda-scarta', 'slide-prepara' (domanda) e 'slide-mostra' (proposta). */
  id?: string;
  /** Per 'domande-aperte', 'domande-moderazione' e 'vista-insieme'. */
  attiva?: boolean;
  /** Per 'apri-sondaggio' e 'domanda-aggiungi'. */
  domanda?: string;
  opzioni?: string[];
  /** Per 'schermo-messaggio'. */
  testo?: string;
  /** Per 'tempo-proponi': quanti minuti restano a chi presenta. */
  minuti?: number;
}

/** Messaggi per una domanda rifiutata, uguali per pubblico e relatore. */
export const MESSAGGI_DOMANDA: Record<string, string> = {
  chiuse: 'le domande sono chiuse',
  vuota: 'scrivi una domanda',
  'troppo-lunga': `la domanda supera i ${MAX_DOMANDA_LENGTH} caratteri`,
  troppe: 'ci sono già molte domande, riprova più tardi',
  doppia: 'questa domanda c\'è già',
  'troppe-tue': 'hai raggiunto il numero massimo di domande',
};

export type CommandResult = { ok: true } | { ok: false; message: string };

/** Applica un comando di regia a una sessione; pura, testabile senza HTTP. */
export function applyLiveCommand(session: LiveSession, command: LiveCommand): CommandResult {
  const proprio = session.senza && comandoSenzaSlide(session, session.senza, command);
  if (proprio) return proprio;
  switch (command.azione) {
    case 'vai-a-slide': {
      if (typeof command.numero !== 'number' || !Number.isInteger(command.numero)) {
        return { ok: false, message: 'numero di slide mancante o non valido' };
      }
      session.goTo(command.numero - 1);
      return { ok: true };
    }
    // A sipario calato il primo tocco lo alza: la sala ritrova la slide che aveva lasciato.
    case 'avanti':
      if (!session.mano.alzaSipario()) session.next();
      return { ok: true };
    case 'indietro':
      if (!session.mano.alzaSipario()) session.prev();
      return { ok: true };
    case 'apri-sondaggio': {
      if (!command.domanda || !Array.isArray(command.opzioni) || command.opzioni.length < 2) {
        return { ok: false, message: 'il sondaggio richiede una domanda e almeno due opzioni' };
      }
      const result = session.openPoll(command.domanda, command.opzioni);
      if (!result.ok) {
        const messages: Record<string, string> = {
          'too-few-options': 'servono almeno due opzioni',
          'too-many-options': `al massimo ${MAX_POLL_OPTIONS} opzioni`,
          'question-too-long': `la domanda supera i ${MAX_QUESTION_LENGTH} caratteri consentiti`,
          'option-too-long': `un'opzione supera i ${MAX_OPTION_LENGTH} caratteri consentiti`,
        };
        return { ok: false, message: messages[result.reason] };
      }
      return { ok: true };
    }
    case 'chiudi-sondaggio':
      session.closePoll();
      return { ok: true };
    case 'domanda-aggiungi': {
      const esito = session.domande.aggiungi(typeof command.domanda === 'string' ? command.domanda : '', null);
      return esito.ok ? { ok: true } : { ok: false, message: MESSAGGI_DOMANDA[esito.motivo] };
    }
    case 'domanda-approva':
      return session.domande.approva(String(command.id));
    case 'domanda-scarta':
      return session.domande.scartaDomanda(String(command.id));
    case 'domande-aperte':
    case 'domande-moderazione': {
      if (typeof command.attiva !== 'boolean') return { ok: false, message: 'manca "attiva" (vero o falso)' };
      if (command.azione === 'domande-aperte') session.domande.impostaAperte(command.attiva);
      else session.domande.impostaModerazione(command.attiva);
      return { ok: true };
    }
    case 'slide-prepara':
      return session.domande.prepara(String(command.id));
    case 'slide-rifai':
      return session.domande.rifai();
    case 'slide-annulla':
      return session.domande.annulla();
    case 'slide-scarta':
      return session.domande.scartaProposta();
    case 'slide-mostra':
      return session.mostraProposta(command.id);
    case 'vista-insieme':
      if (typeof command.attiva !== 'boolean') return { ok: false, message: 'manca "attiva" (vero o falso)' };
      return session.mostraInsieme(command.attiva);
    case 'vai-a-luogo':
      if (!Number.isInteger(command.numero)) return { ok: false, message: 'numero di slide mancante o non valido' };
      return session.vaiALuogo(command.numero as number);
    case 'torna-al-filo':
      return session.tornaAlFilo();
    case 'tempo-proponi':
      if (typeof command.minuti !== 'number') return { ok: false, message: 'manca "minuti"' };
      return session.proponiTempoResiduo(command.minuti);
    case 'tempo-conferma':
      return session.confermaTempoResiduo();
    case 'tempo-annulla':
      return session.annullaTempoResiduo();
    default: {
      const azione = (command as { azione?: string }).azione;
      return { ok: false, message: `azione sconosciuta: ${azione ?? '(mancante)'}` };
    }
  }
}
