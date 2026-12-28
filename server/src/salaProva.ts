// Sessione «sala di prova»: logica pura, nessun HTTP qui (stesso principio
// di live.ts e domande.ts). Indipendente da LiveSession: non tocca mai una
// sessione dal vivo in corso né ciò che vede il pubblico vero. Presenter-
// only: l'unico modo di raggiungerla è il token generato alla creazione,
// diverso dal token di regia del canale Live (sessioni separate, nessuna
// delle due condivide stato con l'altra).

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { LlmProvider } from '../../copione/src/provider.ts';
import { ModelloError } from '../../copione/src/modelli/rete.ts';
import {
  NOME_PERSONA,
  PERSONE,
  decidiInterruzione,
  generaRapportoMarkdown,
  reagisciARisposta,
  reazioneDiRiserva,
  type Interruzione,
  type MaterialePubblico,
  type VoceRegistro,
} from '../../copione/src/salaProva.ts';
import type { ParsedSlide } from './presentationContent.ts';
import {
  DEFAULT_PROVA_REAZIONE_TIMEOUT_MS,
  DEFAULT_PROVA_TIMEOUT_MS,
  DEFAULT_PROVA_TOKEN_TTL_MS,
  MAX_PROVA_ROUND_INSIEME,
  MAX_PROVA_SESSIONS,
  safeEqual,
} from './security.ts';

/** Ciò che il pubblico finto può leggere: SOLO titolo e testo, mai le note (possono contenere promemoria riservati). */
export function materialeProvaDa(title: string | undefined, slides: ParsedSlide[]): MaterialePubblico {
  return { titolo: title ?? '', slide: slides.map((s, i) => ({ numero: i + 1, titolo: s.title ?? '', testo: s.text })) };
}

export type FaseRound = 'cercando' | 'in-attesa-risposta' | 'generando-reazione' | 'errore';

export interface FaseInterruzione {
  stato: FaseRound;
  interruzione?: Interruzione;
  risposta?: string;
  errore?: string;
  secondi: number;
  tempoMassimoSecondi: number;
}

export interface ProvaSnapshot {
  presentationId: string;
  titolo: string;
  totalSlides: number;
  currentIndex: number;
  slide: { numero: number; titolo: string; testo: string };
  narrazione: string;
  /** Per questa slide il pubblico si è già espresso (al massimo un'interruzione a slide). */
  tentata: boolean;
  fase: FaseInterruzione | null;
  registro: VoceRegistro[];
  conclusa: boolean;
  modelloDisponibile: boolean;
}

interface Round {
  id: string;
  slide: number;
  stato: FaseRound;
  interruzione?: Interruzione;
  risposta?: string;
  errore?: string;
  /** Inizio e fine della fase ATTIVA (chiamata al modello in corso): l'attesa della risposta umana non conta nel tempo. */
  attivaDalMs: number;
  attivaFineMs?: number;
  controller: AbortController;
  timer?: NodeJS.Timeout;
  /**
   * Due guardie SEPARATE, una per fase attiva: evitano di processare due
   * volte lo stesso esito (timeout e risposta della promessa quasi
   * insieme). Non dicono se il round nel suo complesso è "vivo": uno
   * stato come 'in-attesa-risposta' resta pienamente attuabile (rispondi,
   * salta) anche a cercaRisolta=true, perché è proprio così che la
   * ricerca si conclude con successo.
   */
  cercaRisolta: boolean;
  reazioneRisolta: boolean;
  /** Se true, la fase in corso ha davvero chiamato il modello e va contata/decontata in roundInCorso. */
  chiamaInCorso: boolean;
}

/** Chiamate al modello in corso in tutto il processo, come MAX_PREPARAZIONI_INSIEME per le domande dal vivo. */
let roundInCorso = 0;

export type CommandResult = { ok: true } | { ok: false; message: string };

export class SalaProvaSession extends EventEmitter {
  readonly presentationId: string;
  readonly token: string;
  private readonly tokenScadeMs: number;
  private tokenRevocato = false;
  private readonly titolo: string;
  private readonly materiale: MaterialePubblico;
  private readonly provider: LlmProvider | undefined;
  private readonly timeoutMs: number;
  private readonly reazioneTimeoutMs: number;
  private currentIndex = 0;
  private readonly narrazioni = new Map<number, string>();
  private readonly tentate = new Set<number>();
  private readonly registro: VoceRegistro[] = [];
  private round: Round | null = null;
  private conclusa = false;
  private chiusa = false;

