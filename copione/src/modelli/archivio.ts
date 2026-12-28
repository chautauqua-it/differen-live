// Collegamenti, scelte e limiti su file; consumi in un registro a parte.
// Le chiavi sono cifrate a riposo (AES-256-GCM) con un segreto che arriva
// dall'ambiente e non sta mai nel file. Ogni chiave è legata al suo
// collegamento e al suo indirizzo: spostarla nel file la rende illeggibile.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ModelloError } from './rete.ts';
import type { Consumo, TipoApi } from './fornitori.ts';

export const MIN_SEGRETO_BYTE = 32;
export const COMPITI = ['scrittura', 'verifica', 'dal-vivo', 'sala-prova', 'versioni', 'dopo-incontro', 'seguito'] as const;
export type Compito = (typeof COMPITI)[number];

interface ChiaveCifrata {
  sale: string;
  iv: string;
  tag: string;
  dati: string;
}

export interface Collegamento {
  id: string;
  nome: string;
  tipo: TipoApi;
  indirizzo: string;
  modello: string;
  /** Ricavato dall'indirizzo al salvataggio, ricontrollato a ogni richiesta. */
  dove: 'casa' | 'fuori';
  chiave?: ChiaveCifrata;
}

export interface Configurazione {
  versione: 1;
  collegamenti: Collegamento[];
  predefinito: string | null;
  compiti: Partial<Record<Compito, string>>;
  riserva: string | null;
  limiti: {
    /** null = tutti; altrimenti 'casa', 'comando' o nomi di host. */
    ammessi: string[] | null;
    /** Token per presentazione; null = nessun tetto. */
    tetto: number | null;
  };
}

const vuota = (): Configurazione => ({
  versione: 1,
  collegamenti: [],
  predefinito: null,
  compiti: {},
  riserva: null,
  limiti: { ammessi: null, tetto: null },
});

const legame = (c: Pick<Collegamento, 'id' | 'tipo' | 'indirizzo' | 'dove'>) =>
  Buffer.from(JSON.stringify(['differen-live/chiave/1', c.id, c.tipo, c.indirizzo, c.dove]), 'utf8');

const derivata = (segreto: string, sale: Buffer) =>
  Buffer.from(hkdfSync('sha256', segreto, sale, 'differen-live/modelli', 32));

export class ArchivioModelli {
  private readonly file: string;
  private readonly fileConsumi: string;
  private readonly segreto: string | undefined;

  constructor(cartella: string, segreto?: string) {
    this.file = join(cartella, 'modelli.json');
    this.fileConsumi = join(cartella, 'modelli-consumi.jsonl');
    this.segreto = segreto && Buffer.byteLength(segreto, 'utf8') >= MIN_SEGRETO_BYTE ? segreto : undefined;
  }

  get puoCifrare(): boolean {
    return this.segreto !== undefined;
  }

  leggi(): Configurazione {
    if (!existsSync(this.file)) return vuota();
    let letto: Configurazione;
    try {
      letto = JSON.parse(readFileSync(this.file, 'utf8')) as Configurazione;
    } catch {
      letto = undefined as never;
    }
    // Un file rovinato non si sovrascrive in silenzio: ci sono dentro le chiavi.
    if (!letto || letto.versione !== 1 || !Array.isArray(letto.collegamenti) || !letto.compiti || !letto.limiti) {
      throw new ModelloError('configurazione', 'Il file delle impostazioni dei modelli non è leggibile: ripristinalo o spostalo.');
    }
    return letto;
  }

