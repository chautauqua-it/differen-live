// Copione: cronologia dei messaggi del team di agenti + umano, salvata
// accanto alla presentazione come JSONL append-only (una riga = un
// messaggio, mai riscritta: nuove righe solo in coda).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

export type Author =
  | 'umano'
  | 'regista'
  | 'autore'
  | 'grafico'
  | 'dati'
  | 'verificatore'
  | 'cliente-difficile';

export interface SlideRef {
  slideIndex: number;
  slideId?: string;
}

export interface ScriptMessage {
  autore: Author;
  testo: string;
  ts: string; // ISO 8601
  riferimenti?: SlideRef[];
  /** numero di giro dell'orchestratore in cui il messaggio è stato scritto
   * (0 = prima di qualunque giro, es. la richiesta iniziale dell'umano). */
  giro: number;
}

/** Crea il file se non esiste (così `readTranscript` su un file nuovo non
 * fallisce), senza toccarlo se già presente. */
export function ensureTranscript(path: string): void {
  if (!existsSync(path)) writeFileSync(path, '', 'utf8');
}

export function appendMessage(path: string, message: ScriptMessage): void {
  appendFileSync(path, `${JSON.stringify(message)}\n`, 'utf8');
}

export function readTranscript(path: string): ScriptMessage[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8');
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as ScriptMessage);
}

/** Messaggi umani scritti dopo l'ultimo giro completato (quindi non ancora
 * letti da nessun ruolo): hanno precedenza al giro successivo. Un
 * messaggio umano porta il numero dell'ULTIMO giro completato al momento
 * in cui è stato scritto (vedi `addHumanMessage`); viene quindi letto solo
 * nel giro immediatamente successivo a quello, mai due volte. */
export function pendingHumanMessages(transcript: ScriptMessage[], lastCompletedGiro: number): ScriptMessage[] {
  return transcript.filter((m) => m.autore === 'umano' && m.giro === lastCompletedGiro);
}

/** Numero dell'ultimo giro DAVVERO completato (0 se nessuno). "Completato"
 * vuol dire che è arrivato fino in fondo: il Cliente difficile è SEMPRE
 * l'ultimo ruolo di un giro riuscito (vedi orchestrator.ts), quindi la sua
 * presenza è la prova che il giro non si è fermato a metà per un errore.
 *
 * Un giro interrotto da un ruolo che fallisce (LLM esterno giù, JSON non
 * valido) lascia comunque un messaggio di errore nel copione, ma SENZA
 * arrivare al Cliente difficile: non deve contare come completato, altrimenti
 * un messaggio umano in sospeso (che porta il numero dell'ultimo giro
 * completato, vedi pendingHumanMessages) resta orfano per sempre al primo
 * numero di giro libero, e il nuovo tentativo lo ignora in silenzio — bug
 * osservato davvero: un giro 3 fallito a metà faceva ripartire il retry
 * come giro 4, perdendo la richiesta umana scritta per il giro 3. */
export function lastAgentGiro(transcript: ScriptMessage[]): number {
  return transcript.reduce((max, m) => (m.autore === 'cliente-difficile' ? Math.max(max, m.giro) : max), 0);
}
