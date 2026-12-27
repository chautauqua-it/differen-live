// Chiamata LLM che deve restituire JSON secondo uno schema deciso dal
// codice (mai parsing libero: la validazione respinge qualunque forma
// diversa da quella richiesta). Un solo nuovo tentativo se il JSON non è
// valido, con l'errore incollato nel prompt; se fallisce anche il secondo
// tentativo, si ferma con un errore leggibile (propagato dal chiamante
// nel copione, vedi orchestrator.ts).

import type { LlmProvider } from './provider.ts';
import { LlmNarrationError } from './llmText.ts';

export interface JsonCallOptions<T> {
  provider: LlmProvider;
  system: string;
  prompt: string;
  /** Valida il JSON già fatto il parse. Ritorna il valore tipizzato pronto
   * all'uso, o un errore leggibile da rimandare all'LLM nel retry. */
  validate: (value: unknown) => { ok: true; value: T } | { ok: false; error: string };
  /** Numero di nuovi tentativi DOPO il primo. Default 1 (quindi 2 chiamate
   * totali al massimo), come richiesto. */
  maxRetries?: number;
  /** Annulla la chiamata in corso e impedisce il nuovo tentativo. */
  signal?: AbortSignal;
}

/** Trova la graffa/parentesi quadra di chiusura che corrisponde DAVVERO
 * alla prima di apertura (conteggio di profondità, ignorando graffe dentro
 * stringhe tra virgolette) — non l'ULTIMA nel testo: un commento del
 * modello dopo il JSON può contenere un'altra graffa/parentesi e farebbe
 * includere testo spurio dentro il valore estratto (visto davvero in
 * prova: "Unexpected non-whitespace character after JSON"). */
function extractBalanced(source: string, start: number): string | undefined {
  const open = source[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return undefined;
}

/** Estrae il testo JSON da una risposta che potrebbe avere attorno testo
 * libero o un blocco ```json ... ```: prova prima il parse diretto (caso
 * comune e corretto), poi un blocco di codice, poi la sotto-stringa
 * bilanciata che parte dalla prima graffa/parentesi quadra aperta. */
function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  try {
    JSON.parse(trimmed);
    return trimmed;
  } catch {
    // continua sotto
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const source = fenced ? fenced[1] : trimmed;
  if (fenced) {
    try {
      JSON.parse(source.trim());
      return source.trim();
    } catch {
      // continua sotto, prova comunque l'estrazione bilanciata dentro il blocco
    }
  }

  const graffa = source.indexOf('{');
  const quadra = source.indexOf('[');
  const candidates = [graffa, quadra].filter((i) => i >= 0);
  if (candidates.length > 0) {
    const start = Math.min(...candidates);
    const balanced = extractBalanced(source, start);
    if (balanced) return balanced;
  }
  return trimmed;
}

export async function generateValidatedJson<T>(opts: JsonCallOptions<T>): Promise<T> {
  const maxRetries = opts.maxRetries ?? 1;
  let lastError = '';

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const prompt =
      attempt === 0
        ? opts.prompt
        : `${opts.prompt}\n\nIl tentativo precedente NON ha restituito un JSON valido. Errore: ${lastError}\nRispondi SOLO con il JSON richiesto, senza testo intorno, senza blocchi di codice markdown.`;

    let raw: string;
    try {
      // eslint-disable-next-line no-await-in-loop
      raw = await opts.provider.generate({ system: opts.system, prompt, signal: opts.signal });
    } catch (err) {
      const cause = err instanceof Error ? err.message : String(err);
      // Il comando esterno stesso ha fallito (non un problema di JSON):
      // non ha senso ritentare con "l'errore era JSON non valido", quindi
      // si ferma subito, senza consumare il tentativo di retry.
      throw new LlmNarrationError(`generazione JSON fallita (provider "${opts.provider.name}"): ${cause}`, { cause: err });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(extractJsonText(raw));
    } catch (err) {
      lastError = `risposta non è JSON valido (${err instanceof Error ? err.message : String(err)})`;
      continue;
    }

    const result = opts.validate(parsed);
    if (result.ok) return result.value;
    lastError = result.error;
  }

  throw new LlmNarrationError(`JSON non valido dopo ${maxRetries + 1} tentativi: ${lastError}`);
}