  constructor(params: {
    presentationId: string;
    slides: ParsedSlide[];
    title?: string;
    token: string;
    now?: Date;
    tokenTtlMs?: number;
    provider?: LlmProvider;
    timeoutMs?: number;
    reazioneTimeoutMs?: number;
  }) {
    super();
    if (params.slides.length === 0) throw new Error('una sala di prova richiede almeno una slide');
    this.presentationId = params.presentationId;
    this.titolo = params.title ?? '';
    this.materiale = materialeProvaDa(params.title, params.slides);
    this.token = params.token;
    this.tokenScadeMs = (params.now ?? new Date()).getTime() + (params.tokenTtlMs ?? DEFAULT_PROVA_TOKEN_TTL_MS);
    this.provider = params.provider;
    this.timeoutMs = params.timeoutMs ?? DEFAULT_PROVA_TIMEOUT_MS;
    this.reazioneTimeoutMs = params.reazioneTimeoutMs ?? DEFAULT_PROVA_REAZIONE_TIMEOUT_MS;
  }

  get totalSlides(): number {
    return this.materiale.slide.length;
  }

  get tokenScadenza(): Date {
    return new Date(this.tokenScadeMs);
  }

  isToken(token: string | undefined, now: Date = new Date()): boolean {
    if (this.tokenRevocato) return false;
    if (now.getTime() > this.tokenScadeMs) return false;
    return typeof token === 'string' && token.length > 0 && safeEqual(token, this.token);
  }

  /** Revoca immediata e irreversibile per questa sessione (incidente, link condiviso per errore). */
  revoca(): void {
    this.tokenRevocato = true;
    this.chiudi();
  }

  /** Ferma ogni chiamata in corso (sessione sostituita, tolta o token revocato). */
  chiudi(): void {
    this.chiusa = true;
    const round = this.round;
    if (round) {
      round.controller.abort();
      clearTimeout(round.timer);
      const risolta = round.stato === 'generando-reazione' ? round.reazioneRisolta : round.cercaRisolta;
      if (!risolta) {
        if (round.stato === 'generando-reazione') round.reazioneRisolta = true;
        else round.cercaRisolta = true;
        if (round.chiamaInCorso) {
          roundInCorso -= 1;
          round.chiamaInCorso = false;
        }
      }
    }
    this.round = null;
  }

  private modelloDisponibile(): boolean {
    return this.provider !== undefined && (this.provider.disponibile?.() ?? true);
  }

  private clampIndex(i: number): number {
    return Math.max(0, Math.min(this.totalSlides - 1, i));
  }

  private numeroSlideCorrente(): number {
    return this.currentIndex + 1;
  }

  private naviga(numero: number): CommandResult {
    if (this.round) return { ok: false, message: "rispondi, salta o annulla prima di cambiare slide" };
    this.currentIndex = this.clampIndex(numero - 1);
    this.emit('change');
    return { ok: true };
  }

  vaiASlide(numero: number): CommandResult {
    return this.naviga(numero);
  }

  avanti(): CommandResult {
    return this.naviga(this.currentIndex + 2);
  }

  indietro(): CommandResult {
    return this.naviga(this.currentIndex);
  }

  /** Ciò che chi presenta direbbe a voce per la slide corrente: facoltativo, si può riscrivere finché non si chiede un'interruzione. */
  narra(testo: string): CommandResult {
    this.narrazioni.set(this.currentIndex, testo);
    this.emit('change');
    return { ok: true };
  }

  private finisciRicerca(round: Round, interruzione: Interruzione | undefined, errore: string | undefined): void {
    if (round.cercaRisolta) return;
    round.cercaRisolta = true;
    if (round.chiamaInCorso) roundInCorso -= 1;
    round.chiamaInCorso = false;
    clearTimeout(round.timer);
    round.attivaFineMs = Date.now();
    if (errore) {
      round.stato = 'errore';
      round.errore = errore;
      this.emit('change');
      return;
    }
    if (!interruzione) {
      // Silenzio: il pubblico non ha trovato un dubbio solido per questa slide.
      if (this.round === round) this.round = null;
      this.emit('change');
      return;
    }
    round.interruzione = interruzione;
    round.stato = 'in-attesa-risposta';
    this.emit('change');
  }

