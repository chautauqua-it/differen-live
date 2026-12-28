// Le rotte della «Demo» (vedi specchio.ts per la logica, SPECCHIO.md per chi
// vuole scrivere un altro mittente):
//   POST /live/<id>/specchio          comandi e messaggi della regia
//   GET  /live/<id>/specchio/eventi   stato e messaggi per la regia che trasmette
//   POST /schermo/api/specchio        messaggi dello schermo
// Lo schermo riceve i suoi dal flusso che ha già aperto, /schermo/eventi.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { decodifica, sendJson, startSse } from './httpServer.ts';
import { PostiTurn, senzaTurn, serverIce, type ConfigIce } from './ice.ts';
import type { LiveRegistry, LiveSession } from './live.ts';
import type { GestoreSchermi, Schermo } from './schermi.ts';
import { ConnectionLimiter, RateLimiter, clientIpFrom, readJsonBodyLimited } from './security.ts';
import { GestoreSpecchi, type EsitoSpecchio, type Specchio, type StatoSpecchioRegia } from './specchio.ts';

/** Una descrizione WebRTC di audio e video sta larga in 20 KB; nginx si ferma a 32. */
const MAX_CORPO = 24 * 1024;

export interface SpecchioApi {
  /** Vero se la richiesta era sua. */
  gestisci(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
}

export interface SpecchioDeps {
  liveRegistry: LiveRegistry;
  ice?: ConfigIce;
  gestore: GestoreSchermi;
  schermoDi: (req: IncomingMessage) => Schermo | undefined;
  battitoMs: number;
  attesaRegiaMs?: number;
}

export function creaSpecchioApi(deps: SpecchioDeps): SpecchioApi {
  const specchi = new GestoreSpecchi(deps.gestore, {
    attesaRegiaMs: deps.attesaRegiaMs,
    // Uno solo per tutto il servizio: il server TURN è uno per tutte le sale.
    posti: deps.ice?.turn && new PostiTurn(deps.ice.turn.massimo),
  });
  const ice = (relay: boolean | undefined, nome: string) => serverIce(relay ? deps.ice : senzaTurn(deps.ice), nome);
  const daRegia = new RateLimiter(200, 10_000);
  const daSchermo = new RateLimiter(60, 10_000);
  const tentativi = new RateLimiter(20, 60_000);
  const collegamenti = new ConnectionLimiter(400, 3);

  async function corpo(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
    const no = (stato: number, message: string) => void sendJson(res, stato, { ok: false, message });
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON');
    const letto = await readJsonBodyLimited(req, MAX_CORPO);
    if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, 'richiesta non valida');
    return letto.body;
  }
  const rispondi = (res: ServerResponse, esito: EsitoSpecchio) => sendJson(res, esito.ok ? 200 : esito.troppi ? 429 : 400, esito);
  const troppi = (res: ServerResponse) => sendJson(res, 429, { ok: false, message: 'Troppi messaggi insieme: riprova tra poco.' });

  /** Il token solo dall'intestazione: nell'indirizzo non vale. */
  function salaDi(req: IncomingMessage, res: ServerResponse, id: string): LiveSession | undefined {
    const session = deps.liveRegistry.get(id);
    const token = req.headers['x-regia-token'];
    if (!session) return void sendJson(res, 404, { ok: false, message: 'La sala non è aperta.' });
    if (!session.isRegiaToken(typeof token === 'string' ? token : undefined)) return void sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    if (!daRegia.check(session.regiaToken).allowed) return void troppi(res);
    return session;
  }

