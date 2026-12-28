// Le rotte della «vista lenti» (vedi lenti.ts per la logica):
//   /live/<id>/lenti            comandi della regia: crea, elenca, revoca
//   /lenti/<token>               pagina di sola lettura
//   /lenti/<token>/eventi        SSE con il punto corrente
//   /lenti/<token>/comando       avanti/indietro, solo se il link lo permette
//
// Il token vive solo nell'indirizzo del link dato dalla regia (come i link
// personali, /p/<link>): niente cookie, niente login. Revocabile in
// qualunque momento, scade con la sala. Stessa disciplina di sicurezza
// delle altre rotte pubbliche: limite di frequenza per IP, intestazioni di
// sicurezza su ogni risposta, 404 uguale per «non c'è» e «non più valido».

import type { IncomingMessage, ServerResponse } from 'node:http';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { sendHtml, sendJson, startSse, withSecurity, type HttpServerDeps } from './httpServer.ts';
import { GestoreLenti, VISTA_LENTI_FINE, vistaLentiDi } from './lenti.ts';
import { renderLentiErrorPage, renderLentiPage, LENTI_CSS, LENTI_JS, LENTI_REGIA_JS } from './lentiPagina.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited } from './security.ts';

const RISORSE: Record<string, { tipo: string; corpo: string }> = {
  'lenti.css': { tipo: 'text/css; charset=utf-8', corpo: LENTI_CSS },
  'lenti.js': { tipo: 'text/javascript; charset=utf-8', corpo: LENTI_JS },
  'regia.js': { tipo: 'text/javascript; charset=utf-8', corpo: LENTI_REGIA_JS },
};

export interface LentiApi {
  gestisci(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
}

export function creaLentiApi(deps: HttpServerDeps): LentiApi {
  const gestore = new GestoreLenti();
  const comandiRegia = new RateLimiter(30, 10_000);
  const letturaPubblica = new RateLimiter(120, 10_000);
  const comandiPubblici = new RateLimiter(60, 10_000);

  async function corpo(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
    const no = (stato: number, message: string) => void sendJson(res, stato, { ok: false, message });
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito'), undefined;
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON'), undefined;
    const letto = await readJsonBodyLimited(req);
    if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, 'richiesta non valida'), undefined;
    return letto.body;
  }

  /** `/live/<id>/lenti`: solo la regia di quella sala. */
  async function regia(req: IncomingMessage, res: ServerResponse, presentationId: string): Promise<void> {
    const session = deps.liveRegistry.get(presentationId);
    const token = req.headers['x-regia-token'];
    if (!session) return sendJson(res, 404, { ok: false, message: 'La sala non è aperta.' });
    if (!session.isRegiaToken(typeof token === 'string' ? token : undefined)) return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    if (!comandiRegia.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'Troppi comandi insieme: riprova tra poco.' });
    const origine = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
    const elencoConUrl = () => gestore.elenco(session).map((l) => ({ id: l.id, frecce: l.frecce, creata: l.creata.toISOString(), url: `${origine}/lenti/${l.token}` }));
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, lenti: elencoConUrl() });
    const dati = await corpo(req, res);
    if (!dati) return;
    // Il corpo può arrivare con calma: una regia revocata nel frattempo non crea/revoca più nulla.
    if (deps.liveRegistry.get(presentationId) !== session || !session.isRegiaToken(token as string)) {
      return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    }
    if (dati.azione === 'crea') {
      const lente = gestore.crea(session, dati.frecce === true);
      if (!lente) return sendJson(res, 429, { ok: false, message: 'Troppi link lenti attivi: revocane uno.' });
      return sendJson(res, 200, { ok: true, lenti: elencoConUrl() });
    }
    if (dati.azione === 'revoca' && typeof dati.id === 'string') {
      const ok = gestore.revoca(session, dati.id);
      return sendJson(res, ok ? 200 : 404, { ok, lenti: elencoConUrl(), ...(ok ? {} : { message: 'questo link non è più attivo' }) });
    }
    return sendJson(res, 400, { ok: false, message: 'azione sconosciuta' });
  }

  function eventi(req: IncomingMessage, res: ServerResponse, token: string): void {
    const trovato = gestore.daToken(token);
    if (!trovato) {
      // Stessa SSE anche per un token non valido: la pagina mostra subito «non valido», mai un errore muto.
      res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }));
      res.end(`data: ${JSON.stringify(VISTA_LENTI_FINE)}\n\n`);
      return;
    }
    const { lente } = trovato;
    startSse(req, res, lente, () => {
      const ancora = gestore.daToken(token);
      if (!ancora) return VISTA_LENTI_FINE;
      return vistaLentiDi(ancora.session, ancora.lente);
    }, {
      heartbeatMs: deps.sseHeartbeatMs,
      soloSeCambia: true,
      isStillAuthorized: () => gestore.daToken(token) !== undefined,
    });
  }

  async function comandoPubblico(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    const dati = await corpo(req, res);
    if (!dati) return;
    const trovato = gestore.daToken(token);
    if (!trovato) return sendJson(res, 404, { ok: false, message: 'questo link non è più valido' });
    if (!trovato.lente.frecce) return sendJson(res, 403, { ok: false, message: 'questo link non può cambiare punto' });
    if (dati.azione === 'avanti') trovato.session.next();
    else if (dati.azione === 'indietro') trovato.session.prev();
    else return sendJson(res, 400, { ok: false, message: 'azione sconosciuta' });
    return sendJson(res, 200, { ok: true });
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
        regia(req, res, decodeURIComponent(comandoRegia[1])).catch(errore);
        return true;
      }
      if (!/^\/lenti(\/|$)/.test(url.pathname)) return false;
      const resto = url.pathname.slice('/lenti'.length).replace(/^\//, '');
      const asset = /^assets\/([\w.-]+)$/.exec(resto);
      if (asset) {
        if (!Object.hasOwn(RISORSE, asset[1])) return sendJson(res, 404, { ok: false, message: 'non trovato' }), true;
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': RISORSE[asset[1]].tipo }));
        res.end(RISORSE[asset[1]].corpo);
        return true;
      }
      const pagina = /^([\w-]{1,80})$/.exec(resto);
      const eventiM = /^([\w-]{1,80})\/eventi$/.exec(resto);
      const comandoM = /^([\w-]{1,80})\/comando$/.exec(resto);
      if (metodo === 'GET' && pagina) {
        if (!letturaPubblica.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'troppe richieste' }), true;
        const trovato = gestore.daToken(pagina[1]);
        return sendHtml(res, trovato ? 200 : 404, trovato ? renderLentiPage() : renderLentiErrorPage('Questo link non è (più) valido.'), { 'cache-control': 'no-store' }), true;
      }
      if (metodo === 'GET' && eventiM) {
        if (!letturaPubblica.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'troppe richieste' }), true;
        eventi(req, res, eventiM[1]);
        return true;
      }
      if (metodo === 'POST' && comandoM) {
        if (!comandiPubblici.check(clientIpFrom(req)).allowed) return sendJson(res, 429, { ok: false, message: 'troppi comandi: riprova tra poco' }), true;
        comandoPubblico(req, res, comandoM[1]).catch(errore);
        return true;
      }
      sendJson(res, 404, { ok: false, message: 'non trovato' });
      return true;
    },
  };
}