  /** Avvia la decisione del pubblico per la slide corrente. Al massimo una per slide: una già risolta (anche in silenzio) non si ripete. */
  chiediInterruzione(): CommandResult {
    if (this.chiusa) return { ok: false, message: 'la sala di prova è chiusa' };
    if (this.conclusa) return { ok: false, message: 'la prova è conclusa: nessuna nuova interruzione' };
    if (!this.modelloDisponibile()) {
      return { ok: false, message: 'nessun modello configurato per la sala di prova: collegane uno in Impostazioni › Modelli' };
    }
    if (this.round) return { ok: false, message: "c'è già qualcosa in corso: rispondi, salta o annulla prima" };
    const numero = this.numeroSlideCorrente();
    if (this.tentate.has(numero)) {
      return { ok: false, message: 'per questa slide il pubblico si è già espresso: al massimo un\'interruzione a slide' };
    }
    if (roundInCorso >= MAX_PROVA_ROUND_INSIEME) {
      return { ok: false, message: 'troppe richieste in corso su questo servizio, riprova tra poco' };
    }

    this.tentate.add(numero);
    const round: Round = {
      id: randomUUID(),
      slide: numero,
      stato: 'cercando',
      attivaDalMs: Date.now(),
      controller: new AbortController(),
      cercaRisolta: false,
      reazioneRisolta: false,
      chiamaInCorso: true,
    };
    this.round = round;
    roundInCorso += 1;
    round.timer = setTimeout(() => {
      round.controller.abort();
      this.finisciRicerca(round, undefined, `Tempo massimo di ${Math.round(this.timeoutMs / 1000)} secondi superato. Chiudi e riprova.`);
    }, this.timeoutMs);

    const narrazione = this.narrazioni.get(this.currentIndex) ?? '';
    decidiInterruzione({ slideCorrente: numero, materiale: this.materiale, narrazione, precedenti: this.registro, provider: this.provider!, signal: round.controller.signal }).then(
      (interruzione) => this.finisciRicerca(round, interruzione ?? undefined, undefined),
      (err: unknown) => {
        if (round.cercaRisolta) return;
        // generateValidatedJson avvolge sempre l'errore vero in LlmNarrationError (vedi copione/src/llmJson.ts):
        // il ModelloError originale (se c'è) sta in `.cause`, mai nell'errore ricevuto qui direttamente.
        const causa = err instanceof Error ? err.cause : undefined;
        const leggibile = causa instanceof ModelloError ? causa.message : 'Il modello non ha risposto in modo utilizzabile. Riprova.';
        console.error('[differen-live] sala di prova, interruzione fallita:', err instanceof Error ? err.message : err);
        this.finisciRicerca(round, undefined, leggibile);
      },
    );
    this.emit('change');
    return { ok: true };
  }

  /**
   * Annulla una ricerca ancora in corso, oppure chiude (senza nuove
   * chiamate) un round finito con errore: in entrambi i casi chi presenta
   * può riprovare su questa slide. Una domanda già trovata (in attesa di
   * risposta o di reazione) non si "disfa": vale come l'unica di questa
   * slide, si risponde o si salta.
   */
  annullaInterruzione(): CommandResult {
    const round = this.round;
    if (!round) return { ok: false, message: 'nessuna ricerca o errore da annullare' };
    if (round.stato === 'in-attesa-risposta') return { ok: false, message: 'rispondi o salta prima di annullare' };
    if (round.stato === 'generando-reazione') return { ok: false, message: 'attendi la reazione (o il tempo massimo) prima di annullare' };
    // Qui lo stato è sempre 'cercando' o 'errore': entrambi usano la guardia della ricerca.
    if (!round.cercaRisolta) {
      round.cercaRisolta = true;
      round.controller.abort();
      clearTimeout(round.timer);
      if (round.chiamaInCorso) roundInCorso -= 1;
      round.chiamaInCorso = false;
    }
    this.tentate.delete(round.slide);
    this.round = null;
    this.emit('change');
    return { ok: true };
  }

