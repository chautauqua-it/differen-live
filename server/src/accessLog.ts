// Registro delle aperture: append-only (JSON Lines). Non si riscrive né si
// tronca mai una riga esistente: ogni tentativo di apertura (concesso o
// negato) aggiunge una riga nuova.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { RateLimiter } from './security.ts';

/** Link non validi registrati al minuto: li può mandare chiunque, e non devono riempire il disco. */
export const MAX_RIFIUTI_AL_MINUTO = 60;

export interface AccessLogEntry {
  at: string; // ISO 8601
  /** Tipo di accesso: vista nel browser o scaricamento del PDF marchiato.
   * Assente nelle righe scritte prima di questo campo: equivale a 'view'. */
  type?: 'view' | 'pdf';
  presentationId: string;
  recipientId: string;
  result: 'opened' | 'denied' | 'revoked';
  reason?: string;
  /** Solo per type 'pdf' con result 'opened': codice copia univoco del marchio. */
  copyCode?: string;
  /** Link non validi arrivati prima di questa riga e solo contati (vedi MAX_RIFIUTI_AL_MINUTO). */
  omessi?: number;
}

function leggiRiga(riga: string): AccessLogEntry | undefined {
  try {
    return (JSON.parse(riga) as AccessLogEntry | null) ?? undefined;
  } catch {
    return undefined;
  }
}

export class AccessLog {
  private filePath: string;
  private readonly rifiuti = new RateLimiter(MAX_RIFIUTI_AL_MINUTO, 60_000);
  private omessi = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }

  append(entry: Omit<AccessLogEntry, 'at'>): AccessLogEntry {
    const full: AccessLogEntry = { at: new Date().toISOString(), ...entry };
    // Solo i link non riconosciuti: aperture, PDF e revoche si scrivono sempre.
    if (entry.result === 'denied' && entry.recipientId === 'unknown') {
      if (!this.rifiuti.check('').allowed) {
        this.omessi += 1;
        return full;
      }
      if (this.omessi > 0) full.omessi = this.omessi;
      this.omessi = 0;
    }
    appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, { encoding: 'utf8', mode: 0o600 });
    return full;
  }

  readAll(): AccessLogEntry[] {
    return [...this.entries()];
  }

  /** Una riga alla volta, senza tenere il file in memoria. Una riga interrotta a metà si salta. */
  *entries(): Generator<AccessLogEntry> {
    if (!existsSync(this.filePath)) return;
    const fd = openSync(this.filePath, 'r');
    try {
      const pezzo = Buffer.alloc(64 * 1024);
      const testo = new StringDecoder('utf8');
      let resto = '';
      for (let n = readSync(fd, pezzo); n > 0; n = readSync(fd, pezzo)) {
        const righe = (resto + testo.write(pezzo.subarray(0, n))).split('\n');
        resto = righe.pop()!;
        for (const riga of righe) {
          const voce = leggiRiga(riga);
          if (voce) yield voce;
        }
      }
      const ultima = leggiRiga(resto);
      if (ultima) yield ultima;
    } finally {
      closeSync(fd);
    }
  }
}
