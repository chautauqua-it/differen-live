// La sala «senza slide» dal vivo: che cosa è in onda (titolo e QR, sondaggio,
// domanda scelta, messaggio, nero) e i comandi per cambiarlo. Logica pura.
//
// Due viste separate per costruzione, come in domande.ts: `vistaPubblica()`
// contiene solo ciò che la sala deve vedere; appunti, numero del punto e
// sondaggi preparati stanno solo in `vistaRelatore()`.

import { randomBytes } from 'node:crypto';

import { pulisci, type DomandeLive } from './domande.ts';
import type { CommandResult, LiveCommand, LiveSession } from './live.ts';
import type { IncontroSenzaSlide, SondaggioPreparato } from './senzaSlide.ts';

/** Si legge da lontano, in un colpo d'occhio: non è il posto per un paragrafo. */
export const MAX_MESSAGGIO = 160;

export type InOnda = 'titolo' | 'sondaggio' | 'domanda' | 'messaggio' | 'nero';

export interface SenzaPubblica {
  titolo: string;
  mostra: InOnda;
  /** La domanda (approvata) o il messaggio in onda. */
  testo?: string;
  /** Cambia a ogni lancio: lo stesso sondaggio rilanciato si può rivotare. */
  lancio?: string;
}

export interface SenzaRelatore extends SenzaPubblica {
  sondaggi: SondaggioPreparato[];
  /** Id della domanda in onda. */
  domanda?: string;
  punto: number;
  punti: number;
  /** Inizio del punto successivo; null se quello corrente è l'ultimo. */
  prossimo: string | null;
}

type Scelta = { mostra: 'titolo' | 'sondaggio' | 'nero' } | { mostra: 'domanda'; id: string } | { mostra: 'messaggio'; testo: string };

export class SalaSenzaSlide {
  readonly titolo: string;
  readonly sondaggi: SondaggioPreparato[];
  private readonly domande: DomandeLive;
  private scelta: Scelta = { mostra: 'titolo' };
  private primaDelNero: Scelta = { mostra: 'titolo' };
  private lancio?: string;

  constructor(incontro: Pick<IncontroSenzaSlide, 'titolo' | 'sondaggi'>, domande: DomandeLive) {
    this.titolo = incontro.titolo;
    this.sondaggi = incontro.sondaggi;
    this.domande = domande;
  }

  manda(scelta: Scelta): void {
    this.scelta = scelta;
  }

  /** Il nero si toglie ritrovando ciò che c'era prima. */
  nero(attivo: boolean): void {
    if (attivo && this.scelta.mostra !== 'nero') {
      this.primaDelNero = this.scelta;
      this.scelta = { mostra: 'nero' };
    } else if (!attivo && this.scelta.mostra === 'nero') this.scelta = this.primaDelNero;
  }

  /** Un sondaggio nuovo va in onda subito. La funzione resa annulla, se poi il sondaggio non si apre. */
  lanciato(): () => void {
    const { lancio, scelta } = this;
    this.lancio = randomBytes(6).toString('hex');
    this.scelta = { mostra: 'sondaggio' };
    return () => Object.assign(this, { lancio, scelta });
  }

  vistaPubblica(): SenzaPubblica {
    const { titolo, scelta } = this;
    const lancio = this.lancio ? { lancio: this.lancio } : {};
    if (scelta.mostra === 'messaggio') return { titolo, mostra: 'messaggio', testo: scelta.testo, ...lancio };
    if (scelta.mostra === 'domanda') {
      // Solo dall'elenco pubblico: una domanda scartata, o mai approvata, qui non si trova.
      const domanda = this.domande.vistaPubblico().elenco.find((d) => d.id === scelta.id);
      return domanda ? { titolo, mostra: 'domanda', testo: domanda.testo, ...lancio } : { titolo, mostra: 'titolo', ...lancio };
    }
    return { titolo, mostra: scelta.mostra, ...lancio };
  }

  vistaRelatore(punto: number, punti: number, prossimo: string | null): SenzaRelatore {
    const pubblica = this.vistaPubblica();
    return {
      ...pubblica,
      ...(pubblica.mostra === 'domanda' && this.scelta.mostra === 'domanda' ? { domanda: this.scelta.id } : {}),
      sondaggi: this.sondaggi,
      punto,
      punti,
      prossimo,
    };
  }
}

/** I comandi propri di questa sala; undefined = vale il comando comune (applyLiveCommand). */
export function comandoSenzaSlide(session: LiveSession, sala: SalaSenzaSlide, c: LiveCommand): CommandResult | undefined {
  const no = (message: string): CommandResult => ({ ok: false, message });
  const fatto = (): CommandResult => {
    session.emit('change');
    return { ok: true };
  };
  const lancia = (domanda: string, opzioni: string[]): CommandResult => {
    // Prima si manda in onda: openPoll avvisa già tutti, e i telefoni devono sapere che è un lancio nuovo.
    const annulla = sala.lanciato();
    if (session.openPoll(domanda, opzioni).ok) return { ok: true };
    annulla();
    return no('sondaggio troppo lungo o con troppe opzioni');
  };
  switch (c.azione) {
    case 'schermo-titolo':
      sala.manda({ mostra: 'titolo' });
      return fatto();
    case 'schermo-nero':
      sala.nero(c.attiva !== false);
      return fatto();
    case 'schermo-messaggio': {
      const testo = typeof c.testo === 'string' && c.testo.length <= MAX_MESSAGGIO * 4 ? pulisci(c.testo) : undefined;
      if (testo === '') return no('scrivi il messaggio');
      if (testo === undefined || testo.length > MAX_MESSAGGIO) return no(`il messaggio può avere al massimo ${MAX_MESSAGGIO} caratteri`);
      sala.manda({ mostra: 'messaggio', testo });
      return fatto();
    }
    case 'schermo-domanda':
      if (!session.domande.vistaPubblico().elenco.some((d) => d.id === c.id)) return no('prima approva la domanda, poi mostrala');
      sala.manda({ mostra: 'domanda', id: c.id as string });
      return fatto();
    case 'schermo-sondaggio':
      if (!session.viewerSnapshot().poll) return no('non c’è ancora un sondaggio da mostrare');
      sala.manda({ mostra: 'sondaggio' });
      return fatto();
    case 'sondaggio-preparato': {
      const s = Number.isInteger(c.numero) ? sala.sondaggi[(c.numero as number) - 1] : undefined;
      return s ? lancia(s.domanda, s.opzioni) : no('questo sondaggio non c’è');
    }
    case 'apri-sondaggio': {
      const domanda = typeof c.domanda === 'string' ? pulisci(c.domanda) : '';
      const opzioni = Array.isArray(c.opzioni) ? c.opzioni.map((o) => (typeof o === 'string' ? pulisci(o) : '')).filter(Boolean) : [];
      if (!domanda || opzioni.length < 2) return no('servono una domanda e almeno due opzioni');
      if (new Set(opzioni).size !== opzioni.length) return no('due opzioni sono uguali');
      return lancia(domanda, opzioni);
    }
    // Qui non ci sono slide: una slide di risposta non si vedrebbe e sposterebbe gli appunti.
    case 'slide-prepara':
    case 'slide-rifai':
    case 'slide-mostra':
      return no('in un incontro senza slide la domanda si mostra sullo schermo così com’è');
    default:
      return undefined;
  }
}
