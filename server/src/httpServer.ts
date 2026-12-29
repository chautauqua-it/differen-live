// Wrapper HTTP minimo sulla logica di service.ts e live.ts. Nessun
// framework esterno: solo node:http, per restare a zero dipendenze.
//
// Canale Live: scelto SSE (Server-Sent Events, sopra node:http) + POST
// per i comandi, invece di WebSocket — vedi README "Canale Live" per la
// motivazione (npm install senza accesso di rete in questo ambiente; SSE
// basta perché il pubblico deve solo ricevere lo stato, non mandare dati
// in tempo reale se non il voto, già coperto da un POST separato).
//
// Esposizione pubblica (vedi THREAT-MODEL.md): chiave di amministrazione
// per creare sessioni/leggere il registro, limite di frequenza per IP su
// voto/comando, corpo delle richieste con tetto di byte, intestazioni di
// sicurezza su ogni risposta, nessuno stack trace nelle risposte di errore
// (ogni eccezione inattesa diventa un 500 generico, loggato solo lato
// server) e revoca del token di regia che chiude anche lo stream SSE già
// aperto entro il prossimo heartbeat.

import { createReadStream, statSync } from 'node:fs';
import { extname } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { openLink, presentazioneDelLink, destinatarioDelLink, downloadMarkedPdf, lookupCopyCode, type DownloadPdfDeps } from './service.ts';
import type { AccessLog } from './accessLog.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import { creaImpostazioni, type Impostazioni } from './impostazioni.ts';
import { creaVersioniApi, type VersioniApi } from './versioniApi.ts';
import { creaContinuaApi, creaContinuaPubblico, richiestaDaStessaOrigine, type ContinuaApi, type ContinuaPubblico, type LimitiContinua } from './continuaApi.ts';
import { creaGestioneApi, type ArchivioLink, type GestioneApi } from './gestioneApi.ts';
import { ArchivioAppunti, slideDiIncontro } from './senzaSlide.ts';
import type { ContinuaStore, GestoreDomandaGirata } from './continuaStore.ts';
import { creaSeguito, type Seguito } from './seguitoApi.ts';
import type { ConnettoreSeguito } from './seguitoEsporta.ts';
import type { SeguitoStore } from './seguitoStore.ts';
import { loadParsedPresentation, percorsoFileMarchio } from './presentationContent.ts';
import { linguaDi } from '../../copione/src/versioni.ts';
import { importHype } from '../../client/src/hype/hype.ts';
import {
  LiveRegistry,
  TooManySessionsError,
  MESSAGGI_DOMANDA,
  applyLiveCommand,
  creaAlleggeritore,
  mazzoPubblico,
  generateRegiaToken,
  generateVoterId,
  type LiveCommand,
} from './live.ts';
import { encodeQrSvg, QrTooLongError } from './qr.ts';
import { creaSchermiApi } from './schermiApi.ts';
import type { ConfigIce } from './ice.ts';
import type { OpzioniSchermi } from './schermi.ts';
import { creaLentiApi } from './lentiApi.ts';
import { SENZA_MANO, type FonteMano, type MessaggioMano } from './mano.ts';
import { liveAssets, renderScreenPage, renderPresenterPage, renderPresenterErrorPage, renderVotePage, renderLetturaPage, renderLetturaErrorPage } from './livePages.ts';
import { InManutenzioneError, Manutenzione, creaManutenzioneApi, rispondiInManutenzione } from './manutenzione.ts';
import { ascoltoAssets, creaAscoltoApi, type AscoltoApi } from './ascoltoApi.ts';
import type { Trascrittore } from './trascrittore.ts';
import { provaAssets, renderProvaPage, renderProvaErrorPage } from './provaPages.ts';
import {
  SalaProvaRegistry,
  TroppeProveError,
  applySalaProvaCommand,
  generateProvaToken,
  type SalaProvaCommand,
} from './salaProva.ts';
import {
  ConnectionLimiter,
  FINESTRA_NUOVE_PERSONE_MS,
  HTML_CSP,
  MAX_PERSONE_PER_IP,
  MAX_SPETTATORI,
  NON_HTML_CSP,
  RateLimiter,
  VOTI_SENZA_COLLEGAMENTO,
  cookieElettore,
  elettoreDaCookie,
  permessi,
  genericErrorBody,
  readJsonBodyLimited,
  safeEqual,
  securityHeaders,
  clientIpFrom,
} from './security.ts';

export interface RateLimitConfig {
  max: number;
  windowMs: number;
}

export interface HttpServerDeps extends DownloadPdfDeps {
  log: AccessLog;
  liveRegistry: LiveRegistry;
  /** While active nobody opens rooms (manutenzione.ts). Default: one that starts open. */
  manutenzione?: Manutenzione;
  /** Sale di prova: indipendenti dal canale Live, creabili anche senza una sessione Live attiva. */
  salaProvaRegistry?: SalaProvaRegistry;
  /** Modello per la sala di prova quando manca il pannello Impostazioni · Modelli (es. test, comando esterno dedicato). */
  salaProvaProvider?: LlmProvider;
  /** Chiave di amministrazione: richiesta per creare sessioni Live e per /verifica-copia. */
  adminKey: string;
  /** Default: 30 richieste ogni 10s per IP. */
  comandoRateLimit?: RateLimitConfig;
  manoRateLimit?: RateLimitConfig;
  /** Default: 400 richieste ogni 10s per IP (una sala intera può avere un solo IP). */
  votoRateLimit?: RateLimitConfig;
  /** Default: 10 voti ogni 10s per persona. */
  votoPersonaRateLimit?: RateLimitConfig;
  /** Default: 400 persone nuove (senza un cookie nostro) ogni 10 minuti per IP: il freno per chi cancella i cookie. */
  nuovePersoneRateLimit?: RateLimitConfig;
  /** Default: 1500 spettatori collegati insieme, 400 per IP. */
  spettatori?: { max: number; perIp: number };
  /** Default: 60 aperture o PDF di link personali ogni 10s per IP. */
  letturaRateLimit?: RateLimitConfig;
  /** Modello per «dalla domanda alla slide»; se manca, il pubblico può comunque fare e votare domande. */
  domandaProvider?: LlmProvider;
  /** Impostazioni › Modelli. Se c'è, decide lui il modello delle slide dal vivo, al posto di `domandaProvider`. */
  modelli?: GestoreModelli;
  /** Default 45000ms: tempo massimo per preparare una slide. */
  preparazioneTimeoutMs?: number;
  /** Default: 400 richieste ogni 10s per IP (una sala intera può avere un solo IP). */
  domandaIpRateLimit?: RateLimitConfig;
  /** Default: 6 richieste (domande o voti) ogni 10s per persona. */
  domandaPersonaRateLimit?: RateLimitConfig;
  /** Default 20000ms: intervallo di heartbeat SSE (anche per rilevare una revoca su /regia). Configurabile per i test. */
  sseHeartbeatMs?: number;
  /** Tempo massimo di una decisione/reazione nella sala di prova: default in security.ts, configurabile per i test. */
  provaTimeoutMs?: number;
  provaReazioneTimeoutMs?: number;
  /** Schermi abbinati con un codice: durate, configurabili per i test. */
  schermi?: OpzioniSchermi & { battitoMs?: number; attesaRegiaMs?: number };
  /** STUN e TURN per la «Demo» (ice.ts); se mancano, funziona sulla stessa rete. */
  ice?: ConfigIce;
  /** Cartella delle presentazioni (dove vivono gli `<id>.hype.md`): se c'è, abilita «Una storia, molte versioni» su /versioni/*; le versioni nascono lì accanto, mai altrove. */
  cartellaPresentazioni?: string;
  /** Se presente, abilita la pagina di gestione su /gestione, con i link personali creati da lì. */
  archivioLink?: ArchivioLink;
  /** Se presente, abilita «la presentazione che continua da sola» su /continua/* e sulle domande del link personale (/p/<link>/domanda*). */
  continuaStore?: ContinuaStore;
  /** Modello per «dopo-incontro» quando manca il pannello Impostazioni › Modelli (come `domandaProvider`). */
  continuaProvider?: LlmProvider;
  /** Punto di aggancio per un connettore futuro (email, webhook…): vedi continuaStore.ts. */
  onDomandaGirata?: GestoreDomandaGirata;
  continuaLimiti?: LimitiContinua;
  /** Se presente, abilita «dalla sala al progetto»: promesse e decisioni dal vivo e la pagina /seguito/*. */
  seguitoStore?: SeguitoStore;
  /** Modello per «seguito» quando manca il pannello Impostazioni › Modelli (come `domandaProvider`). */
  seguitoProvider?: LlmProvider;
  /** Dove consegnare le voci approvate, su richiesta di chi presenta: vedi SEGUITO.md. */
  connettoreSeguito?: ConnettoreSeguito;
  /** Motore di trascrizione locale per «la regia che ascolta»; se manca, resta spenta e lo dice. */
  trascrittore?: Trascrittore;
}

