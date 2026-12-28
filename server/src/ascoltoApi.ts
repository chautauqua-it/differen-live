// Endpoint della regia che ascolta: accendere, comandare, mandare un pezzo
// d'audio. Stesso token di regia degli altri comandi, ma solo
// nell'intestazione: un altro sito non può metterla, e l'indirizzo non resta
// nei registri. Lo stato arriva alla vista relatore dentro `/regia`; il canale
// pubblico non viene nemmeno svegliato.

import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { AscoltoLive, type StatoAscolto } from './ascolto.ts';
import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { sendJson } from './httpServer.ts';
import type { LiveSession } from './live.ts';
import type { LiveAsset } from './livePages.ts';
import { RateLimiter, readJsonBodyLimited } from './security.ts';
import { BYTE_AL_SECONDO, type Trascrittore } from './trascrittore.ts';

/** Il browser taglia a 7 secondi: qui c'è un po' di margine. */
export const MAX_AUDIO_BYTES = BYTE_AL_SECONDO * 8;
const MIN_AUDIO_BYTES = BYTE_AL_SECONDO / 4;
/** Un pezzo dura almeno un secondo: oltre questo ritmo non è un microfono. */
const PEZZI_IN_10_S = 12;
const COMANDI_IN_10_S = 30;
const TEMPO_AUDIO_MS = 10_000;
/**
 * Insieme tengono limitato l'audio in memoria con più sale: per ogni ascolto
 * al massimo 3 pezzi in arrivo, 3 in fila e uno in trascrizione da 256 KB,
 * cioè meno di 2 MB; con 16 ascolti, meno di 32 MB in tutto il servizio.
 */
export const MAX_ASCOLTI = 16;
const MAX_ARRIVI = 3;

type Sorgente = { on(evento: 'change', cb: () => void): unknown; removeListener(evento: 'change', cb: () => void): unknown };

export interface AscoltoApi {
  disponibile: boolean;
  stato(session: LiveSession): StatoAscolto;
  /** Gli eventi della sessione più quelli dell'ascolto, per il solo flusso del relatore. */
  sorgente(session: LiveSession): Sorgente;
  gestisci(req: IncomingMessage, res: ServerResponse, session: LiveSession | undefined, azione: 'comando' | 'audio'): Promise<void>;
}

/** Il corpo binario, o undefined se è troppo grande, troppo lento o interrotto. */
function leggiAudio(req: IncomingMessage): Promise<Buffer | undefined> {
  return new Promise((ok) => {
    const pezzi: Buffer[] = [];
    let totale = 0;
    const fine = (esito: Buffer | undefined) => {
      clearTimeout(orologio);
      ok(esito);
    };
    const orologio = setTimeout(() => fine(undefined), TEMPO_AUDIO_MS);
    if (Number(req.headers['content-length'] ?? 0) > MAX_AUDIO_BYTES) {
      fine(undefined);
      return;
    }
    req.on('data', (b: Buffer) => {
      totale += b.length;
      if (totale > MAX_AUDIO_BYTES) {
        pezzi.length = 0;
        fine(undefined);
      } else pezzi.push(b);
    });
    req.on('end', () => fine(Buffer.concat(pezzi)));
    req.on('error', () => fine(undefined));
    req.on('close', () => fine(undefined));
  });
}

export function creaAscoltoApi(trascrittore: Trascrittore | undefined): AscoltoApi {
  const ascolti = new WeakMap<LiveSession, AscoltoLive>();
  const accesi = new Set<AscoltoLive>();
  const arrivi = new WeakMap<AscoltoLive, number>();
  const pezzi = new RateLimiter(PEZZI_IN_10_S, 10_000);
  const comandi = new RateLimiter(COMANDI_IN_10_S, 10_000);

  const di = (session: LiveSession): AscoltoLive => {
    const gia = ascolti.get(session);
    if (gia) return gia;
    const posto = () => {
      for (const x of accesi) if (!x.acceso) accesi.delete(x);
      if (accesi.size >= MAX_ASCOLTI) return false;
      accesi.add(a);
      return true;
    };
    const a: AscoltoLive = new AscoltoLive(session, { trascrittore, posto, onChange: () => session.emit('ascolto') });
    ascolti.set(session, a);
    return a;
  };

  return {
    disponibile: trascrittore !== undefined,
    stato: (session) => di(session).stato(),
    sorgente: (session) => ({
      on: (_, cb) => session.on('change', cb).on('ascolto', cb),
      removeListener: (_, cb) => session.removeListener('change', cb).removeListener('ascolto', cb),
    }),
    async gestisci(req, res, session, azione) {
      const no = (stato: number, message: string) => {
        // Il corpo non letto non deve restare in attesa sulla connessione.
        if (!req.complete) res.setHeader('connection', 'close');
        sendJson(res, stato, { ok: false, message });
      };
      if (!session) return no(404, 'nessuna sessione Live per questa presentazione');
      const token = req.headers['x-regia-token'];
      if (typeof token !== 'string' || !session.isRegiaToken(token)) return no(403, 'token di regia mancante, scaduto, revocato o non valido');
      if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
      if (!(azione === 'audio' ? pezzi : comandi).check(session.regiaToken).allowed) return no(429, 'troppe richieste, riprovare tra poco');
      const ascolto = di(session);

      if (azione === 'audio') {
        if (req.headers['content-type'] !== 'application/octet-stream') return no(415, 'atteso audio PCM a 16 kHz');
        const id = req.headers['x-ascolto-id'];
        // Prima di leggere: chi non è il microfono attivo non fa entrare audio.
        if (typeof id !== 'string' || !ascolto.battito(id)) return no(409, 'l’ascolto è spento o è passato a un altro dispositivo');
        const inArrivo = arrivi.get(ascolto) ?? 0;
        if (inArrivo >= MAX_ARRIVI) return no(429, 'troppi pezzi di audio insieme');
        arrivi.set(ascolto, inArrivo + 1);
        const pcm = await leggiAudio(req).finally(() => arrivi.set(ascolto, arrivi.get(ascolto)! - 1));
        if (!pcm) return no(413, 'pezzo di audio troppo lungo o interrotto');
        if (pcm.length < MIN_AUDIO_BYTES || pcm.length % 2 !== 0) return no(400, 'pezzo di audio non valido');
        if (!session.isRegiaToken(token) || !ascolto.senti(id, pcm, req.headers['x-ascolto-taglio'] === 'netto')) return no(409, 'l’ascolto è spento o è passato a un altro dispositivo');
        sendJson(res, 202, { ok: true });
        return;
      }

      const letto = await readJsonBodyLimited(req);
      if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, letto.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido');
      if (letto.body.azione === 'accendi') {
        const esito = await ascolto.accendi(letto.body.modo === 'da-sola' ? 'da-sola' : 'suggerisci');
        sendJson(res, esito.ok ? 200 : 503, esito);
        return;
      }
      const esito = ascolto.comando(letto.body);
      sendJson(res, esito.ok ? 200 : 409, esito);
    },
  };
}

// Dichiarazione e non costante: httpServer.ts la chiama mentre i due moduli si caricano a vicenda.
function risorsa(nome: string): string {
  return readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');
}

export function ascoltoAssets(): Record<string, LiveAsset> {
  return {
    'ascolto.js': { contentType: 'text/javascript; charset=utf-8', body: risorsa('ascoltoPagina.js') },
    'ascolto.css': { contentType: 'text/css; charset=utf-8', body: risorsa('ascoltoPagina.css') },
    'ascolto-microfono.js': { contentType: 'text/javascript; charset=utf-8', body: risorsa('ascoltoMicrofono.js') },
  };
}
