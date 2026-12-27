// Provider LLM astratto. Il copione usa l'LLM solo per il TESTO del
// messaggio che un ruolo scrive in chat (spiegazione, motivazione); le
// decisioni che modificano la presentazione (patch) restano logica
// deterministica dei ruoli, mai parsing libero di output di un modello —
// scelta voluta per restare testabile senza rete e senza dipendere dal
// formato di risposta di un comando esterno.

import { execFile } from 'node:child_process';

export interface GenerateOptions {
  system: string;
  prompt: string;
}

export interface LlmProvider {
  readonly name: string;
  generate(opts: GenerateOptions): Promise<string>;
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
      const child = execFile(
        this.command,
        [],
        { timeout: this.timeoutMs, maxBuffer: 10 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            reject(new Error(`ExternalCommandProvider "${this.command}" fallito: ${err.message} (stderr: ${stderr})`));
            return;
          }
          resolve(stdout.trim());
        },
      );
      child.stdin?.write(JSON.stringify({ system: opts.system, prompt: opts.prompt }));
      child.stdin?.end();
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
