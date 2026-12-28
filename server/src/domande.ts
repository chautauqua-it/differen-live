// Domande del pubblico e preparazione della slide di risposta, dal vivo.
// Logica pura, senza HTTP (come live.ts). Due viste separate per costruzione:
// `vistaPubblico()` elenca SOLO le domande approvate; `vistaRelatore()` ha
// anche quelle in attesa e la proposta di slide con le note.

import { randomUUID } from 'node:crypto';
import type { Marchio } from '../../client/src/brand/marchio.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { ModelloError } from '../../copione/src/modelli/rete.ts';
import {
  PropostaNonVerificataError,
  preparaSlideDaDomanda,
  type Materiale,
  type SlideProposta,
} from '../../copione/src/domandaSlide.ts';
import {
  DEFAULT_PREPARAZIONE_TIMEOUT_MS,
  MAX_DOMANDA_LENGTH,
  MAX_DOMANDE_IN_ATTESA,
  MAX_DOMANDE_PER_PERSONA,
  MAX_DOMANDE_PUBBLICHE,
  MAX_PREPARAZIONI_INSIEME,
  MAX_VOTERS_PER_POLL,
} from './security.ts';

export interface DomandaPubblica {
  id: string;
  testo: string;
  voti: number;
  /** Il relatore ha già mostrato una slide di risposta. */
  risposta: boolean;
}

export interface DomandePubblico {
  aperte: boolean;
  elenco: DomandaPubblica[];
}

export interface DomandaRelatore extends DomandaPubblica {
  approvata: boolean;
  delRelatore: boolean;
}

export interface PropostaRelatore {
  id: string;
  domandaId: string;
  domanda: string;
  stato: 'in-corso' | 'pronta' | 'errore' | 'annullata';
  fase?: 'scrittura' | 'verifica';
  /** Secondi dall'avvio (in corso) o impiegati in tutto (conclusa). */
  secondi: number;
  tempoMassimoSecondi: number;
  errore?: string;
  slide?: SlideProposta;
}

export interface DomandeRelatore {
  aperte: boolean;
  moderazione: boolean;
  preparazioneDisponibile: boolean;
  elenco: DomandaRelatore[];
  proposta: PropostaRelatore | null;
}

export type EsitoDomanda =
  | { ok: true; id: string; inAttesa: boolean }
  | { ok: false; motivo: 'chiuse' | 'vuota' | 'troppo-lunga' | 'troppe' | 'doppia' | 'troppe-tue' };

export type EsitoVotoDomanda = 'ok' | 'gia-votata' | 'sconosciuta' | 'chiuse' | 'piena';

export type Esito = { ok: true } | { ok: false; message: string };

interface Domanda {
  id: string;
  testo: string;
  autore: string | null;
  approvata: boolean;
  risposta: boolean;
  votanti: Set<string>;
  ordine: number;
}

interface Proposta {
  id: string;
  domandaId: string;
  domanda: string;
  stato: PropostaRelatore['stato'];
  fase: 'scrittura' | 'verifica';
  inizioMs: number;
  fineMs?: number;
  errore?: string;
  slide?: SlideProposta;
  controller: AbortController;
  timer?: NodeJS.Timeout;
}

export interface DomandeLiveParams {
  materiale: Materiale;
  onChange: () => void;
  provider?: LlmProvider;
  /** Tempo massimo per una proposta, tutto compreso. */
  timeoutMs?: number;
  marchio?: Marchio;
}

/** Preparazioni in corso in tutto il processo: un tetto ai comandi esterni avviati insieme. */
let preparazioniInCorso = 0;

