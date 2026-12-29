// La mano di chi presenta sullo schermo della sala: laser, luce, lente,
// inchiostro e sipario. Viaggia sugli stessi flussi SSE delle slide ma come
// evento a parte (`event: mano`), così un puntatore che si muove venti volte
// al secondo non rimanda ogni volta lo stato intero, e chi non lo conosce
// (app, lenti) lo ignora.
//
// Due corsie. La punta è effimera: se un messaggio si perde conta il
// prossimo. Inchiostro e sipario sono stato: portano una revisione, e chi ne
// salta una riceve tutto da capo (vedi `startSse`).

import { EventEmitter } from 'node:events';

export const LARGHEZZA = 1920;
export const ALTEZZA = 1080;
export const MAX_TRATTI = 200;
/** Coordinate (due per punto) conservate per ogni slide e per l'intera sala. */
export const MAX_COORDINATE_SLIDE = 12_000;
export const MAX_COORDINATE_SALA = 120_000;
export const MAX_COORDINATE_MESSAGGIO = 1_200;
/** Senza notizie la punta sparisce: un telefono che si spegne non lascia un punto rosso sulla slide. */
const DURATA_PUNTA_MS = 3_000;

const PUNTE = ['laser', 'luce', 'lente'] as const;
const PENNE = ['penna', 'evidenziatore'] as const;
const SIPARI = ['nero', 'bianco'] as const;

export interface Punta {
  tipo: (typeof PUNTE)[number];
  x: number;
  y: number;
}

export interface Tratto {
  id: string;
  penna: (typeof PENNE)[number];
  /** x, y, x, y… nello spazio 1920x1080 del palco. */
  punti: number[];
}

export type Sipario = (typeof SIPARI)[number] | null;

export interface StatoMano {
  tratti: Tratto[];
  sipario: Sipario;
}

export type MessaggioMano =
  | { punta: Punta | null }
  /** `prima` e `rev`: vale solo per chi era fermo alla revisione precedente. */
  | { tratto: Tratto & { da: number }; prima: string; rev: string };

/** `rev` di chi per ora non mostra la mano. */
export const SENZA_MANO = '-';

/** Ciò che un flusso SSE deve sapere per seguire la mano. `rev` cambia ogni volta che cambia `stato`. */
export interface FonteMano {
  on(evento: 'mano', cb: (m?: MessaggioMano) => void): unknown;
  off(evento: 'mano', cb: (m?: MessaggioMano) => void): unknown;
  rev(): string;
  stato(): StatoMano;
}

export type EsitoMano = { ok: true } | { ok: false; message: string };

const no = (message: string): EsitoMano => ({ ok: false, message });
const uno = <T extends string>(scelte: readonly T[], v: unknown): v is T => scelte.includes(v as T);
const oggetto = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function coordinata(v: unknown, massimo: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(massimo, Math.round(v))) : undefined;
}

export class Mano extends EventEmitter implements FonteMano {
  private revisione = 0;
  private slide: object;
  private readonly inchiostro = new Map<object, Tratto[]>();
  private coordinate = 0;
  private tenda: Sipario = null;
  private orologio?: NodeJS.Timeout;

  constructor(slide: object) {
    super();
    this.setMaxListeners(0);
    this.slide = slide;
  }

  rev(): string {
    return String(this.revisione);
  }

  stato(): StatoMano {
    return { tratti: this.tratti(), sipario: this.tenda };
  }

  get sipario(): Sipario {
    return this.tenda;
  }

  private tratti(): Tratto[] {
    return this.inchiostro.get(this.slide) ?? [];
  }

  private cambia(): void {
    this.revisione += 1;
    this.emit('mano');
  }

  /** Ogni slide ha il suo inchiostro, che si ritrova tornando indietro. */
  cambiaSlide(slide: object): void {
    if (slide === this.slide) return;
    const cera = this.tratti().length > 0;
    this.slide = slide;
    if (cera || this.tratti().length > 0) this.cambia();
  }

  alzaSipario(): boolean {
    if (this.tenda === null) return false;
    this.tenda = null;
    this.cambia();
    return true;
  }

  chiudi(): void {
    clearTimeout(this.orologio);
  }

