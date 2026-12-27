// Incanala l'output di un LlmProvider nel SOLO campo di testo previsto: il
// messaggio di chat che un ruolo scrive nel copione (vedi commento in testa
// a provider.ts). Non tocca mai la Presentation: le decisioni che
// modificano slide/blocchi restano calcolate dal codice deterministico del
// ruolo, PRIMA di chiamare l'LLM. Qui si fa solo "narrazione" di un
// riassunto già deciso, con un limite di lunghezza e un errore leggibile se
// la chiamata fallisce.

import type { LlmProvider } from './provider.ts';

/** Limite di lunghezza del messaggio di chat dopo la narrazione LLM. Un
 * numero generoso ma non illimitato: resta una riga di chat, non un
 * capitolo, e non esplode il copione.jsonl. */
export const MAX_MESSAGE_LENGTH = 600;

export interface NarrateOptions {
  provider: LlmProvider;
  system: string;
  /** Riassunto deterministico di quello che il ruolo ha già deciso/fatto.
   * È SEMPRE la prima riga del prompt: il FakeDeterministicProvider lo
   * restituisce tale e quale (serve per i test), un LLM vero lo riprende
   * per scrivere una riga di chat più naturale senza inventare fatti
   * diversi. */
  summary: string;
  /** Righe di contesto aggiuntive per l'LLM (facoltative). */
  contesto?: string;
  giro: number;
}

/** Errore sollevato quando la generazione del messaggio fallisce (comando
 * esterno non disponibile, timeout, output non valido). Il chiamante
 * (orchestratore) lo intercetta per fermare il giro con un errore leggibile
 * nel copione, senza scrivere un file Hype a metà. */
export class LlmNarrationError extends Error {}

export async function narrate(opts: NarrateOptions): Promise<string> {
  const promptLines = [opts.summary];
  if (opts.contesto && opts.contesto.trim().length > 0) {
    promptLines.push('', opts.contesto.trim());
  }
  promptLines.push(
    '',
    `Giro numero ${opts.giro}. Riscrivi la riga sopra come UN messaggio di chat breve (massimo ${MAX_MESSAGE_LENGTH} caratteri), in italiano, in prima persona, rivolto al resto della squadra. Non aggiungere fatti, numeri o fonti diversi da quelli già scritti sopra. Niente markdown, niente elenchi puntati, una sola riga.`,
  );
  const prompt = promptLines.join('\n');

  let raw: string;
  try {
    raw = await opts.provider.generate({ system: opts.system, prompt });
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new LlmNarrationError(`generazione del messaggio fallita (provider "${opts.provider.name}"): ${cause}`, { cause: err });
  }

  const trimmed = raw.trim();
  const finalText = trimmed.length > 0 ? trimmed : opts.summary;
  if (finalText.length <= MAX_MESSAGE_LENGTH) return finalText;
  return `${finalText.slice(0, MAX_MESSAGE_LENGTH - 1)}…`;
}