  private finalizzaRisposta(round: Round, reazione: string): void {
    if (round.reazioneRisolta) return;
    round.reazioneRisolta = true;
    if (round.chiamaInCorso) roundInCorso -= 1;
    round.chiamaInCorso = false;
    clearTimeout(round.timer);
    const voce: VoceRegistro = {
      slide: round.interruzione!.slide,
      persona: round.interruzione!.persona,
      punto: round.interruzione!.punto,
      domanda: round.interruzione!.domanda,
      modifica: round.interruzione!.modifica,
      ...(round.risposta ? { risposta: round.risposta } : {}),
      reazione,
    };
    this.registro.push(voce);
    if (this.round === round) this.round = null;
    this.emit('change');
  }

  /** Risposta scritta di chi presenta: genera una breve reazione della persona che aveva interrotto. */
  rispondi(testo: string): CommandResult {
    const round = this.round;
    if (!round || round.stato !== 'in-attesa-risposta' || !round.interruzione) {
      return { ok: false, message: 'nessuna domanda in attesa di risposta' };
    }
    const risposta = testo.trim();
    if (!risposta) return this.saltaInterruzione();

    round.risposta = risposta;
    round.stato = 'generando-reazione';
    round.attivaDalMs = Date.now();
    round.attivaFineMs = undefined;

    if (roundInCorso >= MAX_PROVA_ROUND_INSIEME) {
      // Niente coda d'attesa qui: la domanda e la risposta restano comunque nel resoconto.
      this.finalizzaRisposta(round, reazioneDiRiserva(round.interruzione.persona));
      return { ok: true };
    }
    round.chiamaInCorso = true;
    roundInCorso += 1;
    round.timer = setTimeout(() => {
      round.controller.abort();
      this.finalizzaRisposta(round, reazioneDiRiserva(round.interruzione!.persona));
    }, this.reazioneTimeoutMs);

    const narrazione = this.narrazioni.get(round.slide - 1) ?? '';
    reagisciARisposta({
      interruzione: round.interruzione,
      slideCorrente: round.slide,
      materiale: this.materiale,
      narrazione,
      risposta,
      provider: this.provider!,
      signal: round.controller.signal,
    }).then(
      (reazione) => this.finalizzaRisposta(round, reazione),
      () => this.finalizzaRisposta(round, reazioneDiRiserva(round.interruzione!.persona)),
    );
    this.emit('change');
    return { ok: true };
  }

  /** Chi presenta ha risposto a voce (non trascritta) o non risponde: chiude comunque il turno, senza chiamare il modello. */
  saltaInterruzione(): CommandResult {
    const round = this.round;
    if (!round || round.stato !== 'in-attesa-risposta' || !round.interruzione) {
      return { ok: false, message: 'nessuna domanda da saltare' };
    }
    this.finalizzaRisposta(round, 'Nessuna reazione registrata: risposta data a voce, o non data.');
    return { ok: true };
  }

  /** Conclude la prova: dopo, niente nuove interruzioni; il resoconto resta scaricabile. */
  concludi(): CommandResult {
    if (this.round) return { ok: false, message: "c'è ancora qualcosa in corso: rispondi, salta o annulla prima di concludere" };
    this.conclusa = true;
    this.emit('change');
    return { ok: true };
  }

  snapshot(now: Date = new Date()): ProvaSnapshot {
    const numero = this.numeroSlideCorrente();
    const s = this.materiale.slide.find((x) => x.numero === numero)!;
    const r = this.round;
    let fase: FaseInterruzione | null = null;
    if (r) {
      const fine = r.attivaFineMs ?? now.getTime();
      fase = {
        stato: r.stato,
        ...(r.interruzione ? { interruzione: r.interruzione } : {}),
        ...(r.risposta ? { risposta: r.risposta } : {}),
        ...(r.errore ? { errore: r.errore } : {}),
        secondi: Math.max(0, Math.round((fine - r.attivaDalMs) / 100) / 10),
        tempoMassimoSecondi: Math.round((r.stato === 'generando-reazione' ? this.reazioneTimeoutMs : this.timeoutMs) / 1000),
      };
    }
    return {
      presentationId: this.presentationId,
      titolo: this.titolo,
      totalSlides: this.totalSlides,
      currentIndex: this.currentIndex,
      slide: { numero: s.numero, titolo: s.titolo, testo: s.testo },
      narrazione: this.narrazioni.get(this.currentIndex) ?? '',
      tentata: this.tentate.has(numero),
      fase,
      registro: [...this.registro],
      conclusa: this.conclusa,
      modelloDisponibile: this.modelloDisponibile(),
    };
  }

