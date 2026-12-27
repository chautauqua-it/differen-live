// Provider LLM astratto. Il copione usa l'LLM solo per il TESTO del
// messaggio che un ruolo scrive in chat (spiegazione, motivazione); le
// decisioni che modificano la presentazione (patch) restano logica
// deterministica dei ruoli, mai parsing libero di output di un modello —
// scelta voluta per restare testabile senza rete e senza dipendere dal
// formato di risposta di un comando esterno.

import { spawn } from 'node:child_process';

export interface GenerateOptions {
  system: string;
  prompt: string;
  /** Annulla la chiamata in corso (es. il relatore tocca «Annulla» dal vivo). */
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;
  generate(opts: GenerateOptions): Promise<string>;
  /** Falso se ora non c'è un modello da chiamare. Assente = sempre disponibile. */
  disponibile?(): boolean;
}

/**
 * Provider finto, deterministico: nessuna rete, nessuna variabilità —
 * usato nei test e come default quando nessun comando esterno è
 * configurato. La "risposta" è una frase stabile derivata dal prompt, non
 * un hash illeggibile, perché finisce nel copione visibile.
 */
export class FakeDeterministicProvider implements LlmProvider {
  readonly name = 'fake-deterministic';

  async generate(opts: GenerateOptions): Promise<string> {
    const firstLine = opts.prompt.trim().split('\n')[0] ?? '';
    const preview = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
    return preview.length > 0 ? preview : '(nessun contenuto da riportare)';
  }
}

const MAX_OUTPUT_CHARS = 10 * 1024 * 1024;

/**
 * Adattatore reale: chiama un comando esterno configurabile via env
 * (`COPIONE_LLM_CMD`), gli passa `{system, prompt}` come JSON su stdin,
 * legge il testo di risposta da stdout. Disattivato (mai istanziato) se
 * la env manca — vedi `createProviderFromEnv`. Nessuna chiamata di rete
 * diretta qui: è il comando esterno a decidere come parlare con un LLM
 * vero, questo adattatore sa solo invocarlo.
 */
export class ExternalCommandProvider implements LlmProvider {
  readonly name: string;
  private readonly command: string;
  private readonly timeoutMs: number;

  constructor(command: string, timeoutMs = 120_000) {
    this.command = command;
    this.timeoutMs = timeoutMs;
    this.name = `external-command:${command}`;
  }

  generate(opts: GenerateOptions): Promise<string> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new Error('generazione annullata'));
        return;
      }
      // Gruppo di processi proprio (detached): timeout e annullamento
      // fermano anche i figli del comando (es. `claude` lanciato dallo
      // script), che altrimenti resterebbero in corso da soli.
      const child = spawn(this.command, [], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let settled = false;

      let killTimer: NodeJS.Timeout | undefined;
      const signalGroup = (signal: NodeJS.Signals) => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          // già terminato
        }
      };
      // Prima SIGTERM (lo script cancella i suoi file temporanei), poi SIGKILL.
      const killGroup = () => {
        if (killTimer) return;
        signalGroup('SIGTERM');
        killTimer = setTimeout(() => signalGroup('SIGKILL'), 1500);
      };
      const finish = (err: Error | undefined, value = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(value);
      };
      const stop = (reason: string) => {
        killGroup();
        finish(new Error(reason));
      };
      const fallito = (dettaglio: string) =>
        new Error(`ExternalCommandProvider "${this.command}" fallito: ${dettaglio} (stderr: ${stderr})`);
      const onAbort = () => stop('generazione annullata');
      const timer = setTimeout(
        () => stop(`ExternalCommandProvider "${this.command}" fallito: tempo massimo di ${this.timeoutMs} ms superato`),
        this.timeoutMs,
      );
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (stdout.length > MAX_OUTPUT_CHARS) stop(`ExternalCommandProvider "${this.command}" fallito: risposta troppo lunga`);
      });
      child.stderr.on('data', (chunk: string) => {
        if (stderr.length < 10_000) stderr += chunk;
      });
      child.on('error', (err) => finish(fallito(err.message)));
      child.on('close', (code, signal) => {
        clearTimeout(killTimer);
        if (code === 0) finish(undefined, stdout.trim());
        else finish(fallito(signal ? `terminato da ${signal}` : `uscita ${code}`));
      });
      // Un comando che esce senza leggere stdin darebbe EPIPE: conta l'uscita, sopra.
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ system: opts.system, prompt: opts.prompt }));
    });
  }
}

/**
 * Sceglie il provider da usare: comando esterno se `COPIONE_LLM_CMD` è
 * impostata nell'ambiente, altrimenti il finto deterministico. Nessuna
 * chiamata di rete nei test perché quella env non va mai impostata lì.
 */
export function createProviderFromEnv(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const cmd = env.COPIONE_LLM_CMD;
  if (!cmd || cmd.trim().length === 0) return new FakeDeterministicProvider();
  const timeoutEnv = Number(env.COPIONE_LLM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutEnv) && timeoutEnv > 0 ? timeoutEnv : undefined;
  return timeoutMs ? new ExternalCommandProvider(cmd.trim(), timeoutMs) : new ExternalCommandProvider(cmd.trim());
}
