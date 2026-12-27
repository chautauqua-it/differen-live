// Registro delle revoche: persistito su file JSON. Chiave = presentationId
// + recipientId. Revoca = "sparisce alla prossima apertura" (PROGETTO.md).

import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { ConfigError } from './security.ts';

interface RevocationState {
  revoked: Record<string, string>; // chiave -> ISO timestamp di revoca
}

function keyFor(presentationId: string, recipientId: string): string {
  return `${presentationId}::${recipientId}`;
}

export class RevocationStore {
  private filePath: string;
  private state: RevocationState = { revoked: {} };
  private impronta = '';

  constructor(filePath: string) {
    this.filePath = filePath;
    this.aggiorna();
  }

  /**
   * Rilegge il file quando cambia: una revoca scritta da un altro processo vale
   * alla prossima apertura. Un file illeggibile è un errore, mai «nessuna
   * revoca»: riaprirebbe in silenzio tutti i link revocati.
   */
  private aggiorna(): void {
    const s = statSync(this.filePath, { throwIfNoEntry: false });
    const impronta = s ? `${s.ino}:${s.size}:${s.mtimeMs}` : '';
    if (impronta === this.impronta) return;
    if (!s) throw new ConfigError('registro delle revoche sparito: ripristinarlo');
    let letto: RevocationState | undefined;
    try {
      letto = JSON.parse(readFileSync(this.filePath, 'utf8')) as RevocationState;
    } catch {
      // Sotto: stesso errore di un contenuto inatteso.
    }
    if (!letto?.revoked || typeof letto.revoked !== 'object' || Array.isArray(letto.revoked)) {
      throw new ConfigError('registro delle revoche illeggibile: ripristinarlo');
    }
    this.state = letto;
    this.impronta = impronta;
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, this.filePath);
  }

  revoke(presentationId: string, recipientId: string): void {
    this.aggiorna();
    this.state.revoked[keyFor(presentationId, recipientId)] = new Date().toISOString();
    this.persist();
    this.impronta = '-'; // la prossima lettura riprende il file appena scritto
  }

  isRevoked(presentationId: string, recipientId: string): boolean {
    this.aggiorna();
    return keyFor(presentationId, recipientId) in this.state.revoked;
  }

  revokedAt(presentationId: string, recipientId: string): string | undefined {
    this.aggiorna();
    return this.state.revoked[keyFor(presentationId, recipientId)];
  }
}
