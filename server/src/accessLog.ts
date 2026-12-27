// Registro delle aperture: append-only (JSON Lines). Non si riscrive né si
// tronca mai una riga esistente: ogni tentativo di apertura (concesso o
// negato) aggiunge una riga nuova.

import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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
}

export class AccessLog {
  private filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }

  append(entry: Omit<AccessLogEntry, 'at'>): AccessLogEntry {
    const full: AccessLogEntry = { at: new Date().toISOString(), ...entry };
    appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, 'utf8');
    return full;
  }

  readAll(): AccessLogEntry[] {
    if (!existsSync(this.filePath)) return [];
    const raw = readFileSync(this.filePath, 'utf8');
    return raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as AccessLogEntry);
  }
}
