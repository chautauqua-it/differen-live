// Le rotte della «vista lenti» (vedi lenti.ts per ciò che mostra):
//   /live/<id>/lenti            comandi della regia: abbina, crea, permesso, revoca
//   /lenti                      pagina corta: mostra un codice, che la regia approva scrivendolo
//   /lenti/api/entra, /presente nascita e segno di vita di quella pagina
//   /lenti/eventi, /lenti/comando            la vista abbinata con il codice
//   /lenti/<token>, …/eventi, …/comando      la vista aperta da un link
//   /lenti/api/v1/codice, eventi, stato, comando   per un'app: vedi LENTI.md
//
// Il codice riusa per intero GestoreSchermi (schermi.ts): stesso alfabeto,
// durata, tentativi, attese, segreto in un cookie HttpOnly e fine con la sala.
// È però un gestore a parte: il codice di uno schermo di sala scritto qui non
// esiste, quindi gli appunti non possono finire su uno schermo per sbaglio.
//
// L'app non è un browser: niente cookie, il suo segreto viaggia nell'intestazione
// Authorization. Una pagina di un altro sito è rifiutata ovunque; dove invece
// vale un cookie l'intestazione Origin deve esserci, ed essere la nostra.
//
// Il token di un link vive solo nel suo indirizzo, come i link personali. 404
// uguale per «non c'è» e «non più valido».

import type { IncomingMessage, ServerResponse } from 'node:http';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { decodifica, parseCookies, sendHtml, sendJson, startSse, withSecurity, type HttpServerDeps } from './httpServer.ts';
import { COLONNE_LENTI, GestoreLenti, MAX_LENTI_PER_SALA, VERSIONE_LENTI, VISTA_LENTI_FINE, vistaAppDi, vistaLentiDi } from './lenti.ts';
import type { LiveSession } from './live.ts';
import { renderLentiErrorPage, renderLentiPage, lentiAssets } from './lentiPagina.ts';
import { GestoreSchermi, type Schermo } from './schermi.ts';
import { ConnectionLimiter, DEFAULT_REGIA_TOKEN_TTL_MS, NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited } from './security.ts';

const COOKIE_LENTI = 'differen_live_lenti';
/** Più corto del silenzio dopo il quale una vista risulta persa. */
const BATTITO_MS = 10_000;

