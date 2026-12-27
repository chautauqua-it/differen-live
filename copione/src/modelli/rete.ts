// Richieste in uscita verso i modelli. Un solo punto decide dove si può andare:
//   - modo 'pubblica' (servizio condiviso): solo host pubblici, solo HTTPS;
//   - modo 'locale' (installazione propria): anche rete di casa, HTTP compreso,
//     ma mai HTTP in chiaro verso Internet.
// I metadati cloud e gli indirizzi speciali sono vietati in entrambi i modi.
// Il nome si risolve una volta sola per richiesta: gli indirizzi controllati
// sono gli stessi a cui ci si collega (niente cambio di DNS nel mezzo).

import { lookup } from 'node:dns/promises';
import { Agent as AgenteHttp, request as richiestaHttp, type IncomingMessage } from 'node:http';
import { Agent as AgenteHttps, request as richiestaHttps } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

export type ModoRete = 'locale' | 'pubblica';
export type TipoIndirizzo = 'casa' | 'pubblico' | 'vietato';

export type CodiceErrore =
  | 'annullata' | 'tempo' | 'rete' | 'indirizzo' | 'rinvio' | 'troppo-lunga' | 'risposta'
  | 'chiave' | 'limite' | 'non-trovato' | 'rifiutata' | 'servizio' | 'troncata'
  | 'configurazione' | 'tetto' | 'non-ammesso';

/** Errore scritto per essere letto da una persona: mai la chiave, mai testo arrivato dal fornitore. */
export class ModelloError extends Error {
  readonly codice: CodiceErrore;
  /** Token già spesi, se il fornitore li ha dichiarati prima dell'errore. */
  consumo?: { ingresso: number; uscita: number };
  constructor(codice: CodiceErrore, messaggio: string) {
    super(messaggio);
    this.name = 'ModelloError';
    this.codice = codice;
  }
}

export interface OpzioniRete {
  modo: ModoRete;
  /** Sostituibili nelle prove. */
  risolvi?: (host: string) => Promise<string[]>;
  classifica?: (ip: string) => TipoIndirizzo;
  ca?: string;
}

// --- Classificazione degli indirizzi ----------------------------------------

function classificaV4(b: number[]): TipoIndirizzo {
  const [x, y, z, w] = b;
  if (x === 100 && y === 100 && z === 100 && w === 200) return 'vietato'; // metadati di un fornitore cloud
  if (x === 168 && y === 63 && z === 129 && w === 16) return 'vietato'; // idem
  if (x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)) return 'casa';
  if (x === 100 && y >= 64 && y <= 127) return 'casa'; // reti private sovrapposte (VPN)
  if (x === 0 || x >= 224 || (x === 169 && y === 254)) return 'vietato';
  if (x === 192 && y === 0 && (z === 0 || z === 2)) return 'vietato';
  if (x === 192 && y === 88 && z === 99) return 'vietato';
  if (x === 198 && (y === 18 || y === 19 || (y === 51 && z === 100))) return 'vietato';
  if (x === 203 && y === 0 && z === 113) return 'vietato';
  return 'pubblico';
}

/** I otto gruppi di un IPv6; la forma canonica la fa il parser degli URL. */
function gruppiV6(ip: string): number[] | undefined {
  let host: string;
  try {
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return undefined; // per esempio con una zona (%en0)
  }
  const [testa, coda] = host.split('::');
  const leggi = (s: string | undefined) => (s ? s.split(':').map((g) => parseInt(g, 16)) : []);
  const a = leggi(testa);
  const b = leggi(coda);
  return coda === undefined ? a : [...a, ...Array<number>(8 - a.length - b.length).fill(0), ...b];
}

export function classificaIndirizzo(ip: string): TipoIndirizzo {
  const famiglia = isIP(ip);
  if (famiglia === 4) return classificaV4(ip.split('.').map(Number));
  const g = famiglia === 6 ? gruppiV6(ip) : undefined;
  if (!g || g.length !== 8) return 'vietato';
  const v4 = () => classificaV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  const zeri = (n: number) => g.slice(0, n).every((v) => v === 0);
  if (zeri(7) && g[7] === 1) return 'casa';
  if (zeri(5) && g[5] === 0xffff) return v4(); // IPv4 scritto come IPv6
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((v) => v === 0)) return v4() === 'pubblico' ? 'pubblico' : 'vietato'; // NAT64
  if (g[0] === 0xfd00 && g[1] === 0xec2) return 'vietato'; // metadati cloud
  if (g[0] === 0xfd20 && g[1] === 0xce) return 'vietato'; // idem
  if ((g[0] & 0xfe00) === 0xfc00) return 'casa';
  if ((g[0] & 0xe000) !== 0x2000) return 'vietato'; // fuori dallo spazio pubblico
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return 'vietato'; // Teredo, documentazione
  if (g[0] === 0x2002 || (g[0] === 0x3fff && g[1] < 0x1000)) return 'vietato'; // 6to4, documentazione
  return 'pubblico';
}