/** Testo su una riga, senza caratteri di controllo o di direzione che ingannino chi modera. */
export function pulisci(testo: string): string {
  return testo
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class DomandeLive {
  private readonly params: DomandeLiveParams;
  private readonly timeoutMs: number;
  private readonly domande = new Map<string, Domanda>();
  /** Domande inviate da ogni persona, comprese le scartate: scartare non riapre il rubinetto. */
  private readonly inviate = new Map<string, number>();
  private contatore = 0;
  private aperte = true;
  private moderazione = true;
  private proposta: Proposta | null = null;
  private chiusa = false;

  constructor(params: DomandeLiveParams) {
    this.params = params;
    this.timeoutMs = params.timeoutMs ?? DEFAULT_PREPARAZIONE_TIMEOUT_MS;
  }

  // --- Pubblico ------------------------------------------------------------

  /** `autore` null = inserita dal relatore, che è anche il moderatore: già approvata. */
  aggiungi(testoGrezzo: string, autore: string | null): EsitoDomanda {
    if (autore !== null && !this.aperte) return { ok: false, motivo: 'chiuse' };
    if (testoGrezzo.length > MAX_DOMANDA_LENGTH * 2) return { ok: false, motivo: 'troppo-lunga' };
    const testo = pulisci(testoGrezzo);
    if (testo.length < 3) return { ok: false, motivo: 'vuota' };
    if (testo.length > MAX_DOMANDA_LENGTH) return { ok: false, motivo: 'troppo-lunga' };

    const tutte = [...this.domande.values()];
    const approvata = autore === null || !this.moderazione;
    const chiave = testo.toLowerCase();
    // Una domanda in attesa di altri non si rivela: «doppia» solo se è già visibile o è della stessa persona.
    if (tutte.some((d) => d.testo.toLowerCase() === chiave && (d.approvata || d.autore === autore))) {
      return { ok: false, motivo: 'doppia' };
    }
    if (autore !== null) {
      if ((this.inviate.get(autore) ?? 0) >= MAX_DOMANDE_PER_PERSONA) return { ok: false, motivo: 'troppe-tue' };
      const simili = tutte.filter((d) => d.approvata === approvata).length;
      if (simili >= (approvata ? MAX_DOMANDE_PUBBLICHE : MAX_DOMANDE_IN_ATTESA)) return { ok: false, motivo: 'troppe' };
      this.inviate.set(autore, (this.inviate.get(autore) ?? 0) + 1);
    }

    this.contatore += 1;
    const id = randomUUID();
    this.domande.set(id, { id, testo, autore, approvata, risposta: false, votanti: new Set(), ordine: this.contatore });
    this.params.onChange();
    return { ok: true, id, inAttesa: !approvata };
  }

  vota(id: string, votante: string): EsitoVotoDomanda {
    if (!this.aperte) return 'chiuse';
    const d = this.domande.get(id);
    if (!d || !d.approvata) return 'sconosciuta';
    if (d.votanti.has(votante)) return 'gia-votata';
    if (d.votanti.size >= MAX_VOTERS_PER_POLL) return 'piena';
    d.votanti.add(votante);
    this.params.onChange();
    return 'ok';
  }

  private ordinate(): Domanda[] {
    return [...this.domande.values()].sort((a, b) => b.votanti.size - a.votanti.size || a.ordine - b.ordine);
  }

  vistaPubblico(): DomandePubblico {
    return {
      aperte: this.aperte,
      elenco: this.ordinate()
        .filter((d) => d.approvata)
        .map((d) => ({ id: d.id, testo: d.testo, voti: d.votanti.size, risposta: d.risposta })),
    };
  }

  // --- Relatore ------------------------------------------------------------

  vistaRelatore(now: Date = new Date()): DomandeRelatore {
    const p = this.proposta;
    return {
      aperte: this.aperte,
      moderazione: this.moderazione,
      preparazioneDisponibile: this.modelloDisponibile(),
      elenco: this.ordinate().map((d) => ({
        id: d.id,
        testo: d.testo,
        voti: d.votanti.size,
        risposta: d.risposta,
        approvata: d.approvata,
        delRelatore: d.autore === null,
      })),
      proposta: p && {
        id: p.id,
        domandaId: p.domandaId,
        domanda: p.domanda,
        stato: p.stato,
        ...(p.stato === 'in-corso' ? { fase: p.fase } : {}),
        secondi: Math.max(0, Math.round(((p.fineMs ?? now.getTime()) - p.inizioMs) / 100) / 10),
        tempoMassimoSecondi: Math.round(this.timeoutMs / 1000),
        ...(p.errore ? { errore: p.errore } : {}),
        ...(p.slide ? { slide: { ...p.slide } } : {}),
      },
    };
  }

  impostaAperte(attiva: boolean): void {
    this.aperte = attiva;
    this.params.onChange();
  }

  /** Riattivarla non nasconde ciò che è già pubblico: per quello c'è «Scarta». */
  impostaModerazione(attiva: boolean): void {
    this.moderazione = attiva;
    this.params.onChange();
  }

  approva(id: string): Esito {
    const d = this.domande.get(id);
    if (!d) return { ok: false, message: 'domanda non trovata' };
    d.approvata = true;
    this.params.onChange();
    return { ok: true };
  }

  /** Cancella la domanda, senza tenerne il testo. */
  scartaDomanda(id: string): Esito {
    if (!this.domande.delete(id)) return { ok: false, message: 'domanda non trovata' };
    if (this.proposta?.domandaId === id) this.togliProposta();
    this.params.onChange();
    return { ok: true };
  }

  /** Avvia la preparazione e torna subito: il risultato arriva con un 'change'. */
  prepara(domandaId: string): Esito {
    const d = this.domande.get(domandaId);
    if (!d) return { ok: false, message: 'domanda non trovata' };
    return this.avvia(d);
  }

  rifai(): Esito {
    const p = this.proposta;
    const d = p && this.domande.get(p.domandaId);
    if (!p || !d) return { ok: false, message: 'nessuna proposta da rifare' };
    return this.avvia(d, p.slide?.esito === 'presente' ? p.slide : undefined);
  }

  private modelloDisponibile(): boolean {
    const p = this.params.provider;
    return p !== undefined && (p.disponibile?.() ?? true);
  }

  private avvia(d: Domanda, precedente?: SlideProposta): Esito {
    const provider = this.params.provider;
    if (this.chiusa) return { ok: false, message: 'la sessione è chiusa' };
    if (!provider || !this.modelloDisponibile()) return { ok: false, message: 'preparazione non disponibile: nessun modello configurato su questo servizio' };
    if (this.proposta?.stato === 'in-corso') return { ok: false, message: 'una slide è già in preparazione: attendi o annulla' };
    if (preparazioniInCorso >= MAX_PREPARAZIONI_INSIEME) {
      return { ok: false, message: 'troppe slide in preparazione su questo servizio, riprova tra poco' };
    }

    const p: Proposta = {
      id: randomUUID(),
      domandaId: d.id,
      domanda: d.testo,
      stato: 'in-corso',
      fase: 'scrittura',
      inizioMs: Date.now(),
      controller: new AbortController(),
    };
    this.proposta = p;
    preparazioniInCorso += 1;
    p.timer = setTimeout(() => {
      this.concludi(p, 'errore', {
        errore: `Tempo massimo di ${Math.round(this.timeoutMs / 1000)} secondi superato. Riprova o rispondi a voce.`,
      });
    }, this.timeoutMs);

    preparaSlideDaDomanda({
      domanda: d.testo,
      materiale: this.params.materiale,
      provider,
      signal: p.controller.signal,
      precedente,
      marchio: this.params.marchio,
      onFase: (fase) => {
        if (p.stato !== 'in-corso' || p.fase === fase) return;
        p.fase = fase;
        this.params.onChange();
      },
    }).then(
      (slide) => this.concludi(p, 'pronta', { slide }),
      (err: unknown) => {
        // Gli errori dei modelli sono scritti per essere letti e non contengono mai la chiave.
        const causa = err instanceof Error ? err.cause : undefined;
        const leggibile = err instanceof PropostaNonVerificataError ? err : causa instanceof ModelloError ? causa : undefined;
        // Il dettaglio tecnico (comando, stderr) resta nel log del server; la domanda non ci finisce.
        if (!(err instanceof PropostaNonVerificataError) && p.stato === 'in-corso') {
          console.error('[differen-live] preparazione slide fallita:', err instanceof Error ? err.message : err);
        }
        this.concludi(p, 'errore', {
          errore: leggibile ? leggibile.message : 'Il modello non ha risposto in modo utilizzabile. Riprova o rispondi a voce.',
        });
      },
    );
    this.params.onChange();
    return { ok: true };
  }

  /** Unica uscita da 'in-corso': un risultato arrivato dopo annullamento o tempo scaduto viene ignorato. */
  private concludi(p: Proposta, stato: 'pronta' | 'errore' | 'annullata', dati: { slide?: SlideProposta; errore?: string } = {}): void {
    if (p.stato !== 'in-corso') return;
    p.stato = stato;
    p.fineMs = Date.now();
    p.slide = dati.slide;
    p.errore = dati.errore;
    clearTimeout(p.timer);
    preparazioniInCorso -= 1;
    if (stato !== 'pronta') p.controller.abort();
    this.params.onChange();
  }

  annulla(): Esito {
    if (this.proposta?.stato !== 'in-corso') return { ok: false, message: 'nessuna preparazione in corso' };
    this.concludi(this.proposta, 'annullata');
    return { ok: true };
  }

  private togliProposta(): void {
    const p = this.proposta;
    this.proposta = null;
    if (p) this.concludi(p, 'annullata');
  }

  scartaProposta(): Esito {
    if (!this.proposta) return { ok: false, message: 'nessuna proposta da scartare' };
    this.togliProposta();
    this.params.onChange();
    return { ok: true };
  }

  /**
   * Consegna la proposta da mostrare e la toglie dall'anteprima. L'id è
   * obbligatorio: si mostra ciò che il relatore ha visto, non una versione
   * arrivata nel frattempo.
   */
  prendiPerMostrare(propostaId: string | undefined): SlideProposta | undefined {
    const p = this.proposta;
    if (!p || p.id !== propostaId || p.stato !== 'pronta' || !p.slide) return undefined;
    const d = this.domande.get(p.domandaId);
    if (d) d.risposta = true;
    this.proposta = null;
    return p.slide;
  }

  /** Fine sessione o revoca della regia: nessuna generazione resta in corso. */
  chiudi(): void {
    this.chiusa = true;
    this.togliProposta();
  }
}
