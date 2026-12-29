// Le rotte degli schermi abbinati (vedi schermi.ts per la logica):
//   /schermo                pagina corta per il PC o la TV della sala
//   /schermo/collega#CODICE pagina aperta dal QR sul telefono di chi ha la regia
//   /schermo/eventi, /schermo/api/*, /schermo/<id>/…   dati di QUELLO schermo
//   /live/<id>/schermi      comandi della regia
//   …/specchio              la «Demo» dal vivo (specchioApi.ts)
//
// I segreti viaggiano solo in cookie HttpOnly o in intestazioni, mai negli
// indirizzi. Il codice nel QR sta dopo il «#»: il browser non lo manda al
// server, quindi non finisce nei registri.

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { decodifica, indirizzoVoto, parseCookies, sendFile, sendHtml, sendJson, startSse, withSecurity, type HttpServerDeps } from './httpServer.ts';
import { creaAlleggeritore, type LiveSession, type ViewerSnapshot } from './live.ts';
import { palcoPerSchermi, renderCollegaPage, renderSchermoPage } from './schermiPagine.ts';
import { percorsoFileMarchio } from './presentationContent.ts';
import { encodeQrSvg } from './qr.ts';
import { GestoreSchermi, MAX_NOME_SCHERMO, type OpzioniSchermi, type Schermo, type StatoSchermo } from './schermi.ts';
import type { Specchio } from './specchio.ts';
import { creaSpecchioApi } from './specchioApi.ts';
import { ConnectionLimiter, DEFAULT_REGIA_TOKEN_TTL_MS, NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';

const COOKIE_SCHERMO = 'differen_live_schermo';
const COOKIE_REGIA = 'differen_live_abbina';
/** Più corto del silenzio che fa risultare «perso» uno schermo. */
const BATTITO_MS = 10_000;

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';

export interface SchermiApi {
  /** Vero se la richiesta era sua. */
  gestisci(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
}

function origine(req: IncomingMessage): string {
  return `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
}

function cookie(req: IncomingMessage, nome: string, valore: string): string {
  return `${nome}=${valore}; Path=/schermo; HttpOnly; SameSite=Strict; Max-Age=${DEFAULT_REGIA_TOKEN_TTL_MS / 1000}` +
    (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');
}

/** Dal token di regia, senza rivelarlo: chi ha questo valore può solo abbinare schermi a quella sala. */
const permessoAbbina = (session: LiveSession): string => createHmac('sha256', session.regiaToken).update('abbina-schermi').digest('base64url');

export function creaSchermiApi(deps: HttpServerDeps, opzioni: OpzioniSchermi & { attesaRegiaMs?: number } = {}, battitoMs = BATTITO_MS): SchermiApi {
  const gestore = new GestoreSchermi(opzioni);
  const nuovi = new RateLimiter(40, 10 * 60 * 1000);
  const richieste = new RateLimiter(300, 10_000);
  const comandi = new RateLimiter(60, 10_000);
  // Una scheda doppia o una riconnessione non devono cacciare la prima; decine non servono.
  const collegamenti = new ConnectionLimiter(2500, 4);
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'schermo.css': { tipo: CSS, corpo: risorsa('schermiPagina.css') },
    'schermo.js': { tipo: JS, corpo: risorsa('schermiPagina.js') },
    'collega.js': { tipo: JS, corpo: risorsa('schermiCollega.js') },
    'palco.css': { tipo: CSS, corpo: palcoPerSchermi() },
    'specchio.css': { tipo: CSS, corpo: risorsa('specchioSchermo.css') },
    'specchio.js': { tipo: JS, corpo: risorsa('specchioSchermo.js') },
    'demo.css': { tipo: CSS, corpo: risorsa('specchioRegia.css') },
    'demo.js': { tipo: JS, corpo: risorsa('specchioRegia.js') },
    'regia.css': { tipo: CSS, corpo: risorsa('schermiRegia.css') },
    'regia.js': { tipo: JS, corpo: risorsa('schermiRegia.js') },
  };

  const schermoDi = (req: IncomingMessage): Schermo | undefined => gestore.daSegreto(parseCookies(req.headers.cookie)[COOKIE_SCHERMO]);
  const specchio = creaSpecchioApi({ liveRegistry: deps.liveRegistry, ice: deps.ice, gestore, schermoDi, battitoMs, attesaRegiaMs: opzioni.attesaRegiaMs });

  /** Uno schermo può restare acceso più a lungo del suo cookie: finché è vivo, la scadenza si sposta. Il segreto non cambia. */
  function rinnova(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('set-cookie', cookie(req, COOKIE_SCHERMO, parseCookies(req.headers.cookie)[COOKIE_SCHERMO]));
    sendJson(res, 200, { ok: true });
  }

  /** La sala di cui questo telefono ha la regia, dal cookie lasciato quando ha aperto «Schermi». */
  function salaDaCookie(req: IncomingMessage): LiveSession | undefined {
    const valore = parseCookies(req.headers.cookie)[COOKIE_REGIA] ?? '';
    const taglio = valore.lastIndexOf('.');
    const session = taglio > 0 ? deps.liveRegistry.get(valore.slice(0, taglio)) : undefined;
    return session && session.isRegiaToken(session.regiaToken) && safeEqual(valore.slice(taglio + 1), permessoAbbina(session)) ? session : undefined;
  }

  function sendQr(res: ServerResponse, testo: string): void {
    res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }));
    res.end(encodeQrSvg(testo));
  }

  function eventi(req: IncomingMessage, res: ServerResponse): void {
    const schermo = schermoDi(req);
    if (!schermo) return sendJson(res, 401, { ok: false, message: 'schermo non riconosciuto' });
    const libera = collegamenti.acquire(schermo.id);
    if (!libera) return sendJson(res, 503, { ok: false, message: 'troppi collegamenti, riprovare tra poco' });
    const scollega = gestore.collega(schermo);
    const alleggerisci = creaAlleggeritore();
    let detto = false;
    // Messaggi della demo già mandati su questo collegamento, e di quale demo.
    let letti = { demo: '', n: 0 };
    startSse(req, res, schermo, () => {
      const stato = schermo.stato();
      if (stato.fase === 'fine') detto = true;
      return stato;
    }, {
      heartbeatMs: battitoMs,
      soloSeCambia: true,
      mano: { fonte: { on: (e, cb) => schermo.on(e, cb), off: (e, cb) => schermo.off(e, cb), rev: () => schermo.rev(), stato: () => schermo.statoMano() }, punta: true },
      // Prima si dice «fine», poi si chiude.
      isStillAuthorized: () => !detto,
      prepara: (dati) => {
        const stato = dati as StatoSchermo;
        if (stato.fase !== 'sala') return stato;
        if (stato.mostra === 'specchio') {
          const { id, n } = stato.specchio;
          const dopo = letti.demo === id ? letti.n : 0;
          letti = { demo: id, n: Math.max(dopo, n) };
          return { ...stato, specchio: { ...stato.specchio, messaggi: (schermo.sovrapposto as Specchio | undefined)?.messaggiSchermo(schermo, dopo) ?? [] } };
        }
        if (stato.mostra === 'qr') return { ...stato, indirizzo: indirizzoVoto(req, schermo.sala!.session.presentationId) };
        return stato.mostra === 'scena' ? { ...stato, scena: alleggerisci(stato.scena as unknown as ViewerSnapshot) } : stato;
      },
      allaFine: () => {
        libera();
        scollega();
      },
    });
  }

  function fileDi(req: IncomingMessage, res: ServerResponse, id: string, tipo: string, nome: string): void {
    const schermo = schermoDi(req);
    const session = schermo?.id === id ? schermo.sala?.session : undefined;
    let percorso: string | undefined;
    if (schermo && session) {
      if (tipo === 'marchio') percorso = session.marchio && percorsoFileMarchio(deps.presentations, session.presentationId, session.marchio, nome);
      else if (schermo.puoVedereMedia(nome)) percorso = deps.presentations.media?.(session.presentationId, nome);
    }
    sendFile(req, res, percorso);
  }

  /** Corpo di un POST da questa stessa pagina; undefined = già risposto. */
  async function corpo(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
    const no = (stato: number, message: string) => void sendJson(res, stato, { ok: false, message });
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON');
    const letto = await readJsonBodyLimited(req);
    if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, 'richiesta non valida');
    return letto.body;
  }

  async function apiSchermo(req: IncomingMessage, res: ServerResponse, azione: string): Promise<void> {
    const dati = await corpo(req, res);
    if (!dati) return;
    if (azione === 'entra') {
      if (schermoDi(req)) return rinnova(req, res);
      const ip = clientIpFrom(req);
      const nato = nuovi.check(ip).allowed ? gestore.nuovo(ip) : undefined;
      if (!nato) return sendJson(res, 503, { ok: false, message: 'troppi schermi in attesa, riprovare tra poco' });
      res.setHeader('set-cookie', cookie(req, COOKIE_SCHERMO, nato.segreto));
      return sendJson(res, 200, { ok: true });
    }
    if (azione === 'presente') {
      const schermo = schermoDi(req);
      if (!schermo) return sendJson(res, 401, { ok: false, message: 'schermo non riconosciuto' });
      schermo.vistoIl = Date.now();
      return rinnova(req, res);
    }
    const session = salaDaCookie(req);
    if (!session) return sendJson(res, 403, { ok: false, message: 'questo telefono non ha una regia aperta' });
    if (azione === 'sala') return sendJson(res, 200, { ok: true, titolo: session.title ?? session.presentationId });
    const esito = gestore.abbina(session, dati.codice);
    sendJson(res, esito.ok ? 200 : esito.troppi ? 429 : 400, esito);
  }

  async function regia(req: IncomingMessage, res: ServerResponse, presentationId: string, contenuti: boolean): Promise<void> {
    const session = deps.liveRegistry.get(presentationId);
    const token = req.headers['x-regia-token'];
    if (!session) return sendJson(res, 404, { ok: false, message: 'La sala non è aperta.' });
    // Solo dall'intestazione: qui il token nell'indirizzo non vale.
    if (!session.isRegiaToken(typeof token === 'string' ? token : undefined)) return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    if (!comandi.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'Troppi comandi insieme: riprova tra poco.' });
    if (req.method === 'GET') {
      if (contenuti) return sendJson(res, 200, { ok: true, slide: session.elencoSlide(), immagini: session.immaginiPerSchermo() });
      res.setHeader('set-cookie', cookie(req, COOKIE_REGIA, `${encodeURIComponent(presentationId)}.${permessoAbbina(session)}`));
      return sendJson(res, 200, { ok: true, schermi: gestore.elenco(session), indirizzo: `${origine(req)}/schermo`, nomeMassimo: MAX_NOME_SCHERMO });
    }
    const dati = await corpo(req, res);
    if (!dati) return;
    // Il corpo può arrivare con calma: una regia revocata o una sala chiusa nel frattempo non comandano più nulla.
    if (deps.liveRegistry.get(presentationId) !== session || !session.isRegiaToken(token as string)) return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    const esito = gestore.comanda(session, dati);
    sendJson(res, esito.ok ? 200 : 'troppi' in esito ? 429 : 400, { ...esito, schermi: gestore.elenco(session) });
  }

  return {
    gestisci(req, res, url) {
      const metodo = req.method ?? 'GET';
      const errore = (err: unknown) => {
        console.error('[differen-live] errore interno (schermi):', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: 'errore interno' });
      };
      const comando = /^\/live\/([^/]+)\/schermi(\/contenuti)?$/.exec(url.pathname);
      if (comando && (metodo === 'GET' || (metodo === 'POST' && !comando[2]))) {
        regia(req, res, decodifica(comando[1]), comando[2] !== undefined).catch(errore);
        return true;
      }
      if (url.pathname.startsWith('/live/') && specchio.gestisci(req, res, url)) return true;
      if (!/^\/schermo(\/|$)/.test(url.pathname)) return false;
      if (!richieste.check(clientIpFrom(req)).allowed) {
        sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' });
        return true;
      }
      if (specchio.gestisci(req, res, url)) return true;
      const resto = url.pathname.slice('/schermo'.length).replace(/^\//, '');
      const api = /^api\/(entra|presente|sala|collega)$/.exec(resto);
      if (metodo === 'POST' && api) {
        apiSchermo(req, res, api[1]).catch(errore);
        return true;
      }
      if (metodo === 'GET') {
        if (resto === '') return sendHtml(res, 200, renderSchermoPage(), { 'cache-control': 'no-store' }), true;
        if (resto === 'collega') return sendHtml(res, 200, renderCollegaPage(), { 'cache-control': 'no-store' }), true;
        if (resto === 'eventi') return eventi(req, res), true;
        const asset = /^assets\/([\w.-]+)$/.exec(resto);
        if (asset && Object.hasOwn(risorse, asset[1])) {
          res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': risorse[asset[1]].tipo }));
          res.end(risorse[asset[1]].corpo);
          return true;
        }
        if (resto === 'qr.svg') {
          const codice = schermoDi(req)?.codice;
          if (codice) return sendQr(res, `${origine(req)}/schermo/collega#${codice}`), true;
        }
        const file = /^([0-9a-f]{12})\/(media|marchio|qr-voto\.svg)(?:\/([^/]+))?$/.exec(resto);
        if (file && file[2] === 'qr-voto.svg') {
          const schermo = schermoDi(req);
          if (schermo?.id === file[1] && schermo.sala) return sendQr(res, indirizzoVoto(req, schermo.sala.session.presentationId)), true;
        } else if (file && file[3]) return fileDi(req, res, file[1], file[2], decodifica(file[3])), true;
      }
      sendJson(res, 404, { ok: false, message: 'non trovato' });
      return true;
    },
  };
}