export interface LentiApi {
  gestisci(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
}

export function creaLentiApi(deps: HttpServerDeps): LentiApi {
  const risorse = lentiAssets();
  const link = new GestoreLenti();
  const abbinate = new GestoreSchermi(deps.schermi);
  /** Le viste nate con un codice, per id: qui sta il permesso delle frecce. */
  const viste = new Map<string, { schermo: Schermo; frecce: boolean }>();
  const comandiRegia = new RateLimiter(60, 10_000);
  const richieste = new RateLimiter(300, 10_000);
  const nuove = new RateLimiter(40, 10 * 60 * 1000);
  const comandiPubblici = new RateLimiter(60, 10_000);
  const collegamenti = new ConnectionLimiter(1000, 4);
  const battitoMs = deps.schermi?.battitoMs ?? deps.sseHeartbeatMs ?? BATTITO_MS;

  const segreto = (req: IncomingMessage): string | undefined => parseCookies(req.headers.cookie)[COOKIE_LENTI];
  const vistaDi = (req: IncomingMessage): Schermo | undefined => abbinate.daSegreto(segreto(req));
  const origine = (req: IncomingMessage): string => `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;

  function daiCookie(req: IncomingMessage, res: ServerResponse, valore: string): void {
    res.setHeader('set-cookie', `${COOKIE_LENTI}=${valore}; Path=/lenti; HttpOnly; SameSite=Strict; Max-Age=${DEFAULT_REGIA_TOKEN_TTL_MS / 1000}` +
      (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''));
    sendJson(res, 200, { ok: true });
  }

  /** `conCookie`: chi scrive è riconosciuto da un cookie, quindi si pretende di sapere da quale pagina arriva. */
  async function corpo(req: IncomingMessage, res: ServerResponse, conCookie = false): Promise<Record<string, unknown> | undefined> {
    const no = (stato: number, message: string) => void sendJson(res, stato, { ok: false, message });
    if (!richiestaDaStessaOrigine(req) || (conCookie && req.headers.origin === undefined)) return no(403, 'richiesta da un altro sito'), undefined;
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON'), undefined;
    const letto = await readJsonBodyLimited(req);
    if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, 'richiesta non valida'), undefined;
    return letto.body;
  }

  // --- Regia -------------------------------------------------------------------

  function elenco(req: IncomingMessage, session: LiveSession) {
    return [
      ...link.elenco(session).map((l) => ({ id: l.id, tipo: 'link', nome: 'Link', frecce: l.frecce, collegato: l.collegamenti > 0, creata: l.creata.toISOString(), url: `${origine(req)}/lenti/${l.token}` })),
      ...abbinate.elenco(session).map((s) => ({ id: s.id, tipo: 'codice', nome: s.parola, frecce: viste.get(s.id)?.frecce === true, collegato: s.collegato })),
    ];
  }

  function esegui(session: LiveSession, dati: Record<string, unknown>): { stato: number; esito: Record<string, unknown> } {
    const no = (stato: number, message: string) => ({ stato, esito: { ok: false, message } });
    const piene = link.elenco(session).length + abbinate.elenco(session).length >= MAX_LENTI_PER_SALA;
    if (dati.azione === 'crea' || dati.azione === 'abbina') {
      if (piene) return no(429, `Al massimo ${MAX_LENTI_PER_SALA} lenti per sala: revocane una.`);
      if (dati.azione === 'crea') return link.crea(session, dati.frecce === true) ? { stato: 200, esito: { ok: true } } : no(429, 'Troppi link lenti attivi: revocane uno.');
      const esito = abbinate.abbina(session, dati.codice);
      if (!esito.ok) return no(esito.troppi ? 429 : 400, esito.troppi ? esito.message : 'Codice sbagliato o scaduto: guarda quello che c’è ora sulle lenti.');
      viste.get(esito.abbinato!.id)!.frecce = dati.frecce === true;
      return { stato: 200, esito: { ok: true, abbinato: esito.abbinato } };
    }
    // Un id di questa sala e basta: «tutti», che GestoreSchermi capirebbe, qui non è un id.
    const id = typeof dati.id === 'string' ? dati.id : '';
    const vista = abbinate.elenco(session).some((s) => s.id === id) ? viste.get(id) : undefined;
    if (dati.azione === 'revoca') {
      const fatto = vista ? abbinate.comanda(session, { azione: 'scollega', id }).ok : link.revoca(session, id);
      return fatto ? { stato: 200, esito: { ok: true } } : no(404, 'Queste lenti non sono più collegate.');
    }
    if (dati.azione === 'permesso' && typeof dati.frecce === 'boolean') {
      if (vista) {
        vista.frecce = dati.frecce;
        vista.schermo.emit('change');
      }
      return vista || link.permesso(session, id, dati.frecce) ? { stato: 200, esito: { ok: true } } : no(404, 'Queste lenti non sono più collegate.');
    }
    return no(400, 'azione sconosciuta');
  }

  /** `/live/<id>/lenti`: solo la regia di quella sala. */
  async function regia(req: IncomingMessage, res: ServerResponse, presentationId: string): Promise<void> {
    const session = deps.liveRegistry.get(presentationId);
    const token = req.headers['x-regia-token'];
    res.setHeader('cache-control', 'no-store');
    if (!session) return sendJson(res, 404, { ok: false, message: 'La sala non è aperta.' });
    if (!session.isRegiaToken(typeof token === 'string' ? token : undefined)) return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    if (!comandiRegia.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'Troppi comandi insieme: riprova tra poco.' });
    const stato = () => ({ lenti: elenco(req, session), indirizzo: `${origine(req)}/lenti` });
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...stato() });
    const dati = await corpo(req, res);
    if (!dati) return;
    // Il corpo può arrivare con calma: una regia revocata nel frattempo non comanda più nulla.
    if (deps.liveRegistry.get(presentationId) !== session || !session.isRegiaToken(token as string)) {
      return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    }
    const { stato: codice, esito } = esegui(session, dati);
    sendJson(res, codice, { ...esito, ...stato() });
  }

  // --- Vista aperta da un link ---------------------------------------------------

  function eventiLink(req: IncomingMessage, res: ServerResponse, token: string): void {
    const trovato = link.daToken(token);
    if (!trovato) {
      // Stessa SSE anche per un token non valido: la pagina mostra subito «non valido», mai un errore muto.
      res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }));
      res.end(`data: ${JSON.stringify(VISTA_LENTI_FINE)}\n\n`);
      return;
    }
    const { lente } = trovato;
    const libera = collegamenti.acquire(lente.id);
    if (!libera) return sendJson(res, 503, { ok: false, message: 'troppi collegamenti, riprovare tra poco' });
    lente.collegamenti += 1;
    let detto = false;
    startSse(req, res, lente, () => {
      const ancora = link.daToken(token);
      if (ancora) return vistaLentiDi(ancora.session, ancora.lente);
      detto = true;
      return VISTA_LENTI_FINE;
    }, {
      heartbeatMs: battitoMs,
      soloSeCambia: true,
      // Prima si dice «fine», poi si chiude.
      isStillAuthorized: () => !detto,
      allaFine: () => {
        lente.collegamenti -= 1;
        libera();
      },
    });
  }

  // --- Vista abbinata con un codice ------------------------------------------------

  /** Un posto per un flusso di eventi; la funzione resa lo libera. Undefined = già risposto. */
  function flussoDi(schermo: Schermo, res: ServerResponse): (() => void) | undefined {
    const libera = collegamenti.acquire(schermo.id);
    if (!libera) return void sendJson(res, 503, { ok: false, message: 'troppi collegamenti, riprovare tra poco' }), undefined;
    const scollega = abbinate.collega(schermo);
    return () => {
      libera();
      scollega();
    };
  }

  function eventiCodice(req: IncomingMessage, res: ServerResponse): void {
    const schermo = vistaDi(req);
    if (!schermo) return sendJson(res, 401, { ok: false, message: 'lenti non riconosciute' });
    const flusso = flussoDi(schermo, res);
    if (!flusso) return;
    let detto = false;
    startSse(req, res, schermo, () => {
      const stato = schermo.stato();
      if (stato.fase === 'attesa') return stato;
      const session = schermo.sala?.session;
      if (stato.fase === 'fine' || !session) {
        detto = true;
        return { fase: 'fine' };
      }
      // La parola prima degli appunti: chi ha la regia controlla di aver collegato le lenti giuste.
      if (stato.parola) return { fase: 'parola', parola: stato.parola };
      return { fase: 'sala', ...vistaLentiDi(session, { frecce: viste.get(schermo.id)?.frecce === true }) };
    }, {
      heartbeatMs: battitoMs,
      soloSeCambia: true,
      isStillAuthorized: () => !detto,
      allaFine: flusso,
    });
  }

  async function api(req: IncomingMessage, res: ServerResponse, azione: string): Promise<void> {
    if (!(await corpo(req, res, true))) return;
    const schermo = vistaDi(req);
    if (schermo) {
      schermo.vistoIl = Date.now();
      return daiCookie(req, res, segreto(req)!);
    }
    if (azione === 'presente') return sendJson(res, 401, { ok: false, message: 'lenti non riconosciute' });
    const nata = nuova(req, res);
    if (nata) daiCookie(req, res, nata.segreto);
  }

  /** Lenti nuove in attesa di un codice; undefined = già risposto. */
  function nuova(req: IncomingMessage, res: ServerResponse): { schermo: Schermo; segreto: string } | undefined {
    const ip = clientIpFrom(req);
    const nata = nuove.check(ip).allowed ? abbinate.nuovo(ip) : undefined;
    if (!nata) return void sendJson(res, 503, { ok: false, message: 'troppe lenti in attesa, riprovare tra poco' }), undefined;
    viste.set(nata.schermo.id, { schermo: nata.schermo, frecce: false });
    nata.schermo.on('change', () => {
      if (nata.schermo.finito) viste.delete(nata.schermo.id);
    });
    return nata;
  }

  // --- Per un'app (LENTI.md) ---------------------------------------------------------

  const tokenApp = (req: IncomingMessage): string | undefined => /^Bearer ([\w-]{43})$/i.exec(req.headers.authorization ?? '')?.[1];

  function statoApp(schermo: Schermo, colonne: number) {
    const stato = schermo.stato();
    const session = schermo.sala?.session;
    if (stato.fase === 'attesa') return { v: VERSIONE_LENTI, fase: 'attesa', codice: stato.codice };
    if (stato.fase === 'fine' || !session) return { v: VERSIONE_LENTI, fase: 'fine' };
    if (stato.parola) return { v: VERSIONE_LENTI, fase: 'parola', parola: stato.parola };
    return vistaAppDi(session, viste.get(schermo.id)?.frecce === true, colonne);
  }
  /** L'ora del servizio, aggiunta all'ultimo: chi ha l'orologio sbagliato calcola lo stesso il tempo giusto. */
  const conOra = (stato: unknown) => ({ ...(stato as object), adesso: Date.now() });

  async function app(req: IncomingMessage, res: ServerResponse, url: URL, rotta: string): Promise<void> {
    const no = (codice: number, message: string) => sendJson(res, codice, { v: VERSIONE_LENTI, ok: false, message });
    res.setHeader('cache-control', 'no-store');
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
    if ((rotta === 'codice' || rotta === 'comando') !== (req.method === 'POST')) return no(405, 'metodo non ammesso');
    if (rotta === 'codice') {
      if (!(await corpo(req, res))) return;
      const nata = nuova(req, res);
      return nata && sendJson(res, 200, { v: VERSIONE_LENTI, ok: true, token: nata.segreto, codice: nata.schermo.codice });
    }
    // Il token vale solo nell'intestazione: negli indirizzi finirebbe nei registri.
    const token = tokenApp(req);
    const schermo = abbinate.daSegreto(token);
    if (!schermo) return no(401, 'lenti non riconosciute: chiedi un codice nuovo');
    schermo.vistoIl = Date.now();
    if (rotta === 'comando') {
      const dati = await corpo(req, res);
      return dati && muovi(res, dati, schermo.sala?.session, viste.get(schermo.id)?.frecce);
    }
    const chieste = Number(url.searchParams.get('colonne') ?? COLONNE_LENTI.normali);
    const { min, max } = COLONNE_LENTI;
    if (!Number.isInteger(chieste) || chieste < min || chieste > max) return no(400, `colonne: un numero da ${min} a ${max}`);
    if (rotta === 'stato') return sendJson(res, 200, conOra(statoApp(schermo, chieste)));
    const flusso = flussoDi(schermo, res);
    if (!flusso) return;
    let detto = false;
    startSse(req, res, schermo, () => {
      schermo.vistoIl = Date.now();
      const stato = statoApp(schermo, chieste);
      detto = stato.fase === 'fine';
      return stato;
    }, { heartbeatMs: battitoMs, soloSeCambia: true, isStillAuthorized: () => !detto, prepara: conOra, allaFine: flusso });
  }

  async function comando(req: IncomingMessage, res: ServerResponse, token: string | undefined): Promise<void> {
    const dati = await corpo(req, res, token === undefined);
    if (!dati) return;
    const daLink = token === undefined ? undefined : link.daToken(token);
    const schermo = token === undefined ? vistaDi(req) : undefined;
    muovi(res, dati, daLink?.session ?? schermo?.sala?.session, daLink ? daLink.lente.frecce : schermo && viste.get(schermo.id)?.frecce);
  }

  /** Avanti e indietro, uguale per tutte le strade: sala e permesso si leggono dopo aver ricevuto il corpo. */
  function muovi(res: ServerResponse, dati: Record<string, unknown>, session: LiveSession | undefined, frecce: boolean | undefined): void {
    if (!session || !session.isRegiaToken(session.regiaToken)) return sendJson(res, 404, { ok: false, message: 'queste lenti non sono più collegate' });
    if (!frecce) return sendJson(res, 403, { ok: false, message: 'queste lenti non possono cambiare punto' });
    if (dati.azione === 'avanti') session.next();
    else if (dati.azione === 'indietro') session.prev();
    else return sendJson(res, 400, { ok: false, message: 'azione sconosciuta' });
    sendJson(res, 200, { ok: true });
  }

  return {
    gestisci(req, res, url) {
      const metodo = req.method ?? 'GET';
      const errore = (err: unknown) => {
        console.error('[differen-live] errore interno (lenti):', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: 'errore interno' });
      };
      const comandoRegia = /^\/live\/([^/]+)\/lenti$/.exec(url.pathname);
      if (comandoRegia && (metodo === 'GET' || metodo === 'POST')) {
        regia(req, res, decodifica(comandoRegia[1])).catch(errore);
        return true;
      }
      if (!/^\/lenti(\/|$)/.test(url.pathname)) return false;
      const ip = clientIpFrom(req);
      if (!richieste.check(ip).allowed) return sendJson(res, 429, { ok: false, message: 'troppe richieste, riprovare tra poco' }), true;
      const resto = url.pathname.slice('/lenti'.length).replace(/^\//, '');
      const senzaCopia = { 'cache-control': 'no-store' };
      const daApp = /^api\/v1\/(codice|eventi|stato|comando)$/.exec(resto);
      if (daApp) {
        if (daApp[1] === 'comando' && !comandiPubblici.check(ip).allowed) return sendJson(res, 429, { ok: false, message: 'troppi comandi: riprova tra poco' }), true;
        return void app(req, res, url, daApp[1]).catch(errore), true;
      }

      if (metodo === 'GET') {
        const asset = /^assets\/([\w.-]+)$/.exec(resto);
        if (asset && Object.hasOwn(risorse, asset[1])) {
          res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': risorse[asset[1]].tipo }));
          res.end(risorse[asset[1]].corpo);
          return true;
        }
        if (resto === '') return sendHtml(res, 200, renderLentiPage(), senzaCopia), true;
        if (resto === 'eventi') return eventiCodice(req, res), true;
        // Un token ha sempre 43 caratteri: non si confonde con le altre rotte.
        const daLink = /^([\w-]{1,80})(\/eventi)?$/.exec(resto);
        if (daLink?.[2]) return eventiLink(req, res, daLink[1]), true;
        if (daLink) return sendHtml(res, link.daToken(daLink[1]) ? 200 : 404, link.daToken(daLink[1]) ? renderLentiPage() : renderLentiErrorPage(), senzaCopia), true;
      }
      if (metodo === 'POST') {
        const nascita = /^api\/(entra|presente)$/.exec(resto);
        if (nascita) return void api(req, res, nascita[1]).catch(errore), true;
        const azione = /^(?:([\w-]{1,80})\/)?comando$/.exec(resto);
        if (azione) {
          if (!comandiPubblici.check(ip).allowed) return sendJson(res, 429, { ok: false, message: 'troppi comandi: riprova tra poco' }), true;
          return void comando(req, res, azione[1]).catch(errore), true;
        }
      }
      sendJson(res, 404, { ok: false, message: 'non trovato' });
      return true;
    },
  };
}