const VOTER_COOKIE = 'differen_live_voter';
const LIVE_ASSETS = { ...liveAssets(), ...ascoltoAssets() };
const PROVA_ASSETS = provaAssets();

export function withSecurity(csp: string, headers: Record<string, string> = {}): Record<string, string> {
  return { ...securityHeaders(csp), ...headers };
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, withSecurity(NON_HTML_CSP, { 'content-type': 'application/json' }));
  res.end(JSON.stringify(body));
}

export function sendHtml(res: ServerResponse, status: number, html: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, withSecurity(HTML_CSP, { 'content-type': 'text/html; charset=utf-8', ...extra }));
  res.end(html);
}

function sendInternalError(res: ServerResponse, err: unknown): void {
  // Mai lo stack o il messaggio grezzo dell'eccezione al chiamante: solo un
  // log lato server (stderr, non raggiunge la risposta HTTP).
  console.error('[differen-live] errore interno:', err);
  if (!res.headersSent) {
    sendJson(res, 500, genericErrorBody());
  } else {
    res.end();
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key.length > 0) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

function regiaTokenFrom(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers['x-regia-token'];
  if (typeof header === 'string' && header.length > 0) return header;
  const fromQuery = url.searchParams.get('token');
  return fromQuery ?? undefined;
}

function hasValidAdminKey(req: IncomingMessage, adminKey: string): boolean {
  const header = req.headers['x-admin-key'];
  return typeof header === 'string' && header.length > 0 && safeEqual(header, adminKey);
}

const SSE_HEARTBEAT_MS = 20000;

export interface SseOptions {
  /** Se presente, rivalutato a ogni scrittura: false chiude lo stream (es. token di regia revocato/scaduto). */
  isStillAuthorized?: () => boolean;
  heartbeatMs?: number;
  /**
   * Scrive solo se lo stato è cambiato. Per il pubblico non è solo risparmio:
   * un evento identico rivelerebbe che il relatore sta preparando qualcosa.
   */
  soloSeCambia?: boolean;
  /** Ultimo passaggio prima dell'invio, dopo il confronto di `soloSeCambia` (che vale sullo stato intero). */
  prepara?: (dati: unknown) => unknown;
  /** Laser, inchiostro e sipario (mano.ts). `punta` falso: solo ciò che resta, per chi segue dal telefono. */
  mano?: { fonte: FonteMano; punta: boolean };
  /** Chiamata una volta sola, quando lo stream finisce. */
  allaFine?: () => void;
}

/**
 * SSE: headers comuni + primo invio, poi un evento a ogni 'change' della
 * sessione, più un heartbeat periodico (commento SSE, nessun dato) perché
 * un proxy/browser intermedio non chiuda una connessione idle. Robusta a
 * disconnessione+riconnessione del client: ogni scrittura è guardata, e la
 * pulizia (listener + timer) avviene una sola volta, sia su 'close' che su
 * un eventuale 'error' della richiesta o della risposta. Se `isStillAuthorized`
 * è passato (vista regia) e torna false, lo stream si chiude da solo entro
 * il prossimo heartbeat: una revoca non lascia una connessione già aperta
 * a ricevere comunque le slide/note.
 *
 * Chi non legge non fa crescere la memoria: finché il messaggio precedente non
 * è partito non se ne accoda un altro (poi arriva solo lo stato più recente),
 * e dopo due battiti a vuoto la connessione si chiude.
 */
export function startSse(
  req: IncomingMessage,
  res: ServerResponse,
  session: { on(event: 'change', cb: () => void): unknown; off?(event: 'change', cb: () => void): unknown },
  send: () => unknown,
  options: SseOptions = {},
): void {
  req.socket.setNoDelay(true);
  res.writeHead(200, withSecurity(NON_HTML_CSP, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  }));
  let closed = false;
  let heartbeat: NodeJS.Timeout | undefined;
  let inSospeso = false;
  let battitiFermi = 0;
  const safeWrite = (chunk: string) => {
    if (closed || res.writableEnded || res.destroyed) return;
    try {
      res.write(chunk);
    } catch {
      // il client si e' disconnesso a meta' scrittura: la pulizia arriva da 'close'/'error'.
    }
  };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    (session as unknown as { removeListener(event: 'change', cb: () => void): unknown }).removeListener(
      'change',
      onChange,
    );
    options.mano?.fonte.off('mano', scriviMano);
    options.allaFine?.();
  };
  let ultimo = '';
  const write = (battito = false) => {
    if (closed) return;
    if (options.isStillAuthorized && !options.isStillAuthorized()) {
      safeWrite(': token di regia non più valido, chiusura\n\n');
      cleanup();
      if (res.writableNeedDrain) res.destroy();
      else res.end();
      return;
    }
    if (res.writableNeedDrain) {
      inSospeso = true;
      if (battito) battitiFermi += 1;
      if (battitiFermi >= 2) {
        cleanup();
        res.destroy();
      }
      return;
    }
    battitiFermi = 0;
    const stato = send();
    const dati = JSON.stringify(stato);
    if (options.soloSeCambia && !battito && dati === ultimo) return;
    ultimo = dati;
    safeWrite(`data: ${options.prepara ? JSON.stringify(options.prepara(stato)) : dati}\n\n`);
  };
  // Sempre dopo la slide a cui si riferisce. Chi ha saltato una revisione, o è appena arrivato, riceve tutto.
  let revMano = SENZA_MANO;
  let manoInSospeso = false;
  const scriviMano = (m?: MessaggioMano) => {
    if (!options.mano || closed || (options.isStillAuthorized && !options.isStillAuthorized())) return;
    const { fonte, punta } = options.mano;
    const manda = (dati: unknown) => safeWrite(`event: mano\ndata: ${JSON.stringify(dati)}\n\n`);
    if (m && 'punta' in m) {
      if (punta && !res.writableNeedDrain) manda(m);
      return;
    }
    if (fonte.rev() === revMano) return;
    if (res.writableNeedDrain) {
      manoInSospeso = true;
      return;
    }
    if (m && m.prima === revMano) manda({ tratto: m.tratto });
    else manda({ tutto: fonte.stato() });
    revMano = fonte.rev();
  };
  const onChange = () => {
    write();
    scriviMano();
  };
  session.on('change', onChange);
  options.mano?.fonte.on('mano', scriviMano);
  heartbeat = setInterval(() => write(true), options.heartbeatMs ?? SSE_HEARTBEAT_MS);
  res.on('drain', () => {
    if (inSospeso) {
      inSospeso = false;
      write();
    }
    if (manoInSospeso) {
      manoInSospeso = false;
      scriviMano();
    }
  });
  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('error', cleanup);
  write();
  scriviMano();
}

