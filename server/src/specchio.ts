// «Demo»: il video del dispositivo di chi presenta, dal vivo, su uno o più
// schermi abbinati (schermi.ts). Logica pura, senza HTTP (specchioApi.ts).
//
// Il video va da dispositivo a schermo con WebRTC e qui non passa mai: il
// servizio inoltra solo i messaggi per collegarsi, e solo fra la regia che ha
// avviato la demo e gli schermi che ha scelto, uno per uno. Uno schermo non
// parla con un altro schermo; il pubblico non entra in nessun punto.
//
// Ogni collegamento ha un nome scelto dallo schermo, la «tratta». A ogni
// tentativo ne comincia una nuova e i messaggi di quelle vecchie si buttano.

import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

import type { PostiTurn, ServerIce } from './ice.ts';
import type { LiveSession } from './live.ts';
import type { GestoreSchermi, Schermo, Sovrapposto } from './schermi.ts';

/** Il dispositivo manda una copia del video a ognuno: oltre, una rete normale non regge. */
export const MAX_SCHERMI_DEMO = 4;
export const MAX_SDP = 20_000;
export const MAX_CANDIDATO = 512;
export const MAX_CANDIDATI_PER_MESSAGGIO = 20;
/** Messaggi in una direzione per una tratta: un collegamento normale ne usa meno di dieci. */
export const MAX_MESSAGGI_PER_TRATTA = 40;
/** E quanto pesano insieme: un collegamento normale sta sotto i 15 KB. Limita la memoria con molte sale. */
export const MAX_PESO_TRATTA = 64 * 1024;
/** Senza la regia collegata la demo si chiude: basta per una caduta di rete breve. */
export const ATTESA_REGIA_MS = 30_000;
/** Dopo tanto silenzio uno schermo ha già smesso da solo (45 secondi, schermiPagina.js): il suo collegamento si chiude e il posto TURN si libera. */
export const SCHERMO_PERSO_MS = 60_000;

export interface OpzioniSpecchi {
  attesaRegiaMs?: number;
  schermoPersoMs?: number;
  /** Assente = nessun server TURN configurato. */
  posti?: PostiTurn;
}

export type Pausa = 'fermo' | 'nero';
export type StatoRamo = 'attesa' | 'collegamento' | 'in-onda' | 'senza-audio' | 'non-supportato';
export type MotivoFine = 'fermata' | 'sostituita' | 'senza-regia' | 'senza-schermi' | 'sala-chiusa';

export interface Candidato {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string;
}

type Corpo =
  | { tipo: 'pronto'; ice: ServerIce[] }
  | { tipo: 'offerta' | 'risposta'; sdp: string }
  | { tipo: 'ice'; candidati: Candidato[] }
  | { tipo: 'rifai' };
export type Messaggio = { n: number; tratta: string } & Corpo;
export type MessaggioRegia = Messaggio & { schermo: string };

interface Ramo {
  schermo: Schermo;
  /** Collegamento in corso, scelto dallo schermo; `da` è il numero del suo primo messaggio. */
  tratta: string;
  da: number;
  coda: Messaggio[];
  ricevuti: number;
  /** Caratteri in attesa in ogni direzione, per questa tratta. */
  peso: { schermo: number; regia: number };
  stato: StatoRamo;
  /** Questo collegamento ha avuto credenziali TURN; undefined se il servizio non ha un TURN o non è ancora cominciato. */
  relay?: boolean;
}

export interface StatoSpecchioSchermo {
  id: string;
  pausa: Pausa | null;
  /** Tratta valida: una seconda finestra dello stesso schermo capisce di essere stata superata. */
  tratta: string;
  da: number;
  /** Numero dell'ultimo messaggio: cambia quando ce n'è uno da leggere. */
  n: number;
}

export interface StatoSpecchioRegia {
  id: string;
  pausa: Pausa | null;
  schermi: { id: string; nome: string; stato: StatoRamo; relay?: boolean }[];
  n: number;
  fine?: MotivoFine;
}

export type EsitoSpecchio = { ok: true; da?: number; relay?: boolean } | { ok: false; message: string; troppi?: true };

const no = (message: string): EsitoSpecchio => ({ ok: false, message });
const TRATTA = /^[0-9a-f]{16}$/;

// --- Forma dei messaggi ------------------------------------------------------

