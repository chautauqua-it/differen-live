import type { Presentation } from '../../client/src/schema/types.ts';
import type { Marchio } from '../../client/src/brand/marchio.ts';
import type { LlmProvider } from './provider.ts';
import type { Piano } from './piano.ts';
import type { ScriptMessage } from './transcript.ts';

/** Parametri della richiesta iniziale dell'umano, estratti in modo
 * grezzo (nessun NLP): tema libero, durata in minuti se dichiarata. */
export interface Brief {
  testo: string;
  temaMinuti?: number;
}

export function parseBrief(testo: string): Brief {
  const match = testo.match(/(\d+)\s*min/i);
  return { testo, temaMinuti: match ? Number(match[1]) : undefined };
}

export interface RunContext {
  brief: Brief;
  presentation: Presentation;
  /** intero copione fin qui, in ordine. */
  transcript: ScriptMessage[];
  /** messaggi umani non ancora "letti" da nessun ruolo in questo giro. */
  pendingHuman: ScriptMessage[];
  /** numero del giro corrente (1-based). */
  giro: number;
  /** issue aperte segnalate dal Verificatore nell'ultimo giro (se un
   * rinvio è in corso), da sanare prima del prossimo controllo. */
  issuesAperte: string[];
  provider: LlmProvider;
  /** Scaletta con contenuto decisa dal Regista (titolo+scopo+minuti per
   * slide): Autore, Grafico, Dati e Cliente difficile la leggono per
   * scrivere contenuto coerente. Vedi piano.ts. */
  piano: Piano;
  /** Pacchetto marchio da rispettare, se c'è. */
  marchio?: Marchio;
}

export interface RoleResult {
  /** messaggio da aggiungere al copione visibile. */
  message: string;
  /** presentazione eventualmente modificata (stessa referenza se non
   * cambia nulla). */
  presentation: Presentation;
}
