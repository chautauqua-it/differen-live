// Canale Live: presentatore (regia) + pubblico, logica pura indipendente
// dal trasporto (lo stesso principio di service.ts). `httpServer.ts` la
// espone via SSE (spettatori/regia) e POST (comandi, voto): vedi README
// "Canale Live" per la scelta SSE+POST al posto di WebSocket.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { fontiDichiarate, slideHype, type Materiale } from '../../copione/src/domandaSlide.ts';
import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import { exportHype } from '../../client/src/hype/hype.ts';
import { DomandeLive, type DomandePubblico, type DomandeRelatore } from './domande.ts';
import type { ParsedSlide } from './presentationContent.ts';
import {
  DEFAULT_REGIA_TOKEN_TTL_MS,
  MAX_DOMANDA_LENGTH,
  MAX_OPTION_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_QUESTION_LENGTH,
  MAX_SESSIONS,
  MAX_SLIDE_DAL_VIVO,
  MAX_VOTERS_PER_POLL,
} from './security.ts';

export interface LiveSlideView {
  index: number;
  title?: string;
  text: string;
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
  poll?: LivePollSnapshot;
  /** Solo domande approvate. */
  domande: DomandePubblico;
}

export interface PresenterSnapshot extends Omit<ViewerSnapshot, 'domande'> {
  /** Anche domande in attesa e proposta di slide: mai esposto al pubblico. */
  domande: DomandeRelatore;
  /** Numero (1-based) della slide a cui riporta «Torna al filo», se si è su una slide nata dal vivo. */
  filo: number | null;
  /** Slide nate dal vivo mostrate finora (esportabili). */
  slideDalVivo: number;
  next: LiveSlideView | null;
  /** Note del relatore della slide corrente; mai esposte al pubblico. */
  notes: string[];
  elapsedSeconds: number;
}

export type VoteResult = 'ok' | 'already-voted' | 'no-open-poll' | 'invalid-option' | 'poll-full';

export type OpenPollResult =
  | { ok: true }
  | { ok: false; reason: 'too-few-options' | 'too-many-options' | 'question-too-long' | 'option-too-long' };

interface InternalPoll {
  question: string;
  options: string[];
  open: boolean;
  votes: number[];
  voters: Set<string>;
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
}

/** Slide in sequenza: originale, oppure nata dal vivo. */
interface SlideInScena extends ParsedSlide {
  dalVivo?: true;
  /** Già chiusa con «Torna al filo»: avanti/indietro la saltano. */
  chiusa?: boolean;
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
  private readonly title: string | undefined;
  readonly domande: DomandeLive;
  private filo: SlideInScena | null = null;
  /** Slide dal vivo nell'ordine in cui sono state mostrate. */
  private readonly nate: SlideInScena[] = [];
  private readonly regiaTokenExpiresAtMs: number;
  private readonly maxVotersPerPoll: number;
  private regiaTokenRevoked = false;
  private currentIndex = 0;
  private poll?: InternalPoll;

  constructor(params: LiveSessionParams) {
    super();
    if (params.slides.length === 0) {
      throw new Error('una sessione Live richiede almeno una slide');
    }
    this.presentationId = params.presentationId;
    this.slides = [...params.slides];
    this.title = params.title;
    this.domande = new DomandeLive({
      materiale: materialeDa(params.title, params.slides),
      provider: params.domandaProvider,
      timeoutMs: params.preparazioneTimeoutMs,
      onChange: () => this.emit('change'),
    });
    this.regiaToken = params.regiaToken;
    this.startedAt = params.now ?? new Date();
    this.regiaTokenExpiresAtMs = this.startedAt.getTime() + (params.regiaTokenTtlMs ?? DEFAULT_REGIA_TOKEN_TTL_MS);
    this.maxVotersPerPoll = params.maxVotersPerPoll ?? MAX_VOTERS_PER_POLL;
  }

  /**
   * Confronto a tempo costante non necessario qui: il token è generato per
   * sessione, non un segreto a lungo termine come il secret HMAC. Controlla
   * anche scadenza (TTL, default 8h) e revoca esplicita — esposizione
   * pubblica: un token leaked non deve restare valido per sempre.
   */
  isRegiaToken(token: string | undefined, now: Date = new Date()): boolean {
    if (this.regiaTokenRevoked) return false;
    if (now.getTime() > this.regiaTokenExpiresAtMs) return false;
    return typeof token === 'string' && token.length > 0 && token === this.regiaToken;
  }

  /** Revoca immediata del token di regia (es. incidente, token condiviso per errore). Irreversibile per questa sessione. */
  revokeRegiaToken(): void {
    this.regiaTokenRevoked = true;
    this.chiudi();
  }

  /** Ferma ogni preparazione in corso (sessione sostituita, tolta o regia revocata). */
  chiudi(): void {
    this.domande.chiudi();
  }

  get regiaTokenExpiresAt(): Date {
    return new Date(this.regiaTokenExpiresAtMs);
  }

  private clampIndex(index: number): number {
    return Math.max(0, Math.min(this.slides.length - 1, index));
  }