  scrivi(c: Configurazione): void {
    this.preparaCartella();
    const provvisorio = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(provvisorio, `${JSON.stringify(c, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(provvisorio, this.file);
  }

  private preparaCartella(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
  }

  // --- Chiavi ---------------------------------------------------------------

  cifra(chiave: string, c: Pick<Collegamento, 'id' | 'tipo' | 'indirizzo' | 'dove'>): ChiaveCifrata {
    if (!this.segreto) {
      throw new ModelloError('configurazione', `Le chiavi si salvano solo cifrate, e manca il segreto per farlo: imposta DIFFEREN_LIVE_MODELLI_SECRET (almeno ${MIN_SEGRETO_BYTE} byte) nell’ambiente del servizio e riavvialo.`);
    }
    const sale = randomBytes(16);
    const iv = randomBytes(12);
    const cifratore = createCipheriv('aes-256-gcm', derivata(this.segreto, sale), iv);
    cifratore.setAAD(legame(c));
    const dati = Buffer.concat([cifratore.update(chiave, 'utf8'), cifratore.final()]);
    return {
      sale: sale.toString('base64'),
      iv: iv.toString('base64'),
      tag: cifratore.getAuthTag().toString('base64'),
      dati: dati.toString('base64'),
    };
  }

  /** Solo per la richiesta al fornitore. */
  decifra(c: Collegamento): string | undefined {
    if (!c.chiave) return undefined;
    if (!this.segreto) {
      throw new ModelloError('configurazione', 'La chiave di questo modello è cifrata e manca DIFFEREN_LIVE_MODELLI_SECRET nell’ambiente.');
    }
    try {
      const b = (s: string) => Buffer.from(s, 'base64');
      const d = createDecipheriv('aes-256-gcm', derivata(this.segreto, b(c.chiave.sale)), b(c.chiave.iv), { authTagLength: 16 });
      d.setAAD(legame(c));
      d.setAuthTag(b(c.chiave.tag));
      return Buffer.concat([d.update(b(c.chiave.dati)), d.final()]).toString('utf8');
    } catch {
      throw new ModelloError('configurazione', 'La chiave salvata non si può leggere (il segreto è cambiato o il file è stato modificato): inseriscila di nuovo.');
    }
  }

  // --- Consumi ----------------------------------------------------------------

  private cacheConsumi: { impronta: string; totali: Map<string, TotaleConsumi> } | undefined;

  /** Senza `consumo` il fornitore non l'ha dichiarato: si conta la chiamata, il tetto non può valere. */
  registraConsumo(presentazione: string, compito: Compito, consumo: Consumo | undefined): void {
    this.preparaCartella();
    const riga = { presentazione, compito, ts: new Date().toISOString(), ...(consumo ?? {}) };
    appendFileSync(this.fileConsumi, `${JSON.stringify(riga)}\n`, { encoding: 'utf8', mode: 0o600 });
  }

  /** Riletto quando il file cambia: copione e servizio possono scriverci insieme. */
  consumi(): Map<string, TotaleConsumi> {
    if (!existsSync(this.fileConsumi)) return new Map();
    const s = statSync(this.fileConsumi);
    const impronta = `${s.ino}:${s.size}`;
    if (this.cacheConsumi?.impronta === impronta) return this.cacheConsumi.totali;
    const totali = new Map<string, TotaleConsumi>();
    for (const riga of readFileSync(this.fileConsumi, 'utf8').split('\n')) {
      let r: { presentazione?: unknown; ingresso?: unknown; uscita?: unknown };
      try {
        r = JSON.parse(riga) ?? {};
      } catch {
        continue;
      }
      if (typeof r.presentazione !== 'string') continue;
      const t = totali.get(r.presentazione) ?? { chiamate: 0, nonDichiarate: 0, ingresso: 0, uscita: 0 };
      t.chiamate += 1;
      if (typeof r.ingresso === 'number' && typeof r.uscita === 'number') {
        t.ingresso += r.ingresso;
        t.uscita += r.uscita;
      } else t.nonDichiarate += 1;
      totali.set(r.presentazione, t);
    }
    this.cacheConsumi = { impronta, totali };
    return totali;
  }

  /** Permessi stretti anche su file creati o copiati a mano. */
  stringiPermessi(): void {
    for (const f of [this.file, this.fileConsumi]) if (existsSync(f)) chmodSync(f, 0o600);
  }
}

export interface TotaleConsumi {
  chiamate: number;
  nonDichiarate: number;
  ingresso: number;
  uscita: number;
}