// --- Controllo di un indirizzo ----------------------------------------------

/** Forma dell'indirizzo base: http(s), senza credenziali, parametri o frammenti. */
export function leggiIndirizzo(testo: string): URL {
  let url: URL;
  try {
    url = new URL(testo.trim());
  } catch {
    throw new ModelloError('indirizzo', 'L’indirizzo non è valido: deve iniziare con https:// o http://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ModelloError('indirizzo', 'L’indirizzo deve iniziare con https:// o http://.');
  }
  if (url.username || url.password || url.search || url.hash || /[?#]/.test(testo)) {
    throw new ModelloError('indirizzo', 'L’indirizzo non può contenere credenziali, «?» o «#»: la chiave va nel suo campo.');
  }
  return url;
}

export interface Destinazione {
  dove: 'casa' | 'fuori';
  /** Indirizzi controllati, gli unici a cui ci si può collegare. */
  indirizzi: string[];
}

async function risolviDalSistema(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((r) => r.address);
}

/** Risolve il nome e decide se ci si può andare. Un solo indirizzo sospetto basta a rifiutare. */
export async function controllaDestinazione(url: URL, opzioni: OpzioniRete): Promise<Destinazione> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let indirizzi: string[];
  if (isIP(host)) indirizzi = [host];
  else {
    try {
      indirizzi = await (opzioni.risolvi ?? risolviDalSistema)(host);
    } catch {
      indirizzi = [];
    }
    if (indirizzi.length === 0) throw new ModelloError('rete', `Il nome «${host}» non si trova: controlla l’indirizzo o la rete.`);
  }
  const tipi = new Set(indirizzi.map(opzioni.classifica ?? classificaIndirizzo));
  if (tipi.has('vietato')) throw new ModelloError('indirizzo', 'Questo indirizzo è riservato e non può essere usato per un modello.');
  if (tipi.size > 1) throw new ModelloError('indirizzo', 'Questo nome porta sia alla rete di casa sia a Internet: usa un indirizzo univoco.');
  const dove = tipi.has('casa') ? 'casa' : 'fuori';
  if (opzioni.modo === 'pubblica') {
    if (dove === 'casa') throw new ModelloError('indirizzo', 'Su un servizio condiviso gli indirizzi della rete interna non sono ammessi.');
    if (url.protocol !== 'https:') throw new ModelloError('indirizzo', 'Su un servizio condiviso serve un indirizzo https://.');
  }
  if (dove === 'fuori' && url.protocol !== 'https:') {
    throw new ModelloError('indirizzo', 'Verso Internet serve https://: con http:// testo e chiave viaggerebbero in chiaro.');
  }
  return { dove, indirizzi };
}

// --- Richiesta --------------------------------------------------------------

export const MAX_RISPOSTA_BYTE = 2 * 1024 * 1024;

export interface RichiestaJson {
  url: URL;
  intestazioni: Record<string, string>;
  corpo: unknown;
  timeoutMs: number;
  maxByte?: number;
  signal?: AbortSignal;
  /** Dove doveva andare quando è stata salvata: se il nome ora porta altrove, ci si ferma. */
  atteso?: 'casa' | 'fuori';
}

export interface RispostaJson {
  stato: number;
  testo: string;
}

/** POST di un JSON. Non segue rinvii, non usa proxy, non riusa connessioni. */
export async function inviaJson(r: RichiestaJson, opzioni: OpzioniRete): Promise<RispostaJson> {
  const scadenza = new AbortController();
  const timer = setTimeout(() => scadenza.abort(), r.timeoutMs);
  const signal = r.signal ? AbortSignal.any([r.signal, scadenza.signal]) : scadenza.signal;
  const interrotta = () =>
    r.signal?.aborted
      ? new ModelloError('annullata', 'Richiesta annullata.')
      : new ModelloError('tempo', `Il modello non ha risposto entro ${Math.round(r.timeoutMs / 100) / 10} secondi.`);
  try {
    // La risoluzione del nome non si può annullare: si smette di aspettarla.
    const destinazione = await new Promise<Destinazione>((resolve, reject) => {
      if (signal.aborted) {
        reject(interrotta());
        return;
      }
      signal.addEventListener('abort', () => reject(interrotta()), { once: true });
      controllaDestinazione(r.url, opzioni).then(resolve, reject);
    });
    if (r.atteso && destinazione.dove !== r.atteso) {
      throw new ModelloError('indirizzo', r.atteso === 'casa'
        ? 'Questo modello doveva restare in casa, ma il suo nome ora porta su Internet. Non è stato inviato nulla: controlla il collegamento e salvalo di nuovo.'
        : 'Il nome di questo modello ora porta alla rete interna. Non è stato inviato nulla: controlla il collegamento e salvalo di nuovo.');
    }
    return await spedisci(r, destinazione.indirizzi, opzioni, signal, interrotta);
  } finally {
    clearTimeout(timer);
  }
}

function spedisci(
  r: RichiestaJson,
  indirizzi: string[],
  opzioni: OpzioniRete,
  signal: AbortSignal,
  interrotta: () => ModelloError,
): Promise<RispostaJson> {
  const maxByte = r.maxByte ?? MAX_RISPOSTA_BYTE;
  const corpo = Buffer.from(JSON.stringify(r.corpo), 'utf8');
  const elenco = indirizzi.map((address) => ({ address, family: isIP(address) }));
  const giaRisolto: LookupFunction = (_host, opz, cb) => {
    if (opz.all) cb(null, elenco);
    else cb(null, elenco[0].address, elenco[0].family);
  };
  return new Promise((resolve, reject) => {
    const opz = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'differen-live',
        'content-length': String(corpo.length),
        ...r.intestazioni,
      },
      lookup: giaRisolto,
      signal,
    };
    const suRisposta = (res: IncomingMessage) => {
      const stato = res.statusCode ?? 0;
      const fallisci = (err: ModelloError) => {
        reject(err);
        res.destroy();
      };
      if (stato >= 300 && stato < 400) {
        fallisci(new ModelloError('rinvio', 'L’indirizzo rimanda altrove e i rinvii non si seguono: scrivi l’indirizzo finale.'));
        return;
      }
      if (![undefined, 'identity'].includes(res.headers['content-encoding'])) {
        fallisci(new ModelloError('risposta', 'Il modello ha risposto in un formato compresso non richiesto.'));
        return;
      }
      const pezzi: Buffer[] = [];
      let totale = 0;
      res.on('data', (p: Buffer) => {
        totale += p.length;
        if (totale > maxByte) fallisci(new ModelloError('troppo-lunga', 'La risposta del modello è troppo grande ed è stata interrotta.'));
        else pezzi.push(p);
      });
      res.on('end', () => resolve({ stato, testo: Buffer.concat(pezzi).toString('utf8') }));
      res.on('error', () => reject(signal.aborted ? interrotta() : new ModelloError('rete', 'La risposta del modello si è interrotta a metà.')));
    };
    const req = r.url.protocol === 'https:'
      ? richiestaHttps(r.url, { ...opz, agent: new AgenteHttps({ keepAlive: false, ca: opzioni.ca }) }, suRisposta)
      : richiestaHttp(r.url, { ...opz, agent: new AgenteHttp({ keepAlive: false }) }, suRisposta);
    req.on('error', (err: NodeJS.ErrnoException) => reject(signal.aborted ? interrotta() : erroreDiRete(err)));
    req.end(corpo);
  });
}

function erroreDiRete(err: NodeJS.ErrnoException): ModelloError {
  const codice = /^[A-Z][A-Z0-9_]{2,60}$/.test(err.code ?? '') ? err.code! : 'errore di rete';
  if (codice === 'ECONNREFUSED') return new ModelloError('rete', 'Nessuno risponde a questo indirizzo: il server del modello è acceso?');
  if (/CERT|TLS|SSL|SIGNED|VERIFY/.test(codice)) return new ModelloError('rete', `Il certificato del server non è valido (${codice}).`);
  return new ModelloError('rete', `Collegamento non riuscito (${codice}).`);
}
