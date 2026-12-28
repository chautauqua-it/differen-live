// Trascrizione dell'audio del relatore con un motore su questo computer o
// server: nessun fornitore esterno e nessun ripiego. Il resto del codice
// conosce solo l'interfaccia `Trascrittore`; l'alternativa su un'altra
// macchina di chi gestisce Live è in `trascrittoreRemoto.ts`.

import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import type { Lingua } from './ascoltoNumeri.ts';
import { ConfigError } from './security.ts';

/** L'audio viaggia sempre così: PCM 16 bit little-endian, mono, 16 kHz. */
export const CAMPIONI_AL_SECONDO = 16_000;
export const BYTE_AL_SECONDO = CAMPIONI_AL_SECONDO * 2;

export interface Trascrittore {
  /** Vero se l'audio lascia questo server: il relatore deve saperlo prima di accendere. */
  readonly remoto?: boolean;
  /** Undefined se può lavorare, altrimenti che cosa manca, da dire al relatore. */
  problema(): Promise<string | undefined>;
  /** Non deve scrivere audio o testo in nessun registro. */
  trascrivi(pcm: Buffer, opzioni: { lingua: Lingua; segnale: AbortSignal }): Promise<string>;
}

/** Messaggio già adatto al relatore: mai audio, testo o percorsi del server. */
export class TrascrizioneError extends Error {}

/** Guasto che può passare da solo: l'ascolto resta acceso e riprova con l'audio nuovo. */
export class TrascrizioneInterrotta extends TrascrizioneError {}

export const MANCA_MOTORE =
  'Ascolto non disponibile: su questo server non è configurato un motore di trascrizione locale. L’audio non viene mandato altrove.';

export function wav(pcm: Buffer): Buffer {
  const testa = Buffer.alloc(44);
  testa.write('RIFF', 0);
  testa.writeUInt32LE(36 + pcm.length, 4);
  testa.write('WAVEfmt ', 8);
  testa.writeUInt32LE(16, 16);
  testa.writeUInt16LE(1, 20);
  testa.writeUInt16LE(1, 22);
  testa.writeUInt32LE(CAMPIONI_AL_SECONDO, 24);
  testa.writeUInt32LE(BYTE_AL_SECONDO, 28);
  testa.writeUInt16LE(2, 32);
  testa.writeUInt16LE(16, 34);
  testa.write('data', 36);
  testa.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([testa, pcm]);
}

/** Posti contati, in ordine di arrivo; chi rinuncia esce dalla fila. */
export class Posti {
  private liberi: number;
  private readonly fila: (() => void)[] = [];

  constructor(quanti: number) {
    this.liberi = quanti;
  }

  async prendi(segnale: AbortSignal): Promise<() => void> {
    segnale.throwIfAborted();
    if (this.liberi > 0) this.liberi -= 1;
    else {
      await new Promise<void>((ok, no) => {
        const via = () => {
          this.fila.splice(this.fila.indexOf(avanti), 1);
          no(segnale.reason);
        };
        const avanti = () => {
          segnale.removeEventListener('abort', via);
          ok();
        };
        this.fila.push(avanti);
        segnale.addEventListener('abort', via, { once: true });
      });
    }
    return () => {
      const prossimo = this.fila.shift();
      if (prossimo) prossimo();
      else this.liberi += 1;
    };
  }
}

export interface OpzioniWhisper {
  /** Percorso assoluto di whisper-cli. */
  comando: string;
  /** Percorso assoluto del modello ggml. */
  modello: string;
  thread?: number;
  timeoutMs?: number;
  /** Processi insieme in tutto il servizio. */
  insieme?: number;
}

/**
 * whisper.cpp (`whisper-cli`). L'audio entra dallo standard input e il testo
 * esce dallo standard output: né l'uno né l'altro toccano il disco, neanche
 * se il processo viene interrotto.
 */
export class WhisperLocale implements Trascrittore {
  private readonly o: Required<OpzioniWhisper>;
  private readonly posti: Posti;

  constructor(opzioni: OpzioniWhisper) {
    this.o = { thread: 4, timeoutMs: 15_000, insieme: 2, ...opzioni };
    this.posti = new Posti(this.o.insieme);
  }

  async problema(): Promise<string | undefined> {
    try {
      await access(this.o.comando, constants.X_OK);
    } catch {
      return 'Ascolto non disponibile: il motore di trascrizione locale non si trova o non si può eseguire. L’audio non viene mandato altrove.';
    }
    try {
      await access(this.o.modello, constants.R_OK);
    } catch {
      return 'Ascolto non disponibile: manca il modello di trascrizione locale. L’audio non viene mandato altrove.';
    }
    return undefined;
  }

  async trascrivi(pcm: Buffer, { lingua, segnale }: { lingua: Lingua; segnale: AbortSignal }): Promise<string> {
    const libera = await this.posti.prendi(segnale);
    try {
      return await this.esegui(pcm, lingua, segnale);
    } finally {
      libera();
    }
  }

  private esegui(pcm: Buffer, lingua: Lingua, segnale: AbortSignal): Promise<string> {
    const { comando, modello, thread, timeoutMs } = this.o;
    const argomenti = ['-m', modello, '-l', lingua, '-t', String(thread), '-nt', '-np', '-sns', '-otxt', '-of', '-', '-'];
    const { PATH, LD_LIBRARY_PATH } = process.env;
    return new Promise((ok, no) => {
      const figlio = execFile(
        comando,
        argomenti,
        {
          // Nella radice un utente senza privilegi non può scrivere: una versione che ignora «-of -» non lascia file.
          cwd: '/',
          env: { ...(PATH ? { PATH } : {}), ...(LD_LIBRARY_PATH ? { LD_LIBRARY_PATH } : {}) },
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 64 * 1024,
          signal: segnale,
        },
        (errore, stdout) => {
          // L'errore di execFile contiene comando e uscita del processo: non va né al relatore né nei registri.
          if (segnale.aborted) no(segnale.reason);
          else if (errore) no(new TrascrizioneError(errore.killed ? 'La trascrizione è troppo lenta su questo server.' : 'Il motore di trascrizione locale ha dato errore.'));
          else if (stdout.length === 0) no(new TrascrizioneError('Il motore di trascrizione non restituisce testo: serve whisper.cpp 1.9.5 o successivo.'));
          else ok(stdout);
        },
      );
      figlio.stdin!.on('error', () => { /* processo già finito: l'esito arriva sopra */ });
      figlio.stdin!.end(wav(pcm));
    });
  }
}

/** Undefined se l'ascolto non è configurato. Percorsi assoluti: niente ricerca nel PATH. */
export function trascrittoreDaAmbiente(env: NodeJS.ProcessEnv = process.env): Trascrittore | undefined {
  const comando = env.DIFFEREN_LIVE_WHISPER_CMD?.trim();
  const modello = env.DIFFEREN_LIVE_WHISPER_MODEL?.trim();
  if (!comando && !modello) return undefined;
  if (!comando || !modello || !isAbsolute(comando) || !isAbsolute(modello)) {
    throw new ConfigError('DIFFEREN_LIVE_WHISPER_CMD e DIFFEREN_LIVE_WHISPER_MODEL vanno impostati insieme, con percorsi assoluti.');
  }
  const thread = Number(env.DIFFEREN_LIVE_WHISPER_THREADS || 4);
  if (!Number.isInteger(thread) || thread < 1 || thread > 64) throw new ConfigError('DIFFEREN_LIVE_WHISPER_THREADS: atteso un intero da 1 a 64.');
  return new WhisperLocale({ comando, modello, thread });
}
