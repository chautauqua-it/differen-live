// «Dalla sala al progetto», dati su disco: un file JSON per presentazione, con
// una voce per ogni sessione Live. Stesse regole di continuaStore.ts (0600,
// file temporaneo + rename, conservazione con cancellazione reale). Lettura,
// modifica e scrittura sono sincrone, quindi due richieste non si
// sovrappongono mai.
//
// Dati minimi: di una domanda del pubblico si salva solo il testo, mai chi
// l'ha scritta; di un sondaggio solo i totali.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { CONSERVAZIONE_GIORNI_PREDEFINITA } from './continuaStore.ts';
import { pulisci as unaRiga } from './domande.ts';

export type TipoVoce = 'promessa' | 'decisione' | 'domanda' | 'sondaggio';
export type StatoVoce = 'da-rivedere' | 'approvata' | 'scartata';

export interface VoceSeguito {
  id: string;
  /** Cresce a ogni modifica: si approva la versione che si è letta, non quella arrivata nel frattempo. */
  rev: number;
  tipo: TipoVoce;
  /** Vuoto solo per una voce segnata con un tocco e non ancora descritta: così non si può approvare. */
  testo: string;
  stato: StatoVoce;
  quando: string;
  /** Slide aperta in quel momento. Il numero può cambiare, il titolo aiuta a ritrovarla. */
  slide?: { numero: number; titolo?: string };
  responsabile?: string;
  /** AAAA-MM-GG */
  scadenza?: string;
  /** Domanda del pubblico da cui nasce, per non raccoglierla due volte. */
  domandaId?: string;
  /** Solo per i sondaggi. */
  opzioni?: { testo: string; voti: number }[];
  /** Scartata perché unita a un'altra voce. */
  unitaIn?: string;
}

export interface SessioneSeguito {
  id: string;
  iniziata: string;
  /** Presente quando la sala è stata chiusa: domande e sondaggi si raccolgono in quel momento. */
  chiusa?: string;
  voci: VoceSeguito[];
}

export interface FileSeguito {
  presentationId: string;
  conservazioneGiorni: number;
  sessioni: SessioneSeguito[];
}

/** Come sopra: un id è un nome, mai un percorso (vedi presentationContent.ts). */
const ID_PRESENTAZIONE_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,120}$/u;
export const MAX_TESTO_VOCE = 500;
export const MAX_RESPONSABILE = 80;
/** Segnate a mano in una sessione; domande e sondaggi hanno già i loro limiti. */
export const MAX_VOCI_SEGNATE = 200;
const GIORNO_MS = 24 * 60 * 60 * 1000;
const TMP_ABBANDONATO_MS = 5 * 60 * 1000;

/** Scritto per essere letto da chi presenta: mai percorsi o dettagli interni. */
export class RifiutoSeguito extends Error {
  readonly stato: number;
  constructor(messaggio: string, stato = 400) {
    super(messaggio);
    this.stato = stato;
  }
}

export interface CampiVoce {
  testo?: string;
  responsabile?: string;
  scadenza?: string;
}