/** Solo una descrizione WebRTC di audio e video: niente canali dati, niente caratteri strani. */
export function sdpValido(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > MAX_SDP || !v.startsWith('v=0\r\n') || !v.endsWith('\r\n')) return false;
  const righe = v.slice(0, -2).split('\r\n');
  if (!righe.every((r) => /^[a-z]=[\x20-\x7e]*$/.test(r))) return false;
  const media = righe.filter((r) => r.startsWith('m='));
  return media.length >= 1 && media.length <= 2 && media.every((r) => /^m=(audio|video) \d{1,5} UDP\/TLS\/RTP\/SAVPF [\d ]+$/.test(r)) &&
    righe.some((r) => /^a=fingerprint:sha-(256|384|512) [0-9A-F:]+$/i.test(r));
}

/** Rifatti campo per campo: ciò che non è previsto non passa. Undefined = da rifiutare. */
export function candidatiValidi(v: unknown): Candidato[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_CANDIDATI_PER_MESSAGGIO) return undefined;
  const buoni: Candidato[] = [];
  for (const c of v as Record<string, unknown>[]) {
    if (!c || typeof c !== 'object') return undefined;
    const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment } = c;
    if (typeof candidate !== 'string' || candidate.length > MAX_CANDIDATO) return undefined;
    // Vuoto = «non ce ne sono altri».
    if (candidate !== '' && !/^candidate:[\w+/]{1,32} \d (udp|tcp) \d{1,10} [\w.:-]{1,255} \d{1,5} typ (host|srflx|prflx|relay)( [\x21-\x7e]+)*$/i.test(candidate)) return undefined;
    if (sdpMid !== null && !(typeof sdpMid === 'string' && /^[\w-]{0,16}$/.test(sdpMid))) return undefined;
    if (sdpMLineIndex !== null && sdpMLineIndex !== 0 && sdpMLineIndex !== 1) return undefined;
    const ufrag = typeof usernameFragment === 'string' && /^[\w+/]{1,256}$/.test(usernameFragment) ? { usernameFragment } : {};
    buoni.push({ candidate, sdpMid: sdpMid as string | null, sdpMLineIndex: sdpMLineIndex as number | null, ...ufrag });
  }
  return buoni;
}

// --- Una demo ------------------------------------------------------------------

/** Emette 'change' per la regia; gli schermi sono avvisati ognuno per sé. */
export class Specchio extends EventEmitter implements Sovrapposto {
  readonly id = randomBytes(16).toString('hex');
  readonly session: LiveSession;
  pausa: Pausa | null = null;
  fine?: MotivoFine;
  private readonly rami = new Map<string, Ramo>();
  private coda: MessaggioRegia[] = [];
  private n = 0;
  private collegamenti = 0;
  private attesa?: NodeJS.Timeout;
  private readonly attesaRegiaMs: number;
  private readonly posti?: PostiTurn;
  private readonly ronda: NodeJS.Timeout;
  private readonly allaFine: () => void;

  constructor(session: LiveSession, schermi: Schermo[], { attesaRegiaMs = ATTESA_REGIA_MS, schermoPersoMs = SCHERMO_PERSO_MS, posti }: OpzioniSpecchi, allaFine: () => void) {
    super();
    this.session = session;
    this.attesaRegiaMs = attesaRegiaMs;
    this.posti = posti;
    this.allaFine = allaFine;
    this.ronda = setInterval(() => this.togliPersi(schermoPersoMs), schermoPersoMs / 12);
    this.ronda.unref();
    for (const schermo of schermi) {
      this.rami.set(schermo.id, { schermo, tratta: '', da: 0, coda: [], ricevuti: 0, peso: { schermo: 0, regia: 0 }, stato: 'attesa' });
      schermo.sovrapposto = this;
      schermo.emit('change');
    }
    this.controllaRegia();
  }

  /** La regia che trasmette è collegata; la funzione resa la scollega. */
  collega(): () => void {
    this.collegamenti += 1;
    clearTimeout(this.attesa);
    return () => {
      this.collegamenti -= 1;
      if (this.collegamenti === 0 && !this.fine) this.controllaRegia();
    };
  }

  private controllaRegia(): void {
    clearTimeout(this.attesa);
    this.attesa = setTimeout(() => this.ferma('senza-regia'), this.attesaRegiaMs);
    this.attesa.unref();
  }

