// «Vista lenti»: pagina di sola lettura per occhiali con display (o
// qualunque browser), agganciata a una sala Live con un link opaco e
// revocabile dalla regia. Logica pura, indipendente dal trasporto
// (lentiApi.ts la espone via SSE+POST). Stesso principio di schermi.ts:
// ciò che arriva alla vista lenti si costruisce qui campo per campo, mai
// passando per intero lo stato del relatore.
//
// Privacy per costruzione: il testo che la vista lenti mostra è sempre e
// solo `notes` della slide corrente — lo stesso canale che il pubblico e
// gli schermi non vedono mai (vedi THREAT-MODEL.md, "Schermi abbinati").
// Per «senza slide» (senzaSlide.ts) gli appunti SONO le note: la vista
// lenti li legge da lì senza bisogno di una struttura dati parallela, e lo
// stesso codice funziona per le presentazioni normali (note della slide).

import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { LiveSession } from './live.ts';

export const MAX_LENTI_PER_SALA = 8;
export const MAX_LENTI_TOTALI = 200;

/** Ciò che la vista lenti riceve: mai la slide HTML, mai le domande, mai il token di regia. */
export interface VistaLenti {
  titolo: string;
  /** Punto/nota corrente: solo testo, già diviso in righe da chi lo ha scritto. */
  corrente: string[];
  /** Prima riga del punto successivo, se c'è: serve a non essere colti impreparati. */
  prossimo: string | null;
  tempoSecondi: number;
  frecce: boolean;
  fine: boolean;
}

export interface Lente {
  readonly id: string;
  readonly token: string;
  readonly frecce: boolean;
  readonly creata: Date;
  revocata: boolean;
}

interface SalaLenti {
  session: LiveSession;
  lenti: Map<string, LenteInterna>;
  scadenza: NodeJS.Timeout;
  onChange: () => void;
  onFine: () => void;
}

class LenteInterna extends EventEmitter implements Lente {
  readonly id = randomBytes(6).toString('hex');
  readonly token = randomBytes(32).toString('base64url');
  readonly frecce: boolean;
  readonly creata: Date;
  revocata = false;
  constructor(frecce: boolean, creata: Date = new Date()) {
    super();
    this.frecce = frecce;
    this.creata = creata;
  }
}

/** Costruisce lo stato pubblico della vista lenti da una sessione Live: mai nient'altro che note/titolo/tempo. */
export function vistaLentiDi(session: LiveSession, lente: Pick<Lente, 'frecce'>): VistaLenti {
  const snap = session.presenterSnapshot();
  return {
    titolo: snap.slide.title ?? session.title ?? '',
    corrente: snap.notes,
    prossimo: snap.next?.title ?? (snap.next ? '…' : null),
    tempoSecondi: snap.elapsedSeconds,
    frecce: lente.frecce,
    fine: false,
  };
}

export const VISTA_LENTI_FINE: VistaLenti = { titolo: '', corrente: [], prossimo: null, tempoSecondi: 0, frecce: false, fine: true };

/** Gestisce le viste lenti di tutte le sale: creazione, revoca, scadenza con la sessione. */
export class GestoreLenti {
  private readonly sale = new Map<LiveSession, SalaLenti>();
  private readonly perToken = new Map<string, { sala: SalaLenti; lente: LenteInterna }>();
  private totali = 0;

  private salaDi(session: LiveSession): SalaLenti {
    const gia = this.sale.get(session);
    if (gia) return gia;
    const onChange = () => {
      for (const l of sala.lenti.values()) l.emit('change');
    };
    const onFine = () => this.chiudiSala(session);
    const scadenza = setTimeout(onFine, Math.min(2 ** 31 - 1, Math.max(0, session.regiaTokenExpiresAt.getTime() - Date.now())));
    scadenza.unref();
    const sala: SalaLenti = { session, lenti: new Map(), scadenza, onChange, onFine };
    session.on('change', onChange);
    session.on('fine', onFine);
    this.sale.set(session, sala);
    return sala;
  }

  private chiudiSala(session: LiveSession): void {
    const sala = this.sale.get(session);
    if (!sala) return;
    clearTimeout(sala.scadenza);
    session.off('change', sala.onChange);
    session.off('fine', sala.onFine);
    for (const l of sala.lenti.values()) this.revocaInterna(sala, l);
    this.sale.delete(session);
  }

  /** Nuovo link, dalla regia di `session`. undefined = limite raggiunto. */
  crea(session: LiveSession, frecce: boolean): Lente | undefined {
    const sala = this.salaDi(session);
    if (sala.lenti.size >= MAX_LENTI_PER_SALA || this.totali >= MAX_LENTI_TOTALI) return undefined;
    const lente = new LenteInterna(frecce);
    sala.lenti.set(lente.id, lente);
    this.perToken.set(lente.token, { sala, lente });
    this.totali += 1;
    return lente;
  }

  elenco(session: LiveSession): Lente[] {
    return [...(this.sale.get(session)?.lenti.values() ?? [])];
  }

  private revocaInterna(sala: SalaLenti, lente: LenteInterna): void {
    lente.revocata = true;
    this.perToken.delete(lente.token);
    sala.lenti.delete(lente.id);
    this.totali = Math.max(0, this.totali - 1);
    lente.emit('change');
  }

  /** La regia di `session` revoca un suo link lenti. Falso se non esiste più. */
  revoca(session: LiveSession, id: string): boolean {
    const sala = this.sale.get(session);
    const lente = sala?.lenti.get(id);
    if (!sala || !lente) return false;
    this.revocaInterna(sala, lente);
    return true;
  }

  /**
   * La sessione e la lente di un token, se il link è ancora valido (non
   * revocato, regia non scaduta). `lente` è l'emettitore vero (per
   * `startSse`, come `schermo` in schermiApi.ts): emette 'change' quando
   * cambia ciò che la vista lenti deve mostrare o quando è revocata.
   */
  daToken(token: string): { session: LiveSession; lente: Lente & EventEmitter } | undefined {
    const trovato = this.perToken.get(token);
    if (!trovato || trovato.lente.revocata) return undefined;
    const { sala, lente } = trovato;
    if (!sala.session.isRegiaToken(sala.session.regiaToken)) return undefined;
    return { session: sala.session, lente };
  }
}
