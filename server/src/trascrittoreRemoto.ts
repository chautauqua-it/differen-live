// Trascrizione su un'altra macchina di chi gestisce Live, di solito con una
// GPU e raggiunta da un tunnel (vedi deploy/trascrizione/). È alternativa al
// motore locale: si sceglie dall'ambiente e non esiste un ripiego, in nessuna
// delle due direzioni.
//
// Né audio, né testo, né token, né indirizzo finiscono in errori o registri.

import { Agent as AgenteHttp, request as richiestaHttp, type IncomingMessage } from 'node:http';
import { Agent as AgenteHttps, request as richiestaHttps } from 'node:https';

import type { Lingua } from './ascoltoNumeri.ts';
import { ConfigError } from './security.ts';
import { Posti, trascrittoreDaAmbiente, TrascrizioneError, TrascrizioneInterrotta, type Trascrittore } from './trascrittore.ts';

/** Otto secondi di parlato sono poche centinaia di caratteri. */
const MAX_RISPOSTA = 16 * 1024;
const LOCALI = new Set(['127.0.0.1', '[::1]', 'localhost']);

const NON_RISPONDE = 'Il servizio di trascrizione è spento o non raggiungibile.';
const LENTO = 'Il servizio di trascrizione è troppo lento.';
const OCCUPATO = 'Il servizio di trascrizione è occupato.';
const SENZA_MODELLO = 'Il servizio di trascrizione non riesce a caricare il modello.';
const CHIAVE = 'Il servizio di trascrizione rifiuta la chiave di questo server: deve correggerla chi lo gestisce.';
const NON_VALIDA = 'Il servizio di trascrizione ha dato una risposta non valida.';

export interface OpzioniRemoto {
  url: URL;
  token: string;
  /** Tempo massimo per un pezzo, attesa del posto compresa. */
  timeoutMs?: number;
  /** Tempo massimo del controllo quando il relatore accende l'ascolto. */
  controlloMs?: number;
  /** Dopo un guasto non si riprova per questo tempo: i pezzi intanto si perdono. */
  pausaMs?: number;
  /** Richieste insieme da tutto il servizio. */
  insieme?: number;
}

export class TrascrittoreRemoto implements Trascrittore {
  readonly remoto = true;
  private readonly o: Required<OpzioniRemoto>;
  private readonly posti: Posti;
  // Agente proprio: quello globale può passare da un proxy preso dall'ambiente.
  private readonly agente: AgenteHttp;
  private guasto: { messaggio: string; fino: number } | undefined;

  constructor(opzioni: OpzioniRemoto) {
    this.o = { timeoutMs: 10_000, controlloMs: 3_000, pausaMs: 4_000, insieme: 2, ...opzioni };
    this.posti = new Posti(this.o.insieme);
    this.agente = this.o.url.protocol === 'https:' ? new AgenteHttps({ keepAlive: false }) : new AgenteHttp({ keepAlive: false });
  }

  /** Controlla il servizio e, con la stessa richiesta, gli fa caricare il modello. */
  async problema(): Promise<string | undefined> {
    try {
      await this.chiedi('prepara', undefined, AbortSignal.timeout(this.o.controlloMs));
      this.guasto = undefined;
      return undefined;
    } catch (err) {
      const motivo = err instanceof TrascrizioneError ? err.message : NON_RISPONDE;
      return `Ascolto non disponibile. ${motivo} L’audio non viene mandato altrove.`;
    }
  }

  async trascrivi(pcm: Buffer, { lingua, segnale }: { lingua: Lingua; segnale: AbortSignal }): Promise<string> {
    this.controllaPausa();
    const tempo = AbortSignal.timeout(this.o.timeoutMs);
    const fermo = AbortSignal.any([segnale, tempo]);
    let libera: () => void;
    try {
      libera = await this.posti.prendi(fermo);
    } catch (err) {
      throw segnale.aborted ? err : new TrascrizioneInterrotta(OCCUPATO);
    }
    try {
      // Mentre era in fila può essersi scoperto un guasto: inutile aspettarlo di nuovo.
      this.controllaPausa();
      const { testo } = await this.chiedi(`trascrivi?lingua=${lingua}`, pcm, fermo);
      if (typeof testo !== 'string') throw new TrascrizioneError(NON_VALIDA);
      this.guasto = undefined;
      return testo;
    } catch (err) {
      if (segnale.aborted) throw segnale.reason;
      if (err instanceof TrascrizioneInterrotta && err.message !== OCCUPATO) this.guasto ??= { messaggio: err.message, fino: Date.now() + this.o.pausaMs };
      throw err;
    } finally {
      libera();
    }
  }

  private controllaPausa(): void {
    if (!this.guasto) return;
    if (Date.now() < this.guasto.fino) throw new TrascrizioneInterrotta(this.guasto.messaggio);
    this.guasto = undefined;
  }