  /** Markdown del resoconto: solo formattazione, nessuna nuova chiamata al modello. Scaricabile anche a prova non conclusa. */
  esportaRapporto(): string {
    return generaRapportoMarkdown(this.titolo, [...this.registro], this.conclusa);
  }
}

export class TroppeProveError extends Error {}

/** Sale di prova attive, una per presentazione (ricrearla sulla stessa chiude la precedente). */
export class SalaProvaRegistry {
  private readonly sessioni = new Map<string, SalaProvaSession>();
  private readonly max: number;

  constructor(max: number = MAX_PROVA_SESSIONS) {
    this.max = max;
  }

  create(params: ConstructorParameters<typeof SalaProvaSession>[0]): SalaProvaSession {
    if (!this.sessioni.has(params.presentationId) && this.sessioni.size >= this.max) {
      throw new TroppeProveError(`limite di ${this.max} sale di prova attive raggiunto`);
    }
    const sessione = new SalaProvaSession(params);
    this.sessioni.get(params.presentationId)?.chiudi();
    this.sessioni.set(params.presentationId, sessione);
    return sessione;
  }

  get(presentationId: string): SalaProvaSession | undefined {
    return this.sessioni.get(presentationId);
  }

  delete(presentationId: string): void {
    this.sessioni.get(presentationId)?.chiudi();
    this.sessioni.delete(presentationId);
  }

  /** Ids of the rehearsals still usable: nobody closes them, their token expires. */
  aperte(): string[] {
    return [...this.sessioni].filter(([, s]) => s.isToken(s.token)).map(([id]) => id);
  }

  chiudiTutte(): void {
    for (const id of [...this.sessioni.keys()]) this.delete(id);
  }
}

export function generateProvaToken(): string {
  return randomUUID();
}

export interface SalaProvaCommand {
  azione:
    | 'vai-a-slide'
    | 'avanti'
    | 'indietro'
    | 'narra'
    | 'chiedi-interruzione'
    | 'annulla-interruzione'
    | 'rispondi'
    | 'salta-interruzione'
    | 'concludi';
  /** Per 'vai-a-slide': numero di slide 1-based. */
  numero?: number;
  /** Per 'narra' e 'rispondi'. */
  testo?: string;
}

/** Applica un comando a una sessione; pura, testabile senza HTTP (come applyLiveCommand). */
export function applySalaProvaCommand(session: SalaProvaSession, command: SalaProvaCommand): CommandResult {
  switch (command.azione) {
    case 'vai-a-slide':
      if (typeof command.numero !== 'number' || !Number.isInteger(command.numero)) {
        return { ok: false, message: 'numero di slide mancante o non valido' };
      }
      return session.vaiASlide(command.numero);
    case 'avanti':
      return session.avanti();
    case 'indietro':
      return session.indietro();
    case 'narra':
      return session.narra(typeof command.testo === 'string' ? command.testo : '');
    case 'chiedi-interruzione':
      return session.chiediInterruzione();
    case 'annulla-interruzione':
      return session.annullaInterruzione();
    case 'rispondi':
      return session.rispondi(typeof command.testo === 'string' ? command.testo : '');
    case 'salta-interruzione':
      return session.saltaInterruzione();
    case 'concludi':
      return session.concludi();
    default: {
      const azione = (command as { azione?: string }).azione;
      return { ok: false, message: `azione sconosciuta: ${azione ?? '(mancante)'}` };
    }
  }
}

/** Solo per i test: i nomi leggibili delle persone, riesportati qui per comodità. */
export { PERSONE, NOME_PERSONA };
