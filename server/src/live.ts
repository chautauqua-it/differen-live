// Canale Live: presentatore (regia) + pubblico, logica pura indipendente
// dal trasporto (lo stesso principio di service.ts). `httpServer.ts` la
// espone via SSE (spettatori/regia) e POST (comandi, voto): vedi README
// "Canale Live" per la scelta SSE+POST al posto di WebSocket.

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ParsedSlide } from './presentationContent.ts';
import {
  DEFAULT_REGIA_TOKEN_TTL_MS,
  MAX_OPTION_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_QUESTION_LENGTH,
  MAX_SESSIONS,
  MAX_VOTERS_PER_POLL,
} from './security.ts';

export interface LiveSlideView {
  index: number;
  title?: string;
  text: string;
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
}

export interface PresenterSnapshot extends ViewerSnapshot {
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
}

/** Una sessione Live di una presentazione: slide corrente, sondaggio, token di regia. */
export class LiveSession extends EventEmitter {
  readonly presentationId: string;
  readonly regiaToken: string;
  readonly startedAt: Date;
  private readonly slides: ParsedSlide[];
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
    this.slides = params.slides;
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
  }

  get regiaTokenExpiresAt(): Date {
    return new Date(this.regiaTokenExpiresAtMs);
  }

  private clampIndex(index: number): number {
    return Math.max(0, Math.min(this.slides.length - 1, index));
  }

  private slideView(index: number): LiveSlideView {
    const slide = this.slides[index];
    return { index, title: slide.title, text: slide.text };
  }

  goTo(index: number): void {
    this.currentIndex = this.clampIndex(index);
    this.emit('change');
  }

  next(): void {
    this.goTo(this.currentIndex + 1);
  }

  prev(): void {
    this.goTo(this.currentIndex - 1);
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
    };
  }

  presenterSnapshot(now: Date = new Date()): PresenterSnapshot {
    const hasNext = this.currentIndex + 1 < this.slides.length;
    return {
      ...this.viewerSnapshot(),
      next: hasNext ? this.slideView(this.currentIndex + 1) : null,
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
    this.sessions.set(params.presentationId, session);
    return session;
  }

  get(presentationId: string): LiveSession | undefined {
    return this.sessions.get(presentationId);
  }

  delete(presentationId: string): void {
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
  azione: 'vai-a-slide' | 'avanti' | 'indietro' | 'apri-sondaggio' | 'chiudi-sondaggio';
  /** Per 'vai-a-slide': numero di slide 1-based (come lo direbbe un umano). */
  numero?: number;
  /** Per 'apri-sondaggio'. */
  domanda?: string;
  opzioni?: string[];
}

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
    default: {
      const azione = (command as { azione?: string }).azione;
      return { ok: false, message: `azione sconosciuta: ${azione ?? '(mancante)'}` };
    }
  }
}