  /** Per tutti, subito: ogni schermo torna a ciò che mostrava prima. */
  ferma(motivo: MotivoFine): void {
    if (this.fine) return;
    this.fine = motivo;
    clearTimeout(this.attesa);
    clearInterval(this.ronda);
    for (const r of this.rami.values()) this.posti?.libera(r);
    const schermi = [...this.rami.values()].map((r) => r.schermo);
    this.rami.clear();
    this.coda = [];
    for (const s of schermi) this.libera(s);
    this.allaFine();
    this.emit('change');
    // Detto il motivo, il secondo avviso chiude i collegamenti senza aspettare il battito.
    setImmediate(() => this.emit('change'));
  }

  private libera(schermo: Schermo): void {
    if (schermo.sovrapposto !== this) return;
    schermo.sovrapposto = undefined;
    schermo.emit('change');
  }

  /** Uno schermo esce dalla demo: scollegato, oppure la regia gli ha dato altro da mostrare. */
  togli(schermo: Schermo): void {
    const r = this.rami.get(schermo.id);
    if (!r) return;
    this.posti?.libera(r);
    this.rami.delete(schermo.id);
    this.coda = this.coda.filter((m) => m.schermo !== schermo.id);
    this.libera(schermo);
    if (this.rami.size === 0) this.ferma('senza-schermi');
    else this.emit('change');
  }

  /** Uno schermo sparito resta nella demo e riprende da solo, ma intanto non tiene occupato nulla. */
  private togliPersi(dopoMs: number): void {
    for (const r of this.rami.values()) {
      if (r.tratta === '' || Date.now() - r.schermo.vistoIl <= dopoMs) continue;
      this.posti?.libera(r);
      this.coda = this.coda.filter((m) => m.schermo !== r.schermo.id);
      Object.assign(r, { tratta: '', da: 0, coda: [], stato: 'attesa', relay: undefined });
      r.schermo.emit('change');
      this.emit('change');
    }
  }

  metti(pausa: Pausa | null): void {
    this.pausa = pausa;
    for (const r of this.rami.values()) r.schermo.emit('change');
    this.emit('change');
  }

  perSchermo(schermo: Schermo): StatoSpecchioSchermo {
    const r = this.rami.get(schermo.id)!;
    return { id: this.id, pausa: this.pausa, tratta: r.tratta, da: r.da, n: r.coda.at(-1)?.n ?? 0 };
  }

  /** Messaggi per uno schermo successivi a `dopo`: chi si ricollega li ritrova. */
  messaggiSchermo(schermo: Schermo, dopo: number): Messaggio[] {
    return (this.rami.get(schermo.id)?.coda ?? []).filter((m) => m.n > dopo);
  }

  perRegia(): StatoSpecchioRegia {
    return {
      id: this.id,
      pausa: this.pausa,
      schermi: [...this.rami.values()].map((r) => ({ id: r.schermo.id, nome: r.schermo.nome, stato: r.stato, ...(r.relay === undefined ? {} : { relay: r.relay }) })),
      n: this.coda.at(-1)?.n ?? 0,
      ...(this.fine ? { fine: this.fine } : {}),
    };
  }

  messaggiRegia(dopo: number): MessaggioRegia[] {
    return this.coda.filter((m) => m.n > dopo);
  }

  /** Dallo schermo verso la regia. `ice` serve a «pronto»: credenziali nuove a ogni tentativo, con il TURN solo se c'è posto. */
  daSchermo(schermo: Schermo, c: Record<string, unknown>, ice: (relay: boolean) => ServerIce[]): EsitoSpecchio {
    const r = this.rami.get(schermo.id);
    if (!r) return no('nessuna demo su questo schermo');
    if (typeof c.tratta !== 'string' || !TRATTA.test(c.tratta)) return no('richiesta non valida');
    if (c.tipo === 'pronto') {
      this.coda = this.coda.filter((m) => m.schermo !== schermo.id);
      this.n += 1;
      Object.assign(r, { tratta: c.tratta, da: this.n, coda: [], ricevuti: 0, peso: { schermo: 0, regia: 0 }, stato: 'collegamento', relay: this.posti?.prendi(r) });
      this.coda.push({ n: this.n, schermo: schermo.id, tratta: r.tratta, tipo: 'pronto', ice: ice(r.relay === true) });
      schermo.emit('change');
      this.emit('change');
      return { ok: true, da: r.da, ...(r.relay === undefined ? {} : { relay: r.relay }) };
    }
    if (c.tipo === 'stato' && c.valore === 'non-supportato') {
      r.stato = 'non-supportato';
      this.emit('change');
      return { ok: true };
    }
    if (c.tratta !== r.tratta) return no('collegamento superato');
    if (c.tipo === 'stato') {
      if (c.valore !== 'in-onda' && c.valore !== 'senza-audio' && c.valore !== 'collegamento') return no('richiesta non valida');
      r.stato = c.valore;
      this.emit('change');
      return { ok: true };
    }
    const corpo = c.tipo === 'risposta' && sdpValido(c.sdp) ? { tipo: 'risposta' as const, sdp: c.sdp } : this.ice(c);
    if (!corpo) return no('richiesta non valida');
    r.ricevuti += 1;
    if (r.ricevuti > MAX_MESSAGGI_PER_TRATTA || !this.ciSta(r, 'schermo', corpo)) return { ok: false, troppi: true, message: 'troppi messaggi' };
    this.n += 1;
    this.coda.push({ n: this.n, schermo: schermo.id, tratta: r.tratta, ...corpo });
    this.emit('change');
    return { ok: true };
  }

