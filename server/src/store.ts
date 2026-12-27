// Registro delle revoche: persistito su file JSON. Chiave = presentationId
// + recipientId. Revoca = "sparisce alla prossima apertura" (PROGETTO.md).

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

interface RevocationState {
  revoked: Record<string, string>; // chiave -> ISO timestamp di revoca
}

function keyFor(presentationId: string, recipientId: string): string {
  return `${presentationId}::${recipientId}`;
}

export class RevocationStore {
  private filePath: string;
  private state: RevocationState;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.state = this.load();
  }

  private load(): RevocationState {
    if (!existsSync(this.filePath)) return { revoked: {} };
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.revoked) return parsed;
      return { revoked: {} };
    } catch {
      return { revoked: {} };
    }
  }

  private persist(): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  revoke(presentationId: string, recipientId: string): void {
    this.state.revoked[keyFor(presentationId, recipientId)] = new Date().toISOString();
    this.persist();
  }

  isRevoked(presentationId: string, recipientId: string): boolean {
    return keyFor(presentationId, recipientId) in this.state.revoked;
  }

  revokedAt(presentationId: string, recipientId: string): string | undefined {
    return this.state.revoked[keyFor(presentationId, recipientId)];
  }
}