function dataValida(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** Campi da una richiesta: solo quelli presenti, controllati. Una stringa vuota toglie il valore. */
export function leggiCampi(dati: Record<string, unknown>): CampiVoce {
  const campi: CampiVoce = {};
  for (const nome of ['testo', 'responsabile', 'scadenza'] as const) {
    const v = dati[nome];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw new RifiutoSeguito(`"${nome}" deve essere un testo`);
    campi[nome] = unaRiga(v);
  }
  if ((campi.testo?.length ?? 0) > MAX_TESTO_VOCE) throw new RifiutoSeguito(`il testo supera ${MAX_TESTO_VOCE} caratteri`);
  if ((campi.responsabile?.length ?? 0) > MAX_RESPONSABILE) throw new RifiutoSeguito(`il responsabile supera ${MAX_RESPONSABILE} caratteri`);
  if (campi.scadenza && !dataValida(campi.scadenza)) throw new RifiutoSeguito('la scadenza deve essere una data vera');
  return campi;
}

export function applicaCampi(voce: VoceSeguito, campi: CampiVoce): VoceSeguito {
  const nuova = { ...voce, rev: voce.rev + 1 };
  if (campi.testo !== undefined) nuova.testo = campi.testo;
  for (const nome of ['responsabile', 'scadenza'] as const) {
    if (campi[nome]) nuova[nome] = campi[nome];
    else if (campi[nome] === '') delete nuova[nome];
  }
  return nuova;
}

export function nuovaVoce(tipo: TipoVoce, campi: Partial<VoceSeguito> = {}): VoceSeguito {
  return { id: randomUUID(), rev: 1, tipo, testo: '', stato: 'da-rivedere', quando: new Date().toISOString(), ...campi };
}

export class SeguitoStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'seguito');
  }

  private percorso(presentationId: string): string {
    if (!ID_PRESENTAZIONE_RE.test(presentationId)) throw new RifiutoSeguito('id di presentazione non valido');
    return join(this.dir, `${presentationId}.json`);
  }

  /** Applica la conservazione, riscrivendo il file se qualcosa è scaduto. */
  leggi(presentationId: string, ora: number = Date.now()): FileSeguito {
    const file = this.percorso(presentationId);
    const vuoto: FileSeguito = { presentationId, conservazioneGiorni: CONSERVAZIONE_GIORNI_PREDEFINITA, sessioni: [] };
    if (!existsSync(file)) return vuoto;
    let letto: FileSeguito;
    try {
      letto = JSON.parse(readFileSync(file, 'utf8')) as FileSeguito;
      if (!Array.isArray(letto.sessioni)) throw new Error();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code) throw err;
      // A differenza delle domande, le promesse non si ricostruiscono: meglio fermarsi che riscriverci sopra.
      throw new RifiutoSeguito('il file del seguito di questa presentazione non è leggibile: ripristinalo o spostalo', 500);
    }
    const limite = ora - letto.conservazioneGiorni * GIORNO_MS;
    const sessioni = letto.sessioni.filter((s) => Date.parse(s.iniziata) >= limite);
    if (sessioni.length === letto.sessioni.length) return letto;
    const pulito = { ...letto, sessioni };
    this.scrivi(pulito);
    return pulito;
  }

  private scrivi(dati: FileSeguito): void {
    const file = this.percorso(dati.presentationId);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(dati, null, 1)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  }

  /** Conservazione su tutte le presentazioni, anche quelle che nessuno apre più. */
  pulisciTutto(ora: number = Date.now()): void {
    if (!existsSync(this.dir)) return;
    for (const nome of readdirSync(this.dir)) {
      const file = join(this.dir, nome);
      if (nome.endsWith('.tmp') && (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? ora) < ora - TMP_ABBANDONATO_MS) unlinkSync(file);
      const id = nome.slice(0, -'.json'.length);
      if (!nome.endsWith('.json') || !ID_PRESENTAZIONE_RE.test(id)) continue;
      try {
        this.leggi(id, ora);
      } catch (err) {
        // Un file rovinato non deve fermare la conservazione degli altri.
        if (!(err instanceof RifiutoSeguito)) throw err;
      }
    }
  }

  /** La sessione, vuota se non ha ancora nulla su disco. */
  sessione(presentationId: string, id: string): SessioneSeguito | undefined {
    return this.leggi(presentationId).sessioni.find((s) => s.id === id);
  }

  /** Modifica una sessione; con `base` la crea se non c'è. */
  aggiorna(presentationId: string, id: string, fn: (s: SessioneSeguito) => SessioneSeguito, base?: { iniziata: string }): SessioneSeguito {
    const dati = this.leggi(presentationId);
    const attuale = dati.sessioni.find((s) => s.id === id) ?? (base && { id, iniziata: base.iniziata, voci: [] });
    if (!attuale) throw new RifiutoSeguito('sessione non trovata: forse è scaduta o è stata eliminata', 404);
    const nuova = fn(attuale);
    this.scrivi({ ...dati, sessioni: [...dati.sessioni.filter((s) => s.id !== id), nuova] });
    return nuova;
  }

  impostaConservazione(presentationId: string, giorni: number): void {
    if (!Number.isInteger(giorni) || giorni < 1 || giorni > 3650) throw new RifiutoSeguito('i giorni di conservazione vanno da 1 a 3650');
    this.scrivi({ ...this.leggi(presentationId), conservazioneGiorni: giorni });
  }

  /** Cancellazione reale. */
  eliminaSessione(presentationId: string, id: string): void {
    const dati = this.leggi(presentationId);
    this.scrivi({ ...dati, sessioni: dati.sessioni.filter((s) => s.id !== id) });
  }
}