  private chiedi(dove: string, corpo: Buffer | undefined, segnale: AbortSignal): Promise<Record<string, unknown>> {
    const { url, token } = this.o;
    const richiesta = url.protocol === 'https:' ? richiestaHttps : richiestaHttp;
    return new Promise((ok, no) => {
      const caduta = () => no(new TrascrizioneInterrotta(segnale.aborted ? LENTO : NON_RISPONDE));
      const req = richiesta(new URL(dove, url), {
        method: 'POST',
        agent: this.agente,
        signal: segnale,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/octet-stream',
          'content-length': corpo?.length ?? 0,
        },
      }, (res) => {
        leggi(res).then((testo) => {
          try {
            ok(interpreta(res.statusCode ?? 0, testo));
          } catch (err) {
            no(err);
          }
        }, (err) => (err instanceof TrascrizioneError ? no(err) : caduta()));
      });
      // L'errore di rete contiene l'indirizzo: se ne tiene solo il fatto.
      req.on('error', caduta);
      req.end(corpo);
    });
  }
}

async function leggi(res: IncomingMessage): Promise<string> {
  const pezzi: Buffer[] = [];
  let totale = 0;
  for await (const b of res as AsyncIterable<Buffer>) {
    totale += b.length;
    // Uscire dal ciclo chiude la connessione: il resto non viene letto.
    if (totale > MAX_RISPOSTA) throw new TrascrizioneError(NON_VALIDA);
    pezzi.push(b);
  }
  return Buffer.concat(pezzi).toString('utf8');
}

function interpreta(stato: number, testo: string): Record<string, unknown> {
  let corpo: Record<string, unknown> = {};
  try {
    const letto: unknown = JSON.parse(testo);
    if (typeof letto === 'object' && letto !== null) corpo = letto as Record<string, unknown>;
  } catch { /* detto sotto, con lo stato */ }
  if (stato === 200) return corpo;
  if (stato === 401 || stato === 403) throw new TrascrizioneError(CHIAVE);
  if (stato === 503 && corpo.errore === 'occupato') throw new TrascrizioneInterrotta(OCCUPATO);
  if (stato === 503 && corpo.errore === 'modello') throw new TrascrizioneInterrotta(SENZA_MODELLO);
  // Anche un proxy davanti al servizio risponde 502 o 504 quando il servizio è giù.
  if (stato >= 500) throw new TrascrizioneInterrotta('Il servizio di trascrizione ha dato errore.');
  // Compresi i reindirizzamenti: l'audio va solo all'indirizzo configurato.
  throw new TrascrizioneError(NON_VALIDA);
}

/** Il messaggio non ripete mai il valore: potrebbe contenere credenziali. */
function indirizzo(testo: string): URL {
  const no = (che: string) => new ConfigError(`DIFFEREN_LIVE_TRASCRIZIONE_URL: ${che}`);
  let url: URL;
  try {
    url = new URL(testo);
  } catch {
    throw no('indirizzo non valido.');
  }
  if (url.username || url.password) throw no('niente credenziali nell’indirizzo, il token va in DIFFEREN_LIVE_TRASCRIZIONE_TOKEN.');
  if (url.search || url.hash) throw no('niente parametri o frammenti nell’indirizzo.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCALI.has(url.hostname))) {
    throw no('serve https://, oppure http:// solo verso 127.0.0.1, [::1] o localhost (per esempio un tunnel).');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

/** Motore locale, servizio remoto o nessuno dei due. Mai entrambi. */
export function scegliTrascrittore(env: NodeJS.ProcessEnv = process.env): Trascrittore | undefined {
  const url = env.DIFFEREN_LIVE_TRASCRIZIONE_URL?.trim();
  const token = env.DIFFEREN_LIVE_TRASCRIZIONE_TOKEN?.trim();
  if (!url && !token) return trascrittoreDaAmbiente(env);
  if (env.DIFFEREN_LIVE_WHISPER_CMD?.trim() || env.DIFFEREN_LIVE_WHISPER_MODEL?.trim()) {
    throw new ConfigError('trascrizione configurata due volte: tenere DIFFEREN_LIVE_WHISPER_CMD e _MODEL (motore locale) oppure DIFFEREN_LIVE_TRASCRIZIONE_URL e _TOKEN (servizio remoto), non entrambi.');
  }
  if (!url || !token) throw new ConfigError('DIFFEREN_LIVE_TRASCRIZIONE_URL e DIFFEREN_LIVE_TRASCRIZIONE_TOKEN vanno impostati insieme.');
  if (!/^[\x21-\x7e]{32,256}$/.test(token)) throw new ConfigError('DIFFEREN_LIVE_TRASCRIZIONE_TOKEN: attesi da 32 a 256 caratteri ASCII senza spazi.');
  return new TrascrittoreRemoto({ url: indirizzo(url), token });
}
