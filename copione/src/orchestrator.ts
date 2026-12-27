// Orchestratore: un giro = Regista -> Autore -> Grafico -> Dati ->
// Verificatore -> Cliente difficile. Il Verificatore può rimandare
// indietro (torna a Autore/Grafico) al massimo 2 volte per giro; un
// messaggio umano scritto nel copione viene letto al giro SUCCESSIVO e ha
// precedenza (il Regista lo applica prima di ogni altra cosa).

import type { Marchio } from '../../client/src/brand/marchio.ts';
import type { Presentation } from '../../client/src/schema/types.ts';
import { parseBrief, type Brief, type RoleResult, type RunContext } from './context.ts';
import type { LlmProvider } from './provider.ts';
import { createProviderFromEnv } from './provider.ts';
import type { Piano } from './piano.ts';
import { runAutore } from './roles/autore.ts';
import { runClienteDifficile } from './roles/clienteDifficile.ts';
import { runDati } from './roles/dati.ts';
import { runGrafico } from './roles/grafico.ts';
import { runRegista } from './roles/regista.ts';
import { runVerificatore } from './roles/verificatore.ts';
import { appendMessage, lastAgentGiro, pendingHumanMessages, readTranscript, type ScriptMessage } from './transcript.ts';

const MAX_RINVII = 2;

export interface RoundReport {
  giro: number;
  messaggi: ScriptMessage[];
  verificaOk: boolean;
  rinvii: number;
}

/**
 * Esegue UN giro dell'orchestratore, leggendo e scrivendo sul file del
 * copione (append-only). Ritorna la presentazione aggiornata e un
 * resoconto del giro.
 */
export async function runRound(
  transcriptPath: string,
  presentation: Presentation,
  piano: Piano,
  brief: Brief,
  provider: LlmProvider = createProviderFromEnv(),
  marchio?: Marchio,
  /** Modello per chi controlla (il Cliente difficile); il Verificatore è codice. */
  providerVerifica: LlmProvider = provider,
): Promise<{ presentation: Presentation; piano: Piano; report: RoundReport }> {
  const fullTranscript = readTranscript(transcriptPath);
  const lastGiro = lastAgentGiro(fullTranscript);
  const giro = lastGiro + 1;
  const pendingHuman = pendingHumanMessages(fullTranscript, lastGiro);

  const messaggi: ScriptMessage[] = [];
  function record(autore: ScriptMessage['autore'], testo: string): void {
    const msg: ScriptMessage = { autore, testo, ts: new Date().toISOString(), giro };
    appendMessage(transcriptPath, msg);
    messaggi.push(msg);
  }

  // Esegue un ruolo e registra il suo messaggio nel copione. Se il ruolo
  // fallisce (tipicamente: generazione LLM o JSON validato fallita, vedi
  // narrate()/generateValidatedJson), scrive comunque un errore leggibile
  // nel copione attribuito a quel ruolo e interrompe il giro propagando
  // l'errore: il chiamante (cli.ts) non scrive presentation.json né
  // presentation.md, così non resta mai un file Hype a metà. Ritorna il
  // risultato COMPLETO del ruolo (serve al Regista, che porta anche il
  // Piano aggiornato).
  async function step<R extends RoleResult>(
    autore: ScriptMessage['autore'],
    fn: () => Promise<R>,
  ): Promise<R> {
    let result: R;
    try {
      result = await fn();
    } catch (err) {
      const dettaglio = err instanceof Error ? err.message : String(err);
      record(autore, `[ERRORE LLM] Giro ${giro} interrotto: ${dettaglio}`);
      throw new Error(`Giro ${giro} interrotto: il ruolo "${autore}" ha fallito: ${dettaglio}`);
    }
    record(autore, result.message);
    return result;
  }

  let ctx: RunContext = {
    brief,
    presentation,
    transcript: fullTranscript,
    pendingHuman,
    giro,
    issuesAperte: [],
    provider,
    piano,
    marchio,
  };

  const registaResult = await step('regista', () => runRegista(ctx));
  ctx = { ...ctx, presentation: registaResult.presentation, piano: registaResult.piano };

  let rinvii = 0;
  let verificaOk = false;

  for (;;) {
    ctx = { ...ctx, presentation: (await step('autore', () => runAutore(ctx))).presentation };
    ctx = { ...ctx, presentation: (await step('grafico', () => runGrafico(ctx))).presentation };
    ctx = { ...ctx, presentation: (await step('dati', () => runDati(ctx))).presentation };

    const { message: vMessage, result } = runVerificatore(ctx);
    record('verificatore', vMessage);
    verificaOk = result.ok;

    if (result.ok || rinvii >= MAX_RINVII) break;
    rinvii += 1;
    ctx = { ...ctx, issuesAperte: result.issues };
  }

  ctx = { ...ctx, presentation: (await step('cliente-difficile', () => runClienteDifficile({ ...ctx, provider: providerVerifica }))).presentation };

  return {
    presentation: ctx.presentation,
    piano: ctx.piano,
    report: { giro, messaggi, verificaOk, rinvii },
  };
}

/** Messaggio umano aggiunto al copione: letto al giro successivo (quello
 * subito dopo l'ultimo giro completato dagli agenti), mai due volte. */
export function addHumanMessage(transcriptPath: string, testo: string): void {
  const fullTranscript = readTranscript(transcriptPath);
  const lastGiro = lastAgentGiro(fullTranscript);
  appendMessage(transcriptPath, { autore: 'umano', testo, ts: new Date().toISOString(), giro: lastGiro });
}

export { parseBrief };