const TIPI_FILE: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

/** Consegna un file già confinato da chi chiama. Con `Range`, che alcuni browser pretendono per i video. */
export function sendFile(req: IncomingMessage, res: ServerResponse, percorso: string | undefined): void {
  const tipo = percorso && TIPI_FILE[extname(percorso).toLowerCase()];
  if (!percorso || !tipo) {
    sendJson(res, 404, { ok: false, message: 'file non trovato' });
    return;
  }
  const totale = statSync(percorso).size;
  // La CSP senza origini vale anche qui: un SVG aperto da solo non esegue nulla.
  const headers = withSecurity(NON_HTML_CSP, { 'content-type': tipo, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=300' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let inizio = 0;
  let fine = totale - 1;
  const parziale = m !== null && (m[1] !== '' || m[2] !== '');
  if (parziale) {
    if (m[1] === '') inizio = Math.max(0, totale - Number(m[2]));
    else {
      inizio = Number(m[1]);
      if (m[2] !== '') fine = Math.min(fine, Number(m[2]));
    }
    if (inizio > fine) {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${totale}` });
      res.end();
      return;
    }
    headers['content-range'] = `bytes ${inizio}-${fine}/${totale}`;
  }
  headers['content-length'] = String(Math.max(0, fine - inizio + 1));
  res.writeHead(parziale ? 206 : 200, headers);
  if (totale === 0) {
    res.end();
    return;
  }
  const flusso = createReadStream(percorso, { start: inizio, end: fine });
  flusso.on('error', () => res.destroy());
  res.on('close', () => flusso.destroy());
  flusso.pipe(res);
}

/** Come decodeURIComponent, ma una codifica rotta è un nome che non esiste, non un errore interno. */
export function decodifica(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
}

interface Limiti {
  comando: RateLimiter;
  mano: RateLimiter;
  voto: { ip: RateLimiter; persona: RateLimiter };
  domanda: { ip: RateLimiter; persona: RateLimiter };
  nuovePersone: RateLimiter;
  lettura: RateLimiter;
  spettatori: ConnectionLimiter;
}

export function createHttpServer(date: HttpServerDeps): Server {
  const manutenzione = date.manutenzione ?? new Manutenzione(date.liveRegistry, date.salaProvaRegistry);
  const deps: HttpServerDeps = { ...date, manutenzione };
  const limite = (scelto: RateLimitConfig | undefined, max: number, windowMs = 10_000) => new RateLimiter(scelto?.max ?? max, scelto?.windowMs ?? windowMs);
  const limiti: Limiti = {
    comando: limite(deps.comandoRateLimit, 30),
    // Un puntatore che si muove manda una ventina di messaggi al secondo.
    mano: limite(deps.manoRateLimit, 500),
    voto: { ip: limite(deps.votoRateLimit, MAX_PERSONE_PER_IP), persona: limite(deps.votoPersonaRateLimit, 10) },
    domanda: { ip: limite(deps.domandaIpRateLimit, MAX_PERSONE_PER_IP), persona: limite(deps.domandaPersonaRateLimit, 6) },
    nuovePersone: limite(deps.nuovePersoneRateLimit, MAX_PERSONE_PER_IP, FINESTRA_NUOVE_PERSONE_MS),
    lettura: limite(deps.letturaRateLimit, 60),
    spettatori: new ConnectionLimiter(deps.spettatori?.max ?? MAX_SPETTATORI, deps.spettatori?.perIp ?? MAX_PERSONE_PER_IP),
  };
  const sseHeartbeatMs = deps.sseHeartbeatMs ?? SSE_HEARTBEAT_MS;
  const impostazioni = deps.modelli && creaImpostazioni(deps.modelli, deps.adminKey);
  const versioniApi =
    deps.cartellaPresentazioni &&
    creaVersioniApi({ presentations: deps.presentations, cartellaPresentazioni: deps.cartellaPresentazioni, modelli: deps.modelli, adminKey: deps.adminKey });
  const continuaDeps = deps.continuaStore && {
    presentations: deps.presentations,
    store: deps.continuaStore,
    modelli: deps.modelli,
    provider: deps.continuaProvider,
    adminKey: deps.adminKey,
    onDomandaGirata: deps.onDomandaGirata,
    limiti: deps.continuaLimiti,
  };
  const continuaApi = continuaDeps && creaContinuaApi(continuaDeps);
  const continuaPubblico = continuaDeps && creaContinuaPubblico(continuaDeps);

  const seguito = deps.seguitoStore && creaSeguito({ ...deps, store: deps.seguitoStore });
  const ascoltoApi = creaAscoltoApi(deps.trascrittore);
  const archivioAppunti = deps.cartellaPresentazioni ? new ArchivioAppunti(deps.cartellaPresentazioni) : undefined;
  const gestioneApi = deps.archivioLink && creaGestioneApi({ ...deps, archivioLink: deps.archivioLink, archivioAppunti });

  const schermi = creaSchermiApi(deps, deps.schermi, deps.schermi?.battitoMs);
  const lenti = creaLentiApi(deps);
  const inManutenzione = creaManutenzioneApi(manutenzione, deps.adminKey);

  return createServer((req, res) => {
    try {
      const url = indirizzo(req);
      if (url && inManutenzione(req, res, url)) return;
      if (url && schermi.gestisci(req, res, url)) return;
      if (url && lenti.gestisci(req, res, url)) return;
      handleRequest(req, res, deps, limiti, sseHeartbeatMs, impostazioni, versioniApi, continuaApi, continuaPubblico, gestioneApi, seguito, ascoltoApi);
    } catch (err) {
      sendInternalError(res, err);
    }
  });
}

/** L'indirizzo richiesto; undefined se è malformato (risponde poi `handleRequest`). */
function indirizzo(req: IncomingMessage): URL | undefined {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    decodeURIComponent(url.pathname);
    return url;
  } catch {
    return undefined;
  }
}

/** Apre la sala di una presentazione; undefined se non esiste o non ha slide. */
export function avviaLive(deps: HttpServerDeps, presentationId: string, req: IncomingMessage) {
  deps.manutenzione?.ammetti(req);
  const parsed = loadParsedPresentation(deps.presentations, presentationId);
  if (!parsed || parsed.slides.length === 0) return undefined;
  const senzaSlide = deps.cartellaPresentazioni ? new ArchivioAppunti(deps.cartellaPresentazioni).leggi(presentationId) : undefined;
  const session = deps.liveRegistry.create({
    presentationId,
    slides: senzaSlide ? slideDiIncontro(senzaSlide) : parsed.slides,
    title: senzaSlide?.titolo ?? parsed.title,
    senzaSlide,
    regiaToken: generateRegiaToken(),
    domandaProvider: deps.modelli?.fornitore('dal-vivo', presentationId) ?? deps.domandaProvider,
    preparazioneTimeoutMs: deps.preparazioneTimeoutMs,
    colori: parsed.colori,
    marchio: parsed.marchio,
  });
  if (senzaSlide) session.domande.impostaAperte(senzaSlide.domandeAperteAllAvvio);
  return { session, avvisi: parsed.avvisi };
}

/** Come avviaLive, per la sala di prova. */
export function avviaProva(deps: HttpServerDeps, registro: SalaProvaRegistry, presentationId: string, req: IncomingMessage) {
  deps.manutenzione?.ammetti(req);
  const parsed = loadParsedPresentation(deps.presentations, presentationId);
  if (!parsed || parsed.slides.length === 0) return undefined;
  const sessione = registro.create({
    presentationId,
    slides: parsed.slides,
    title: parsed.title,
    token: generateProvaToken(),
    provider: deps.modelli?.fornitore('sala-prova', presentationId) ?? deps.salaProvaProvider,
    timeoutMs: deps.provaTimeoutMs,
    reazioneTimeoutMs: deps.provaReazioneTimeoutMs,
  });
  return { sessione, avvisi: parsed.avvisi };
}

/** Un sondaggio aperto da chi arriva via HTTPS deve restare su HTTPS: il protocollo lo dichiara nginx. */
export function indirizzoVoto(req: IncomingMessage, presentationId: string): string {
  const protocollo = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return `${protocollo}://${req.headers.host ?? 'localhost'}/live/${encodeURIComponent(presentationId)}/vota`;
}

/**
 * Chi è, in modo anonimo: l'id del cookie firmato oppure, entro il limite di
 * persone nuove per IP, uno appena creato. Undefined = limite raggiunto.
 */
function persona(req: IncomingMessage, res: ServerResponse, presentationId: string, segreto: string, nuove: RateLimiter): string | undefined {
  const nota = elettoreDaCookie(segreto, parseCookies(req.headers.cookie)[VOTER_COOKIE]);
  if (nota) return nota;
  if (!nuove.check(clientIpFrom(req)).allowed) return undefined;
  const id = generateVoterId();
  res.setHeader(
    'set-cookie',
    `${VOTER_COOKIE}=${cookieElettore(segreto, id)}; Path=/live/${encodeURIComponent(presentationId)}; HttpOnly; SameSite=Lax` +
      (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''),
  );
  return id;
}

function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: HttpServerDeps,
  limiti: Limiti,
  sseHeartbeatMs: number,
  impostazioni?: Impostazioni,
  versioniApi?: VersioniApi,
  continuaApi?: ContinuaApi,
  continuaPubblico?: ContinuaPubblico,
  gestioneApi?: GestioneApi,
  seguito?: Seguito,
  ascoltoApi?: AscoltoApi,
): void {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
    decodeURIComponent(url.pathname); // codifica rotta: vale per ogni rotta qui sotto
  } catch {
    sendJson(res, 404, { ok: false, message: 'non trovato' });
    return;
  }
  const method = req.method ?? 'GET';

  if (impostazioni && /^\/impostazioni(\/|$)/.test(url.pathname)) {
    impostazioni(req, res, url.pathname).catch((err) => sendInternalError(res, err));
    return;
  }

  if (gestioneApi && /^\/gestione(\/|$)/.test(url.pathname)) {
    gestioneApi(req, res, url.pathname).catch((err) => sendInternalError(res, err));
    return;
  }

  if (versioniApi && /^\/versioni(\/|$)/.test(url.pathname)) {
    versioniApi(req, res, url.pathname).catch((err) => sendInternalError(res, err));
    return;
  }

  if (continuaApi && /^\/continua(\/|$)/.test(url.pathname)) {
    continuaApi(req, res, url.pathname).catch((err) => sendInternalError(res, err));
    return;
  }

  const segnaMatch = url.pathname.match(/^\/live\/([^/]+)\/seguito$/);
  if (seguito && (segnaMatch || /^\/seguito(\/|$)/.test(url.pathname))) {
    (segnaMatch ? seguito.dalVivo(req, res, decodeURIComponent(segnaMatch[1])) : seguito.pagina(req, res, url.pathname)).catch((err) => sendInternalError(res, err));
    return;
  }

  // --- Asset statici del canale Live (CSS/JS, CSP senza inline) -----------
  const assetMatch = url.pathname.match(/^\/live\/assets\/([a-zA-Z0-9_.-]+)$/);
  if (assetMatch && method === 'GET') {
    const asset = Object.hasOwn(LIVE_ASSETS, assetMatch[1]) ? LIVE_ASSETS[assetMatch[1]] : undefined;
    if (!asset) {
      sendJson(res, 404, { ok: false, message: 'asset sconosciuto' });
      return;
    }
    res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': asset.contentType }));
    res.end(asset.body);
    return;
  }

  // --- Asset statici della sala di prova ----------------------------------
  const provaAssetMatch = url.pathname.match(/^\/prova\/assets\/([a-zA-Z0-9_.-]+)$/);
  if (provaAssetMatch && method === 'GET') {
    const asset = Object.hasOwn(PROVA_ASSETS, provaAssetMatch[1]) ? PROVA_ASSETS[provaAssetMatch[1]] : undefined;
    if (!asset) {
      sendJson(res, 404, { ok: false, message: 'asset sconosciuto' });
      return;
    }
    res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': asset.contentType }));
    res.end(asset.body);
    return;
  }

  // --- Vista e PDF marchiato -------------------------------------------
  if (method === 'GET') {
    const pdfMatch = url.pathname.match(/^\/p\/(.+)\/pdf$/);
    // Aprire un link scrive nel registro e prepara pagina o PDF: ha un limite. I file della pagina no.
    if (/^\/p\/[^/]+(\/pdf)?$/.test(url.pathname) && !limiti.lettura.check(clientIpFrom(req)).allowed) {
      sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
      return;
    }
    if (pdfMatch) {
      const token = decodeURIComponent(pdfMatch[1]);
      const result = downloadMarkedPdf(token, deps);
      if (result.status !== 200) {
        sendJson(res, result.status, result.body);
        return;
      }
      res.writeHead(200, withSecurity(NON_HTML_CSP, {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${result.fileName}"`,
        'content-length': String(result.pdf.length),
      }));
      res.end(result.pdf);
      return;
    }

    // /verifica-copia espone dati personali (nome del destinatario): solo con la chiave di amministrazione.
    const verifyMatch = url.pathname.match(/^\/verifica-copia\/(.+)$/);
    if (verifyMatch) {
      if (!hasValidAdminKey(req, deps.adminKey)) {
        sendJson(res, 403, { ok: false, message: 'chiave di amministrazione mancante o non valida' });
        return;
      }
      const code = decodeURIComponent(verifyMatch[1]);
      const found = lookupCopyCode(code, deps.log);
      if (!found) {
        sendJson(res, 404, { ok: false, message: 'codice copia sconosciuto' });
        return;
      }
      sendJson(res, 200, { ok: true, ...found });
      return;
    }

    // Media e marchio per la pagina di lettura: il link si ricontrolla a ogni file, revoca compresa.
    const fileLink = url.pathname.match(/^\/p\/([^/]+)\/(media|marchio)\/([^/]+)$/);
    if (fileLink) {
      const presentationId = presentazioneDelLink(decodifica(fileLink[1]), deps);
      const parsed = presentationId === undefined ? undefined : loadParsedPresentation(deps.presentations, presentationId);
      const nome = decodifica(fileLink[3]);
      let percorso: string | undefined;
      if (presentationId !== undefined && parsed) {
        if (fileLink[2] === 'marchio') percorso = parsed.marchio && percorsoFileMarchio(deps.presentations, presentationId, parsed.marchio, nome);
        else if (parsed.slides.some((s) => s.vista?.media.includes(nome))) percorso = deps.presentations.media?.(presentationId, nome);
      }
      sendFile(req, res, percorso);
      return;
    }

    // «La presentazione che continua da sola»: elenco delle PROPRIE domande,
    // prima del catch-all `viewMatch` sotto (che altrimenti intercetterebbe
    // anche "/p/<token>/domande" trattandolo come un token con suffisso).
    if (continuaPubblico) {
      const domandeListMatch = url.pathname.match(/^\/p\/([^/]+)\/domande$/);
      if (domandeListMatch) {
        const dest = destinatarioDelLink(decodifica(domandeListMatch[1]), deps);
        if (!dest) {
          sendJson(res, 404, { ok: false, message: 'il link non è valido, è scaduto o è stato revocato' });
          return;
        }
        const r = continuaPubblico.lista(dest.presentationId, dest.recipientId);
        sendJson(res, r.status, r.body);
        return;
      }
    }

    const viewMatch = url.pathname.match(/^\/p\/(.+)$/);
    if (viewMatch) {
      const token = decodeURIComponent(viewMatch[1]);
      const result = openLink(token, deps);
      // Un browser vede la presentazione; un programma continua a ricevere l'esito in JSON.
      if ((req.headers.accept ?? '').includes('text/html')) {
        const senzaCopia = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
        const parsed = result.status === 200 ? loadParsedPresentation(deps.presentations, result.body.presentationId ?? '') : undefined;
        if (parsed) {
          const continua = continuaPubblico && result.body.presentationId ? continuaPubblico.informativa(result.body.presentationId, destinatarioDelLink(token, deps)?.recipientId ?? '') : undefined;
          // La lingua dell'interfaccia del destinatario segue quella della presentazione (linguaDi): la risposta
          // automatica arriva nella stessa lingua, vedi continuaApi.ts.
          let lingua: 'it' | 'en' = 'it';
          const markdownAttuale = result.body.presentationId ? deps.presentations.load(result.body.presentationId) : undefined;
          if (markdownAttuale !== undefined) {
            try {
              lingua = linguaDi(importHype(markdownAttuale, result.body.presentationId!, parsed.title ?? ''));
            } catch {
              // Un file che il lettore a blocchi rifiuta non deve rompere la lettura: resta l'italiano.
            }
          }
          sendHtml(res, 200, renderLetturaPage(mazzoPubblico(parsed), { continua, lingua }), senzaCopia);
        }
        else {
          const [stato, testo] = result.status === 410
            ? [410, 'Chi te l’ha inviata ha chiuso l’accesso. Se ti serve ancora, chiedi un nuovo link.']
            : result.status === 200
              ? [404, 'Questa presentazione non è più disponibile.']
              : [result.status, 'Il link non è valido o è scaduto. Controlla di averlo copiato per intero.'];
          sendHtml(res, stato as number, renderLetturaErrorPage(testo as string), senzaCopia);
        }
        return;
      }
      sendJson(res, result.status, result.body);
      return;
    }
  }

  // --- «La presentazione che continua da sola»: azioni POST sul link personale.
  // Il link firmato resta l'unica autorizzazione, anche qui (mai un cookie o
  // un id scelto dal chiamante): `destinatarioDelLink` ricontrolla firma,
  // scadenza e revoca a ogni chiamata, come per la vista e il PDF.
  if (continuaPubblico && method === 'POST' && /^\/p\/[^/]+\/domanda(\/|$)/.test(url.pathname)) {
    if (!richiestaDaStessaOrigine(req)) {
      sendJson(res, 403, { ok: false, message: 'richiesta da un altro sito' });
      return;
    }
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
      sendJson(res, 415, { ok: false, message: 'atteso JSON' });
      return;
    }
    const domandaAzioneMatch = url.pathname.match(/^\/p\/([^/]+)\/domanda\/([^/]+)\/(gira|annulla)$/);
    if (domandaAzioneMatch && method === 'POST') {
      const dest = destinatarioDelLink(decodifica(domandaAzioneMatch[1]), deps);
      if (!dest) {
        sendJson(res, 404, { ok: false, message: 'il link non è valido, è scaduto o è stato revocato' });
        return;
      }
      const domandaId = decodifica(domandaAzioneMatch[2]);
      const azione = domandaAzioneMatch[3] === 'gira' ? continuaPubblico.gira(dest.presentationId, dest.recipientId, domandaId) : continuaPubblico.annulla(dest.presentationId, dest.recipientId, domandaId);
      azione.then((r) => sendJson(res, r.status, r.body)).catch((err) => sendInternalError(res, err));
      return;
    }

    const domandaNuovaMatch = url.pathname.match(/^\/p\/([^/]+)\/domanda$/);
    if (domandaNuovaMatch && method === 'POST') {
      const dest = destinatarioDelLink(decodifica(domandaNuovaMatch[1]), deps);
      if (!dest) {
        sendJson(res, 404, { ok: false, message: 'il link non è valido, è scaduto o è stato revocato' });
        return;
      }
      readJsonBodyLimited(req)
        .then((bodyResult) => {
          if (!bodyResult.ok) {
            sendJson(res, bodyResult.reason === 'too-large' ? 413 : 400, {
              ok: false,
              message: bodyResult.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido',
            });
            return;
          }
          return continuaPubblico
            .creaDomanda(dest.presentationId, dest.recipientId, bodyResult.body.testo, req)
            .then((r) => sendJson(res, r.status, r.body));
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }
  }

  // --- Pagine Live (schermo pubblico, relatore, voto) --------------------
  const pageMatch = url.pathname.match(/^\/live\/([^/]+)\/(schermo|relatore|vota|qr-voto\.svg)$/);
  if (pageMatch && method === 'GET') {
    const presentationId = decodeURIComponent(pageMatch[1]);
    const page = pageMatch[2];
    const session = deps.liveRegistry.get(presentationId);

    if (page === 'schermo') {
      sendHtml(res, 200, renderScreenPage(presentationId));
      return;
    }

    if (page === 'vota') {
      sendHtml(res, 200, renderVotePage(presentationId));
      return;
    }

    if (page === 'relatore') {
      if (!session) {
        sendHtml(res, 404, renderPresenterErrorPage('Nessuna sessione Live attiva per questa presentazione.'));
        return;
      }
      const token = url.searchParams.get('token') ?? undefined;
      if (!session.isRegiaToken(token)) {
        sendHtml(res, 403, renderPresenterErrorPage('Token di regia mancante, scaduto, revocato o non valido.'));
        return;
      }
      sendHtml(res, 200, renderPresenterPage(presentationId, token, { seguito: seguito !== undefined, senzaSlide: session.senza !== undefined }), { 'permissions-policy': permessi({ microfono: ascoltoApi?.disponibile, cattura: true }) });
      return;
    }

    if (page === 'qr-voto.svg') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      const voteUrl = indirizzoVoto(req, presentationId);
      try {
        const svg = encodeQrSvg(voteUrl);
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': 'image/svg+xml' }));
        res.end(svg);
      } catch (err) {
        if (err instanceof QrTooLongError) {
          sendJson(res, 500, { ok: false, message: 'URL di voto troppo lungo per il QR' });
          return;
        }
        throw err;
      }
      return;
    }
  }

  // --- File della presentazione: media citati e file del marchio ---------
  const fileMatch = url.pathname.match(/^\/live\/([^/]+)\/(media|marchio)\/([^/]+)$/);
  if (fileMatch && method === 'GET') {
    const presentationId = decodifica(fileMatch[1]);
    const nome = decodifica(fileMatch[3]);
    const session = deps.liveRegistry.get(presentationId);
    let percorso: string | undefined;
    if (session && fileMatch[2] === 'marchio') {
      percorso = session.marchio && percorsoFileMarchio(deps.presentations, presentationId, session.marchio, nome);
    } else if (session?.puoVedereMedia(nome, session.isRegiaToken(regiaTokenFrom(req, url)))) {
      percorso = deps.presentations.media?.(presentationId, nome);
    }
    // Stessa risposta per «non esiste» e «non ancora mostrato»: non si rivela che cosa arriverà.
    sendFile(req, res, percorso);
    return;
  }

  // --- La regia che ascolta: solo per il relatore ------------------------
  const ascoltoMatch = url.pathname.match(/^\/live\/([^/]+)\/ascolto\/(comando|audio)$/);
  if (ascoltoApi && ascoltoMatch && method === 'POST') {
    ascoltoApi.gestisci(req, res, deps.liveRegistry.get(decodeURIComponent(ascoltoMatch[1])), ascoltoMatch[2] as 'comando' | 'audio').catch((err) => sendInternalError(res, err));
    return;
  }

  // --- Canale Live -------------------------------------------------------
  const liveMatch = url.pathname.match(/^\/live\/([^/]+)\/(sessione|comando|mano|mazzo|voto|domanda|domanda-voto|slide-dal-vivo\.md|eventi|regia|url-voto|revoca-regia)$/);
  if (liveMatch) {
    const presentationId = decodeURIComponent(liveMatch[1]);
    const action = liveMatch[2];

    if (method === 'POST' && action === 'sessione') {
      // Creare una sessione pubblica è un'operazione di amministrazione:
      // senza questa chiave, chiunque trovi l'URL potrebbe aprirne una.
      if (!hasValidAdminKey(req, deps.adminKey)) {
        sendJson(res, 403, { ok: false, message: 'chiave di amministrazione mancante o non valida' });
        return;
      }
      try {
        const avviata = avviaLive(deps, presentationId, req);
        if (!avviata) {
          sendJson(res, 404, { ok: false, message: 'presentazione sconosciuta' });
          return;
        }
        const { session, avvisi } = avviata;
        sendJson(res, 200, {
          ok: true,
          presentationId,
          regiaToken: session.regiaToken,
          regiaTokenExpiresAt: session.regiaTokenExpiresAt.toISOString(),
          totalSlides: session.viewerSnapshot().totalSlides,
          ...(avvisi ? { avvisi } : {}),
        });
      } catch (err) {
        if (err instanceof InManutenzioneError) return rispondiInManutenzione(res);
        if (err instanceof TooManySessionsError) {
          sendJson(res, 503, { ok: false, message: 'troppe sessioni Live attive, riprovare più tardi' });
          return;
        }
        throw err;
      }
      return;
    }

    const session = deps.liveRegistry.get(presentationId);

    if (method === 'POST' && action === 'revoca-regia') {
      if (!hasValidAdminKey(req, deps.adminKey)) {
        sendJson(res, 403, { ok: false, message: 'chiave di amministrazione mancante o non valida' });
        return;
      }
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      session.revokeRegiaToken();
      sendJson(res, 200, { ok: true });
      return;
    }

    // La mano sullo schermo e la griglia delle slide: solo con il token di regia.
    if ((method === 'POST' && action === 'mano') || (method === 'GET' && action === 'mazzo')) {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      const token = regiaTokenFrom(req, url);
      const autorizzata = () => deps.liveRegistry.get(presentationId) === session && session.isRegiaToken(token);
      if (!autorizzata()) {
        sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
        return;
      }
      if (!(action === 'mano' ? limiti.mano : limiti.comando).check(clientIpFrom(req)).allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return;
      }
      if (session.senza) {
        sendJson(res, 400, { ok: false, message: 'questo incontro è senza slide' });
        return;
      }
      if (action === 'mazzo') {
        res.setHeader('cache-control', 'no-store');
        sendJson(res, 200, { ok: true, ...session.mazzoRegia() });
        return;
      }
      readJsonBodyLimited(req)
        .then((letto) => {
          if (!letto.ok) {
            sendJson(res, letto.reason === 'too-large' ? 413 : 400, { ok: false, message: 'messaggio non valido' });
            return;
          }
          // Token e sessione possono cambiare mentre arriva il corpo.
          if (!autorizzata()) {
            sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
            return;
          }
          const esito = session.mano.applica(letto.body);
          sendJson(res, esito.ok ? 200 : 400, esito);
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }

    if (method === 'POST' && action === 'comando') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      if (!session.isRegiaToken(regiaTokenFrom(req, url))) {
        sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
        return;
      }
      const ip = clientIpFrom(req);
      const limit = limiti.comando.check(ip);
      if (!limit.allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return;
      }
      readJsonBodyLimited(req)
        .then((bodyResult) => {
          if (!bodyResult.ok) {
            sendJson(res, bodyResult.reason === 'too-large' ? 413 : 400, {
              ok: false,
              message: bodyResult.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido',
            });
            return;
          }
          // Come per la mano: token e sessione possono cambiare mentre arriva il corpo.
          if (deps.liveRegistry.get(presentationId) !== session || !session.isRegiaToken(regiaTokenFrom(req, url))) {
            sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
            return;
          }
          const result = applyLiveCommand(session, bodyResult.body as unknown as LiveCommand);
          sendJson(res, result.ok ? 200 : 400, result);
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }

    if (method === 'POST' && action === 'voto') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      const ip = clientIpFrom(req);
      if (!limiti.voto.ip.check(ip).allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return;
      }
      readJsonBodyLimited(req)
        .then((bodyResult) => {
          if (!bodyResult.ok) {
            sendJson(res, bodyResult.reason === 'too-large' ? 413 : 400, {
              ok: false,
              message: bodyResult.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido',
            });
            return;
          }
          const body = bodyResult.body;
          // Un id dichiarato dal client vale come persona nuova: non si può verificare, quindi consuma lo stesso limite.
          const dichiarato = typeof body.elettore === 'string' ? body.elettore : url.searchParams.get('elettore');
          const noto = elettoreDaCookie(deps.secret, parseCookies(req.headers.cookie)[VOTER_COOKIE]);
          let voterId: string | undefined;
          if (!noto && dichiarato && /^[\w-]{1,64}$/.test(dichiarato)) voterId = limiti.nuovePersone.check(ip).allowed ? dichiarato : undefined;
          else voterId = persona(req, res, presentationId, deps.secret, limiti.nuovePersone);
          if (!voterId || !limiti.voto.persona.check(`${presentationId}|${voterId}`).allowed) {
            sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
            return;
          }
          const optionIndex = typeof body.opzione === 'number' ? body.opzione : Number(body.opzione);
          // Ogni telefono in sala tiene aperti gli eventi: chi cancella i cookie per rivotare ne ha uno solo.
          // Il doppio, perché con gli schermi che si spengono non sono mai collegati tutti insieme.
          const result = session.vote(voterId, optionIndex, ip, VOTI_SENZA_COLLEGAMENTO + 2 * limiti.spettatori.peak(ip));
          if (result === 'ok') {
            sendJson(res, 200, { ok: true });
          } else if (result === 'already-voted') {
            sendJson(res, 409, { ok: false, message: 'hai già votato in questo sondaggio' });
          } else if (result === 'no-open-poll') {
            sendJson(res, 409, { ok: false, message: 'nessun sondaggio aperto al momento' });
          } else if (result === 'ip-full') {
            sendJson(res, 429, { ok: false, message: 'da questa rete sono arrivati troppi voti per questo sondaggio' });
          } else if (result === 'poll-full') {
            sendJson(res, 409, { ok: false, message: 'il sondaggio ha raggiunto il numero massimo di voti' });
          } else {
            sendJson(res, 400, { ok: false, message: 'opzione non valida' });
          }
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }

    if (method === 'POST' && (action === 'domanda' || action === 'domanda-voto')) {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      if (!limiti.domanda.ip.check(clientIpFrom(req)).allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return;
      }
      // Solo cookie: qui l'id non si accetta dal corpo o dall'indirizzo.
      const personaId = persona(req, res, presentationId, deps.secret, limiti.nuovePersone);
      if (!personaId || !limiti.domanda.persona.check(`${presentationId}|${personaId}`).allowed) {
        sendJson(res, 429, { ok: false, message: 'stai andando troppo veloce, riprova tra poco' });
        return;
      }
      readJsonBodyLimited(req)
        .then((bodyResult) => {
          if (!bodyResult.ok) {
            sendJson(res, bodyResult.reason === 'too-large' ? 413 : 400, {
              ok: false,
              message: bodyResult.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido',
            });
            return;
          }
          const body = bodyResult.body;
          if (action === 'domanda') {
            const esito = session.domande.aggiungi(typeof body.testo === 'string' ? body.testo : '', personaId);
            if (esito.ok) sendJson(res, 200, { ok: true, inAttesa: esito.inAttesa });
            else sendJson(res, esito.motivo === 'vuota' || esito.motivo === 'troppo-lunga' ? 400 : 409, {
              ok: false,
              message: MESSAGGI_DOMANDA[esito.motivo],
            });
            return;
          }
          const esito = session.domande.vota(typeof body.id === 'string' ? body.id : '', personaId);
          if (esito === 'ok') sendJson(res, 200, { ok: true });
          else if (esito === 'sconosciuta') sendJson(res, 404, { ok: false, message: 'domanda non trovata' });
          else if (esito === 'gia-votata') sendJson(res, 409, { ok: false, message: 'hai già votato questa domanda', giaVotata: true });
          else sendJson(res, 409, { ok: false, message: MESSAGGI_DOMANDA[esito === 'chiuse' ? 'chiuse' : 'troppe'] });
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }

    // Contiene le note del relatore: stesso token della regia.
    if (method === 'GET' && action === 'slide-dal-vivo.md') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      if (!session.isRegiaToken(regiaTokenFrom(req, url))) {
        sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
        return;
      }
      const markdown = session.esportaSlideDalVivo();
      if (markdown === undefined) {
        sendJson(res, 404, { ok: false, message: 'nessuna slide nata dal vivo da esportare' });
        return;
      }
      res.writeHead(200, withSecurity(NON_HTML_CSP, {
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': 'attachment; filename="slide-dal-vivo.hype.md"',
        'cache-control': 'no-store',
      }));
      res.end(markdown);
      return;
    }

    if (method === 'GET' && action === 'url-voto') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      sendJson(res, 200, { ok: true, url: indirizzoVoto(req, presentationId) });
      return;
    }

    if (method === 'GET' && action === 'eventi') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      const libera = limiti.spettatori.acquire(clientIpFrom(req));
      if (!libera) {
        sendJson(res, 503, { ok: false, message: 'troppi collegamenti, riprovare tra poco' });
        return;
      }
      // Qui basta provarci: oltre il limite di persone nuove si guarda lo stesso, senza poter votare.
      persona(req, res, presentationId, deps.secret, limiti.nuovePersone);
      startSse(req, res, session, () => session.viewerSnapshot(), {
        heartbeatMs: sseHeartbeatMs,
        soloSeCambia: true,
        prepara: creaAlleggeritore() as (dati: unknown) => unknown,
        // Il laser lo chiede solo lo schermo della sala: a trecento telefoni non serve.
        mano: { fonte: session.mano, punta: url.searchParams.get('punta') === '1' },
        allaFine: libera,
      });
      return;
    }

    if (method === 'GET' && action === 'regia') {
      if (!session) {
        sendJson(res, 404, { ok: false, message: 'nessuna sessione Live per questa presentazione' });
        return;
      }
      const token = regiaTokenFrom(req, url);
      if (!session.isRegiaToken(token)) {
        sendJson(res, 403, { ok: false, message: 'token di regia mancante, scaduto, revocato o non valido' });
        return;
      }
      startSse(req, res, ascoltoApi?.sorgente(session) ?? session, () => ({ ...session.presenterSnapshot(), ascolto: ascoltoApi?.stato(session) }), {
        isStillAuthorized: () => session.isRegiaToken(token),
        heartbeatMs: sseHeartbeatMs,
        prepara: creaAlleggeritore() as (dati: unknown) => unknown,
        mano: { fonte: session.mano, punta: true },
      });
      return;
    }
  }

  // --- Sala di prova -------------------------------------------------------
  // Indipendente dal canale Live: non tocca mai una sessione dal vivo in
  // corso né ciò che vede il pubblico vero (nessuna di queste rotte legge o
  // scrive su deps.liveRegistry). Accesso solo a chi presenta, con lo stesso
  // token generato alla creazione (mai quello di regia del canale Live).
  const provaMatch = url.pathname.match(/^\/prova\/([^/]+)\/(sessione|relatore|comando|eventi|rapporto\.md|revoca)$/);
  if (provaMatch && deps.salaProvaRegistry) {
    const salaProva = deps.salaProvaRegistry;
    const presentationId = decodeURIComponent(provaMatch[1]);
    const action = provaMatch[2];

    if (method === 'POST' && action === 'sessione') {
      // Creare una sala di prova è un'operazione di amministrazione, come /sessione per il Live.
      if (!hasValidAdminKey(req, deps.adminKey)) {
        sendJson(res, 403, { ok: false, message: 'chiave di amministrazione mancante o non valida' });
        return;
      }
      try {
        const avviata = avviaProva(deps, salaProva, presentationId, req);
        if (!avviata) {
          sendJson(res, 404, { ok: false, message: 'presentazione sconosciuta' });
          return;
        }
        const { sessione, avvisi } = avviata;
        sendJson(res, 200, {
          ok: true,
          presentationId,
          token: sessione.token,
          tokenScadenza: sessione.tokenScadenza.toISOString(),
          totalSlides: sessione.totalSlides,
          ...(avvisi ? { avvisi } : {}),
        });
      } catch (err) {
        if (err instanceof InManutenzioneError) return rispondiInManutenzione(res);
        if (err instanceof TroppeProveError) {
          sendJson(res, 503, { ok: false, message: 'troppe sale di prova attive, riprovare più tardi' });
          return;
        }
        throw err;
      }
      return;
    }

    const sessione = salaProva.get(presentationId);

    if (method === 'POST' && action === 'revoca') {
      if (!hasValidAdminKey(req, deps.adminKey)) {
        sendJson(res, 403, { ok: false, message: 'chiave di amministrazione mancante o non valida' });
        return;
      }
      if (!sessione) {
        sendJson(res, 404, { ok: false, message: 'nessuna sala di prova per questa presentazione' });
        return;
      }
      sessione.revoca();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && action === 'relatore') {
      if (!sessione) {
        sendHtml(res, 404, renderProvaErrorPage('Nessuna sala di prova attiva per questa presentazione.'));
        return;
      }
      const token = url.searchParams.get('token') ?? undefined;
      if (!sessione.isToken(token)) {
        sendHtml(res, 403, renderProvaErrorPage('Token mancante, scaduto, revocato o non valido.'));
        return;
      }
      sendHtml(res, 200, renderProvaPage(presentationId, token));
      return;
    }

    if (method === 'POST' && action === 'comando') {
      if (!sessione) {
        sendJson(res, 404, { ok: false, message: 'nessuna sala di prova per questa presentazione' });
        return;
      }
      if (!sessione.isToken(regiaTokenFrom(req, url))) {
        sendJson(res, 403, { ok: false, message: 'token mancante, scaduto, revocato o non valido' });
        return;
      }
      const ip = clientIpFrom(req);
      const limit = limiti.comando.check(ip);
      if (!limit.allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return;
      }
      readJsonBodyLimited(req)
        .then((bodyResult) => {
          if (!bodyResult.ok) {
            sendJson(res, bodyResult.reason === 'too-large' ? 413 : 400, {
              ok: false,
              message: bodyResult.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido',
            });
            return;
          }
          const result = applySalaProvaCommand(sessione, bodyResult.body as unknown as SalaProvaCommand);
          sendJson(res, result.ok ? 200 : 400, result);
        })
        .catch((err) => sendInternalError(res, err));
      return;
    }

    if (method === 'GET' && action === 'eventi') {
      if (!sessione) {
        sendJson(res, 404, { ok: false, message: 'nessuna sala di prova per questa presentazione' });
        return;
      }
      const token = regiaTokenFrom(req, url);
      if (!sessione.isToken(token)) {
        sendJson(res, 403, { ok: false, message: 'token mancante, scaduto, revocato o non valido' });
        return;
      }
      startSse(req, res, sessione, () => sessione.snapshot(), {
        isStillAuthorized: () => sessione.isToken(token),
        heartbeatMs: sseHeartbeatMs,
      });
      return;
    }

    if (method === 'GET' && action === 'rapporto.md') {
      if (!sessione) {
        sendJson(res, 404, { ok: false, message: 'nessuna sala di prova per questa presentazione' });
        return;
      }
      if (!sessione.isToken(regiaTokenFrom(req, url))) {
        sendJson(res, 403, { ok: false, message: 'token mancante, scaduto, revocato o non valido' });
        return;
      }
      const markdown = sessione.esportaRapporto();
      res.writeHead(200, withSecurity(NON_HTML_CSP, {
        'content-type': 'text/markdown; charset=utf-8',
        'content-disposition': 'attachment; filename="resoconto-sala-di-prova.md"',
        'cache-control': 'no-store',
      }));
      res.end(markdown);
      return;
    }
  }

  sendJson(res, 404, { ok: false, message: 'non trovato' });
}