  async function regia(req: IncomingMessage, res: ServerResponse, presentationId: string): Promise<void> {
    const session = salaDi(req, res, presentationId);
    if (!session) return;
    const c = await corpo(req, res);
    if (!c) return;
    // Il corpo può arrivare con calma: nel frattempo la regia può essere stata revocata.
    if (deps.liveRegistry.get(presentationId) !== session || !session.isRegiaToken(req.headers['x-regia-token'] as string)) {
      return sendJson(res, 403, { ok: false, message: 'Regia scaduta o non valida.' });
    }
    if (c.azione === 'avvia') {
      const esito = specchi.avvia(session, c.schermi);
      if (!esito.ok) return sendJson(res, 400, esito);
      return sendJson(res, 200, { ok: true, id: esito.specchio.id, relay: deps.ice?.turn !== undefined });
    }
    const specchio = specchi.di(session);
    // «Ferma» vale da ogni dispositivo con la regia; il resto solo da chi trasmette, che conosce l'id.
    if (c.azione === 'ferma') {
      if (specchio && (c.id === undefined || c.id === specchio.id)) specchio.ferma('fermata');
      return sendJson(res, 200, { ok: true });
    }
    if (!specchio || c.id !== specchio.id) return sendJson(res, 409, { ok: false, message: 'Questa demo è finita.' });
    if (c.azione === 'pausa' || c.azione === 'riprendi') {
      specchio.metti(c.azione === 'riprendi' ? null : c.modo === 'nero' ? 'nero' : 'fermo');
      return sendJson(res, 200, { ok: true });
    }
    rispondi(res, specchio.daRegia(c));
  }

  function eventi(req: IncomingMessage, res: ServerResponse, presentationId: string): void {
    const session = salaDi(req, res, presentationId);
    if (!session) return;
    const specchio = specchi.di(session);
    if (!specchio || req.headers['x-specchio'] !== specchio.id) return sendJson(res, 409, { ok: false, message: 'Questa demo è finita.' });
    const libera = collegamenti.acquire(specchio.id);
    if (!libera) return sendJson(res, 503, { ok: false, message: 'troppi collegamenti, riprovare tra poco' });
    const scollega = specchio.collega();
    let detto = false;
    let dopo = 0;
    startSse(req, res, specchio, () => {
      const stato = specchio.perRegia();
      if (stato.fine) detto = true;
      return stato;
    }, {
      heartbeatMs: deps.battitoMs,
      soloSeCambia: true,
      // Prima si dice perché è finita, poi si chiude.
      isStillAuthorized: () => !detto,
      prepara: (dati) => {
        const stato = dati as StatoSpecchioRegia;
        const messaggi = specchio.messaggiRegia(dopo);
        dopo = Math.max(dopo, stato.n);
        return { ...stato, messaggi };
      },
      allaFine: () => {
        libera();
        scollega();
      },
    });
  }

  async function schermo(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const c = await corpo(req, res);
    if (!c) return;
    // Letto dopo il corpo: uno schermo appena scollegato non dice più nulla.
    const chi = deps.schermoDi(req);
    if (!chi) return sendJson(res, 401, { ok: false, message: 'schermo non riconosciuto' });
    if (!daSchermo.check(chi.id).allowed || (c.tipo === 'pronto' && !tentativi.check(chi.id).allowed)) return troppi(res);
    const specchio = chi.sovrapposto as Specchio | undefined;
    if (!specchio || c.id !== specchio.id) return sendJson(res, 409, { ok: false, message: 'nessuna demo su questo schermo' });
    // Etichette opache, diverse per i due lati: solo la scadenza le lega.
    const esito = specchio.daSchermo(chi, c, (relay) => ice(relay, `r${specchio.id.slice(0, 8)}`));
    if (esito.ok && c.tipo === 'pronto') return sendJson(res, 200, { ...esito, ice: ice(esito.relay, `s${chi.id}`) });
    rispondi(res, esito);
  }

  return {
    gestisci(req, res, url) {
      const errore = (err: unknown) => {
        console.error('[differen-live] errore interno (demo):', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: 'errore interno' });
      };
      const sala = /^\/live\/([^/]+)\/specchio(\/eventi)?$/.exec(url.pathname);
      if (sala && sala[2] && req.method === 'GET') return eventi(req, res, decodifica(sala[1])), true;
      if (sala && !sala[2] && req.method === 'POST') return regia(req, res, decodifica(sala[1])).catch(errore), true;
      if (url.pathname === '/schermo/api/specchio' && req.method === 'POST') return schermo(req, res).catch(errore), true;
      return false;
    },
  };
}