  private slideView(index: number): LiveSlideView {
    const slide = this.slides[index];
    return { index, title: slide.title, text: slide.text, ...(slide.dalVivo ? { dalVivo: true as const } : {}) };
  }

  goTo(index: number): void {
    this.currentIndex = this.clampIndex(index);
    // Tornati su una slide della presentazione, il filo è già ripreso.
    if (!this.slides[this.currentIndex].dalVivo) this.filo = null;
    this.emit('change');
  }

  /** Prima slide percorribile in una direzione, saltando quelle dal vivo già chiuse. */
  private vicina(passo: 1 | -1): number | null {
    for (let i = this.currentIndex + passo; i >= 0 && i < this.slides.length; i += passo) {
      if (!this.slides[i].chiusa) return i;
    }
    return null;
  }

  next(): void {
    this.goTo(this.vicina(1) ?? this.currentIndex);
  }

  prev(): void {
    this.goTo(this.vicina(-1) ?? this.currentIndex);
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
      index,
      title: proposta.titolo,
      text: proposta.testo,
      notes: proposta.note ? [proposta.note] : [],
      dalVivo: true,
    };
    this.slides.splice(index, 0, nuova);
    this.nate.push(nuova);
    this.goTo(index);
    this.filo = filo;
    this.emit('change');
    return { ok: true };
  }

  /** Torna alla slide da cui si era partiti; da lì «Avanti» prosegue la presentazione. */
  tornaAlFilo(): CommandResult {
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
    this.poll = { question, options, open: true, votes: options.map(() => 0), voters: new Set() };
    this.emit('change');
    return { ok: true };
  }

  closePoll(): void {
    if (this.poll) this.poll.open = false;
    this.emit('change');
  }

  vote(voterId: string, optionIndex: number): VoteResult {
    if (!this.poll || !this.poll.open) return 'no-open-poll';
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= this.poll.options.length) {
      return 'invalid-option';
    }
    if (this.poll.voters.has(voterId)) return 'already-voted';
    if (this.poll.voters.size >= this.maxVotersPerPoll) return 'poll-full';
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
    return {
      presentationId: this.presentationId,
      currentIndex: this.currentIndex,
      totalSlides: this.slides.length,
      slide: this.slideView(this.currentIndex),
      poll: this.pollSnapshot(),
      domande: this.domande.vistaPubblico(),
    };
  }

  presenterSnapshot(now: Date = new Date()): PresenterSnapshot {
    const successiva = this.vicina(1);
    return {
      ...this.viewerSnapshot(),
      domande: this.domande.vistaRelatore(now),
      filo: this.filo ? this.slides.indexOf(this.filo) + 1 : null,
      slideDalVivo: this.nate.length,
      next: successiva === null ? null : this.slideView(successiva),
      notes: [...this.slides[this.currentIndex].notes],
      elapsedSeconds: Math.max(0, Math.floor((now.getTime() - this.startedAt.getTime()) / 1000)),
    };
  }
}

export class TooManySessionsError extends Error {}

/** Sessioni Live attive, una per presentazione. */
export class LiveRegistry {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly maxSessions: number;

  constructor(maxSessions: number = MAX_SESSIONS) {
    this.maxSessions = maxSessions;
  }

  /** Rifiuta nuove sessioni oltre il limite (anti-abuso); ricreare una sessione ESISTENTE resta sempre permesso. */
  create(params: LiveSessionParams): LiveSession {
    if (!this.sessions.has(params.presentationId) && this.sessions.size >= this.maxSessions) {
      throw new TooManySessionsError(`limite di ${this.maxSessions} sessioni Live attive raggiunto`);
    }
    const session = new LiveSession(params);
    this.sessions.get(params.presentationId)?.chiudi();
    this.sessions.set(params.presentationId, session);
    return session;
  }

  get(presentationId: string): LiveSession | undefined {
    return this.sessions.get(presentationId);
  }

  delete(presentationId: string): void {
    this.sessions.get(presentationId)?.chiudi();
    this.sessions.delete(presentationId);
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
    | 'torna-al-filo';
  /** Per 'vai-a-slide': numero di slide 1-based (come lo direbbe un umano). */
  numero?: number;
  /** Per 'domanda-approva', 'domanda-scarta', 'slide-prepara' (domanda) e 'slide-mostra' (proposta). */
  id?: string;
  /** Per 'domande-aperte' e 'domande-moderazione'. */
  attiva?: boolean;
  /** Per 'apri-sondaggio' e 'domanda-aggiungi'. */
  domanda?: string;
  opzioni?: string[];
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
  switch (command.azione) {
    case 'vai-a-slide': {
      if (typeof command.numero !== 'number' || !Number.isInteger(command.numero)) {
        return { ok: false, message: 'numero di slide mancante o non valido' };
      }
      session.goTo(command.numero - 1);
      return { ok: true };
    }
    case 'avanti':
      session.next();
      return { ok: true };
    case 'indietro':
      session.prev();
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
    case 'torna-al-filo':
      return session.tornaAlFilo();
    default: {
      const azione = (command as { azione?: string }).azione;
      return { ok: false, message: `azione sconosciuta: ${azione ?? '(mancante)'}` };
    }
  }
}