  private togliConto(tratti: Tratto[]): void {
    for (const t of tratti) this.coordinate -= t.punti.length;
  }

  private punta(v: unknown): EsitoMano {
    let punta: Punta | null = null;
    if (v !== null) {
      const x = oggetto(v) ? coordinata(v.x, LARGHEZZA) : undefined;
      const y = oggetto(v) ? coordinata(v.y, ALTEZZA) : undefined;
      if (!oggetto(v) || !uno(PUNTE, v.tipo) || x === undefined || y === undefined) return no('punta non valida');
      punta = { tipo: v.tipo, x, y };
    }
    clearTimeout(this.orologio);
    if (punta) this.orologio = setTimeout(() => this.emit('mano', { punta: null }), DURATA_PUNTA_MS).unref();
    this.emit('mano', { punta });
    return { ok: true };
  }

  /** I punti si scrivono da `da` in poi e ciò che c'era dopo si butta: rimandare lo stesso pezzo non fa danni. */
  private tratto(v: unknown): EsitoMano {
    if (!oggetto(v) || typeof v.id !== 'string' || !/^[\w-]{1,24}$/.test(v.id) || !uno(PENNE, v.penna)) return no('tratto non valido');
    const { da, punti } = v;
    if (!Array.isArray(punti) || punti.length === 0 || punti.length % 2 !== 0 || punti.length > MAX_COORDINATE_MESSAGGIO) return no('punti non validi');
    const nuovi = punti.map((p, i) => coordinata(p, i % 2 ? ALTEZZA : LARGHEZZA));
    if (nuovi.includes(undefined)) return no('punti non validi');
    const tratti = this.tratti();
    const vecchio = tratti.find((t) => t.id === v.id);
    const lungo = vecchio?.punti.length ?? 0;
    if (typeof da !== 'number' || !Number.isInteger(da) || da < 0 || da % 2 !== 0 || da > lungo) return no('manca un pezzo del tratto');
    if (!vecchio && tratti.length >= MAX_TRATTI) return no('troppi segni su questa slide: cancellane qualcuno');
    const aggiunte = da + nuovi.length - lungo;
    const quiDentro = tratti.reduce((n, t) => n + t.punti.length, 0);
    if (aggiunte > 0 && (quiDentro + aggiunte > MAX_COORDINATE_SLIDE || this.coordinate + aggiunte > MAX_COORDINATE_SALA)) {
      return no('troppo inchiostro: cancella qualcosa');
    }
    const t = vecchio ?? { id: v.id, penna: v.penna, punti: [] };
    t.punti = [...t.punti.slice(0, da), ...(nuovi as number[])];
    this.coordinate += aggiunte;
    if (!vecchio) this.inchiostro.set(this.slide, [...tratti, t]);
    const prima = this.rev();
    this.revisione += 1;
    this.emit('mano', { tratto: { id: t.id, penna: t.penna, da, punti: nuovi as number[] }, prima, rev: this.rev() });
    return { ok: true };
  }

  /** Un messaggio della regia, già autorizzato: una o più di `punta`, `tratto`, `annulla`, `cancella`, `sipario`. */
  applica(corpo: Record<string, unknown>): EsitoMano {
    let fatto = false;
    if (corpo.sipario !== undefined) {
      if (corpo.sipario !== null && !uno(SIPARI, corpo.sipario)) return no('sipario non valido');
      if (corpo.sipario !== this.tenda) {
        this.tenda = corpo.sipario;
        this.cambia();
      }
      fatto = true;
    }
    if (corpo.annulla === true || corpo.cancella === true) {
      const tratti = this.tratti();
      const restano = corpo.cancella === true ? [] : tratti.slice(0, -1);
      if (tratti.length > 0) {
        this.togliConto(tratti.slice(restano.length));
        this.inchiostro.set(this.slide, restano);
        this.cambia();
      }
      fatto = true;
    }
    for (const [campo, applica] of [['tratto', this.tratto], ['punta', this.punta]] as const) {
      if (corpo[campo] === undefined) continue;
      const esito = applica.call(this, corpo[campo]);
      if (!esito.ok) return esito;
      fatto = true;
    }
    return fatto ? { ok: true } : no('niente da fare');
  }
}