  /** Dalla regia verso uno schermo di questa demo. */
  daRegia(c: Record<string, unknown>): EsitoSpecchio {
    const r = typeof c.schermo === 'string' ? this.rami.get(c.schermo) : undefined;
    if (!r) return no('Questo schermo non è nella demo.');
    if (c.tratta !== r.tratta || r.tratta === '') return no('collegamento superato');
    const corpo = c.azione === 'offerta' && sdpValido(c.sdp) ? { tipo: 'offerta' as const, sdp: c.sdp }
      : c.azione === 'rifai' ? { tipo: 'rifai' as const }
        : c.azione === 'ice' ? this.ice(c) : undefined;
    if (!corpo) return no('richiesta non valida');
    if (r.coda.length >= MAX_MESSAGGI_PER_TRATTA || !this.ciSta(r, 'regia', corpo)) return { ok: false, troppi: true, message: 'troppi messaggi' };
    this.n += 1;
    r.coda.push({ n: this.n, tratta: r.tratta, ...corpo });
    r.schermo.emit('change');
    return { ok: true };
  }

  private ciSta(r: Ramo, da: 'schermo' | 'regia', corpo: Corpo): boolean {
    r.peso[da] += JSON.stringify(corpo).length;
    return r.peso[da] <= MAX_PESO_TRATTA;
  }

  private ice(c: Record<string, unknown>): { tipo: 'ice'; candidati: Candidato[] } | undefined {
    const candidati = c.tipo === 'ice' || c.azione === 'ice' ? candidatiValidi(c.candidati) : undefined;
    return candidati && { tipo: 'ice', candidati };
  }
}

// --- Una demo per sala -----------------------------------------------------------

export class GestoreSpecchi {
  private readonly perSala = new Map<LiveSession, Specchio>();
  private readonly schermi: GestoreSchermi;
  private readonly opzioni: OpzioniSpecchi;

  constructor(schermi: GestoreSchermi, opzioni: OpzioniSpecchi = {}) {
    this.schermi = schermi;
    this.opzioni = opzioni;
  }

  di(session: LiveSession): Specchio | undefined {
    return this.perSala.get(session);
  }

  /** Chi chiama ha già verificato che la richiesta venga dalla regia di `session`. */
  avvia(session: LiveSession, scelti: unknown): { ok: true; specchio: Specchio } | { ok: false; message: string } {
    const ids = Array.isArray(scelti) ? [...new Set(scelti)] : [];
    if (ids.length === 0) return { ok: false, message: 'Scegli almeno uno schermo.' };
    if (ids.length > MAX_SCHERMI_DEMO) return { ok: false, message: `Al massimo ${MAX_SCHERMI_DEMO} schermi insieme.` };
    const schermi = ids.map((id) => this.schermi.schermoDi(session, id));
    if (!schermi.every((s) => s !== undefined)) return { ok: false, message: 'Uno degli schermi scelti non è più collegato alla sala.' };
    this.di(session)?.ferma('sostituita');
    const finita = () => specchio.ferma('sala-chiusa');
    const specchio = new Specchio(session, schermi, this.opzioni, () => {
      session.off('fine', finita);
      if (this.perSala.get(session) === specchio) this.perSala.delete(session);
    });
    // Prima di chi scollega gli schermi: il motivo giusto è questo.
    session.prependListener('fine', finita);
    this.perSala.set(session, specchio);
    return { ok: true, specchio };
  }
}
