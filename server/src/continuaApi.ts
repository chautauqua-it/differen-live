// «La presentazione che continua da sola»: lato destinatario (sul link
// personale, nessuna chiave) e lato chi presenta (pannello dietro chiave di
// amministrazione, stesso schema cookie+CSRF di versioniApi.ts/impostazioni.ts).
//
// Isolamento fra destinatari: ogni domanda/risposta è legata al
// `recipientId` del payload del link firmato (mai scelto dal chiamante).
// `ContinuaStore.domandeDiDestinatario` filtra sempre per quello: un
// destinatario non vede mai le domande di un altro, a meno che una persona
// abbia approvato il testo per il riuso (mai con il nome di chi ha chiesto).

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { importHype } from '../../client/src/hype/hype.ts';
import {
  materialeApprovatoDa,
  normalizzaDomandaPerConfronto,
  rispondiDomandaContinua,
  type RispostaContinua,
} from '../../copione/src/continua.ts';
import { linguaDi, improntaOriginale, type Lingua } from '../../copione/src/versioni.ts';
import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { loadParsedPresentation, type PresentationSource } from './presentationContent.ts';
import {
  CONSERVAZIONE_GIORNI_PREDEFINITA,
  ContinuaStore,
  type ContinuaDomanda,
  type ContinuaSessione,
  type GestoreDomandaGirata,
} from './continuaStore.ts';
import { parseCookies, sendHtml, sendJson, withSecurity } from './httpServer.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';

// --- Limiti (default testabili, mai valori impliciti sparsi nel codice) --

export const MAX_DOMANDA_CONTINUA_LUNGHEZZA = 300;
export const MAX_DOMANDE_IN_ELABORAZIONE_PER_LINK = 3;
export const MAX_DOMANDE_TOTALI_PER_LINK = 30;
export const MAX_ELABORAZIONI_CONTINUA_INSIEME = 4; // nell'intero processo: un link non esaurisce il servizio per gli altri
export const DEFAULT_CONTINUA_TIMEOUT_MS = 45_000; // adatto a due stesure (Autore + Verificatore, x2)
const PER_IP_LIMIT = { max: 30, windowMs: 60_000 };
const PER_LINK_LIMIT = { max: 12, windowMs: 60_000 };

export interface LimitiContinua {
  maxDomandaLunghezza?: number;
  maxDomandeInElaborazionePerLink?: number;
  maxDomandeTotaliPerLink?: number;
  maxElaborazioniInsieme?: number;
  timeoutMs?: number;
}

export interface ContinuaDeps {
  presentations: PresentationSource;
  store: ContinuaStore;
  modelli?: GestoreModelli;
  /** Come `domandaProvider` in httpServer.ts: usato solo se manca il pannello Impostazioni › Modelli. */
  provider?: LlmProvider;
  adminKey: string;
  /** Punto di aggancio per un connettore futuro (email, webhook…): vedi continuaStore.ts. Mai chiamato se assente. */
  onDomandaGirata?: GestoreDomandaGirata;
  limiti?: LimitiContinua;
}

interface Allineamento {
  parsed: ReturnType<typeof loadParsedPresentation>;
  markdown: string;
  impronta: string;
  lingua: Lingua;
}

function caricaAllineamento(deps: ContinuaDeps, presentationId: string): Allineamento | undefined {
  const markdown = deps.presentations.load(presentationId);
  if (markdown === undefined) return undefined;
  const parsed = loadParsedPresentation(deps.presentations, presentationId);
  if (!parsed) return undefined;
  const lingua = linguaDi(importHype(markdown, presentationId, parsed.title ?? ''));
  return { parsed, markdown, impronta: improntaOriginale(markdown), lingua };
}

function materialeDiSessione(a: Allineamento) {
  return materialeApprovatoDa(
    a.parsed!.title,
    a.parsed!.slides.map((s) => ({ title: s.title, text: s.text, notes: s.notes })),
  );
}

/** Vero se il contenuto approvato (impronta) corrisponde ancora al file attuale: condizione per le risposte automatiche. */
function allineato(sessione: ContinuaSessione, a: Allineamento): boolean {
  return sessione.approvazione !== undefined && sessione.approvazione.impronta === a.impronta;
}

function provaFornitore(deps: ContinuaDeps, presentationId: string): LlmProvider | undefined {
  const dal = deps.modelli?.fornitore('dopo-incontro', presentationId) ?? deps.provider;
  if (!dal) return undefined;
  if (dal.disponibile && !dal.disponibile()) return undefined;
  return dal;
}

/** Vista sicura di una domanda per il destinatario: mai più di ciò che gli serve, nessun campo interno. */
function vistaDomandaDestinatario(d: ContinuaDomanda) {
  return {
    id: d.id,
    testo: d.testo,
    creata: d.creata,
    stato: d.stato,
    ...(d.rispostaAutomatica ? { rispostaAutomatica: d.rispostaAutomatica } : {}),
    ...(d.rispostaPersona ? { rispostaPersona: d.rispostaPersona } : {}),
    ...(d.girata ? { girata: true } : {}),
    ...(d.stato === 'errore' ? { erroreTesto: d.erroreTesto ?? 'non è stato possibile rispondere' } : {}),
  };
}

// --- Contatore globale di elaborazioni in corso (processo intero) --------

let elaborazioniInCorso = 0;

// --- Lato destinatario (sul link personale) --------------------------------

export interface ContinuaPubblico {
  creaDomanda(presentationId: string, recipientId: string, testoGrezzo: unknown, req: IncomingMessage): Promise<{ status: number; body: unknown }>;
  lista(presentationId: string, recipientId: string): { status: number; body: unknown };
  gira(presentationId: string, recipientId: string, domandaId: string): Promise<{ status: number; body: unknown }>;
  annulla(presentationId: string, recipientId: string, domandaId: string): Promise<{ status: number; body: unknown }>;
}

export function creaContinuaPubblico(deps: ContinuaDeps): ContinuaPubblico {
  const perIp = new RateLimiter(PER_IP_LIMIT.max, PER_IP_LIMIT.windowMs);
  const perLink = new RateLimiter(PER_LINK_LIMIT.max, PER_LINK_LIMIT.windowMs);

  return {
    lista(presentationId, recipientId) {
      const sessione = deps.store.leggi(presentationId);
      const domande = sessione.domande.filter((d) => d.recipientId === recipientId).map(vistaDomandaDestinatario);
      return { status: 200, body: { ok: true, disponibile: sessione.abilitata && !sessione.chiusa, domande } };
    },

    async creaDomanda(presentationId, recipientId, testoGrezzo, req) {
      const ip = clientIpFrom(req);
      if (!perIp.check(ip).allowed) return { status: 429, body: { ok: false, message: 'troppe domande da questo indirizzo: riprova tra poco' } };
      if (!perLink.check(`${presentationId}|${recipientId}`).allowed) {
        return { status: 429, body: { ok: false, message: 'troppe domande da questo link: riprova tra poco' } };
      }

      const testo = typeof testoGrezzo === 'string' ? testoGrezzo.trim() : '';
      const maxLen = deps.limiti?.maxDomandaLunghezza ?? MAX_DOMANDA_CONTINUA_LUNGHEZZA;
      if (!testo) return { status: 400, body: { ok: false, message: 'scrivi una domanda' } };
      if (testo.length > maxLen) return { status: 400, body: { ok: false, message: `la domanda supera ${maxLen} caratteri` } };

      const sessionePrima = deps.store.leggi(presentationId);
      if (!sessionePrima.abilitata) return { status: 403, body: { ok: false, message: 'le domande non sono attive per questa presentazione' } };

      const esistenti = sessionePrima.domande.filter((d) => d.recipientId === recipientId);
      const maxTotali = deps.limiti?.maxDomandeTotaliPerLink ?? MAX_DOMANDE_TOTALI_PER_LINK;
      if (esistenti.length >= maxTotali) return { status: 429, body: { ok: false, message: 'hai raggiunto il numero massimo di domande per questo link' } };
      const inCorsoPerLink = esistenti.filter((d) => d.stato === 'in-elaborazione').length;
      const maxInEl = deps.limiti?.maxDomandeInElaborazionePerLink ?? MAX_DOMANDE_IN_ELABORAZIONE_PER_LINK;
      if (inCorsoPerLink >= maxInEl) {
        return { status: 429, body: { ok: false, message: 'hai già domande in attesa di risposta: aspetta prima di farne altre' } };
      }

      const a = caricaAllineamento(deps, presentationId);
      if (!a) return { status: 404, body: { ok: false, message: 'presentazione sconosciuta' } };

      const { domanda } = await deps.store.aggiungiDomanda(presentationId, recipientId, testo);

      // Riuso: una persona ha già approvato questa stessa domanda (normalizzata) — niente chiamata al modello,
      // e vale SEMPRE (non dipende dall'impronta: un umano l'ha vagliata esplicitamente).
      const norm = normalizzaDomandaPerConfronto(testo);
      const sessioneOra = deps.store.leggi(presentationId);
      const riusabile = sessioneOra.riusabili.find((r) => r.domandaNormalizzata === norm);
      if (riusabile) {
        const rispostaAutomatica = {
          esito: 'presente' as const,
          testo: riusabile.testo,
          ...(riusabile.slideCitata !== undefined ? { slideCitata: riusabile.slideCitata } : {}),
          quando: new Date().toISOString(),
        };
        const aggiornata = await deps.store.impostaRispostaAutomatica(presentationId, domanda.id, rispostaAutomatica);
        return { status: 200, body: { ok: true, domanda: vistaDomandaDestinatario(trova(aggiornata, domanda.id)) } };
      }

      const fornitore = provaFornitore(deps, presentationId);
      if (!fornitore) {
        // #9: senza modello si possono solo girare le domande a una persona, con spiegazione — mai un errore secco.
        return {
          status: 200,
          body: { ok: true, domanda: vistaDomandaDestinatario(domanda), serveUnaPersona: true, motivo: 'nessun-modello' },
        };
      }
      if (!allineato(sessioneOra, a)) {
        return {
          status: 200,
          body: { ok: true, domanda: vistaDomandaDestinatario(domanda), serveUnaPersona: true, motivo: 'contenuto-da-approvare' },
        };
      }

      const maxInsieme = deps.limiti?.maxElaborazioniInsieme ?? MAX_ELABORAZIONI_CONTINUA_INSIEME;
      if (elaborazioniInCorso >= maxInsieme) {
        return { status: 503, body: { ok: false, message: 'il servizio sta rispondendo a molte domande: riprova tra poco' } };
      }

      elaborazioniInCorso += 1;
      const timeoutMs = deps.limiti?.timeoutMs ?? DEFAULT_CONTINUA_TIMEOUT_MS;
      // Tempo massimo (due stesure) OPPURE il destinatario chiude la pagina/annulla: stesso principio del
      // Live, che ferma anche i processi figli (vedi provider.ts) invece di proseguire a vuoto.
      const controller = new AbortController();
      const scadenza = AbortSignal.timeout(timeoutMs);
      scadenza.addEventListener('abort', () => controller.abort(), { once: true });
      const onClose = () => controller.abort();
      req.on('close', onClose);
      try {
        const materiale = materialeDiSessione(a);
        const risposta: RispostaContinua = await rispondiDomandaContinua({
          domanda: testo,
          materiale,
          lingua: a.lingua,
          provider: fornitore,
          signal: controller.signal,
        });
        const rispostaAutomatica = {
          esito: risposta.esito,
          testo: risposta.testo,
          ...(risposta.slideCitata !== undefined ? { slideCitata: risposta.slideCitata } : {}),
          ...(risposta.citazione !== undefined ? { citazione: risposta.citazione } : {}),
          quando: new Date().toISOString(),
        };
        const aggiornata = await deps.store.impostaRispostaAutomatica(presentationId, domanda.id, rispostaAutomatica);
        return { status: 200, body: { ok: true, domanda: vistaDomandaDestinatario(trova(aggiornata, domanda.id)) } };
      } catch {
        const messaggio = scadenza.aborted ? 'il tempo massimo per rispondere è scaduto' : 'non è stato possibile rispondere ora';
        await deps.store.impostaErrore(presentationId, domanda.id, messaggio);
        return { status: 200, body: { ok: true, domanda: vistaDomandaDestinatario({ ...domanda, stato: 'errore', erroreTesto: messaggio }), serveUnaPersona: true, motivo: 'errore' } };
      } finally {
        elaborazioniInCorso -= 1;
        req.off('close', onClose);
      }
    },

    async gira(presentationId, recipientId, domandaId) {
      const prima = deps.store.domandeDiDestinatario(presentationId, recipientId).find((d) => d.id === domandaId);
      if (!prima) return { status: 404, body: { ok: false, message: 'domanda non trovata' } };
      const sessione = await deps.store.giraAPersona(presentationId, domandaId, recipientId);
      const aggiornata = sessione.domande.find((d) => d.id === domandaId);
      if (aggiornata?.stato === 'girata') {
        try {
          deps.onDomandaGirata?.({ presentationId, recipientId, domandaId, testo: aggiornata.testo });
        } catch {
          // Un connettore futuro che fallisce non deve mai bloccare il destinatario: la domanda resta "girata" comunque.
        }
      }
      return { status: 200, body: { ok: true, domanda: aggiornata && vistaDomandaDestinatario(aggiornata) } };
    },

    async annulla(presentationId, recipientId, domandaId) {
      await deps.store.annullaDomanda(presentationId, domandaId, recipientId);
      return { status: 200, body: { ok: true } };
    },
  };
}

function trova(sessione: ContinuaSessione, id: string): ContinuaDomanda {
  const d = sessione.domande.find((x) => x.id === id);
  if (!d) throw new Error('domanda introvabile dopo la scrittura: incoerenza interna');
  return d;
}

// --- Lato chi presenta (pannello, dietro chiave di amministrazione) -------

export type ContinuaApi = (req: IncomingMessage, res: ServerResponse, percorso: string) => Promise<void>;

const COOKIE = 'differen_live_continua';
const INATTIVITA_MS = 30 * 60 * 1000;
const DURATA_MASSIMA_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONI = 50;

interface SessioneAmministrazione {
  csrf: string;
  creata: number;
  vista: number;
}

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

function statoDomandaAmministrazione(d: ContinuaDomanda) {
  return d; // già nella forma giusta: nessun dato aggiuntivo da nascondere qui (il pannello è dietro la chiave).
}

export function creaContinuaApi(deps: ContinuaDeps): ContinuaApi {
  const pagina = risorsa('continuaPagina.html');
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'continua.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('continuaPagina.js') },
    'continua.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('continuaPagina.css') },
  };
  const sessioni = new Map<string, SessioneAmministrazione>();
  const accessiPerIp = new RateLimiter(5, 60_000);
  const richieste = new RateLimiter(120, 60_000);

  const sessioneDi = (req: IncomingMessage): { id: string; sessione: SessioneAmministrazione } | undefined => {
    const id = parseCookies(req.headers.cookie)[COOKIE] ?? '';
    const sessione = sessioni.get(id);
    if (!sessione) return undefined;
    const ora = Date.now();
    if (ora - sessione.vista > INATTIVITA_MS || ora - sessione.creata > DURATA_MASSIMA_MS) {
      sessioni.delete(id);
      return undefined;
    }
    sessione.vista = ora;
    return { id, sessione };
  };

  const cookie = (req: IncomingMessage, valore: string, durata?: number): string =>
    `${COOKIE}=${valore}; Path=/continua; HttpOnly; SameSite=Strict` +
    (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') +
    (durata === undefined ? '' : `; Max-Age=${durata}`);

  const stessaOrigine = (req: IncomingMessage): boolean => {
    const sito = req.headers['sec-fetch-site'];
    if (sito !== undefined && sito !== 'same-origin' && sito !== 'none') return false;
    const { origin, host } = req.headers;
    if (origin === undefined) return true;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  };

  const chiaveValida = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && safeEqual(v, deps.adminKey);

  function statoCompleto(presentationId: string) {
    const sessione = deps.store.leggi(presentationId);
    const a = caricaAllineamento(deps, presentationId);
    return {
      presentationId,
      esiste: a !== undefined,
      abilitata: sessione.abilitata,
      chiusa: sessione.chiusa,
      conservazioneGiorni: sessione.conservazioneGiorni,
      approvazione: sessione.approvazione
        ? { quando: sessione.approvazione.quando, daAggiornare: a === undefined || !allineato(sessione, a) }
        : null,
      haModello: provaFornitore(deps, presentationId) !== undefined,
      lingua: a?.lingua,
      domande: [...sessione.domande].reverse().map(statoDomandaAmministrazione),
      riusabili: sessione.riusabili,
    };
  }

  return async (req, res, percorso) => {
    const metodo = req.method ?? 'GET';
    res.setHeader('cache-control', 'no-store');
    const no = (stato: number, message: string, extra: Record<string, unknown> = {}) => sendJson(res, stato, { ok: false, message, ...extra });

    if (metodo === 'GET') {
      const matchPagina = percorso.match(/^\/continua\/([^/]+)$/);
      if (matchPagina) {
        const idJson = JSON.stringify(decodeURIComponent(matchPagina[1])).replace(/</g, '\\u003c');
        sendHtml(res, 200, pagina.replace('__PRESENTATION_ID__', () => idJson), { 'x-robots-tag': 'noindex' });
        return;
      }
      const nomeAsset = percorso.startsWith('/continua/assets/') ? percorso.slice('/continua/assets/'.length) : '';
      const asset = Object.hasOwn(risorse, nomeAsset) ? risorse[nomeAsset] : undefined;
      if (asset) {
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': asset.tipo }));
        res.end(asset.corpo);
        return;
      }
    }
    if (!percorso.startsWith('/continua/api/')) return no(404, 'non trovato');

    const azione = percorso.slice('/continua/api/'.length);
    const scrive = metodo !== 'GET';
    if (scrive && !stessaOrigine(req)) return no(403, 'richiesta da un altro sito');

    const corpo = async (): Promise<Record<string, unknown> | undefined> => {
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
        no(415, 'atteso JSON');
        return undefined;
      }
      const letto = await readJsonBodyLimited(req);
      if (letto.ok) return letto.body;
      no(letto.reason === 'too-large' ? 413 : 400, letto.reason === 'too-large' ? 'corpo della richiesta troppo grande' : 'JSON non valido');
      return undefined;
    };

    if (metodo === 'POST' && azione === 'accesso') {
      if (!accessiPerIp.check(clientIpFrom(req)).allowed) return no(429, 'Troppi tentativi: riprova tra un minuto.');
      const dati = await corpo();
      if (!dati) return;
      if (!chiaveValida(dati.chiave)) return no(403, 'La chiave di amministrazione non è giusta.');
      if (sessioni.size >= MAX_SESSIONI) sessioni.delete(sessioni.keys().next().value!);
      const id = randomBytes(32).toString('base64url');
      const ora = Date.now();
      sessioni.set(id, { csrf: randomBytes(32).toString('base64url'), creata: ora, vista: ora });
      res.setHeader('set-cookie', cookie(req, id));
      return sendJson(res, 200, { ok: true });
    }

    if (!richieste.check(clientIpFrom(req)).allowed) return no(429, 'Troppe richieste: riprova tra poco.');
    const conChiave = chiaveValida(req.headers['x-admin-key']);
    const accesso = conChiave ? undefined : sessioneDi(req);
    if (!conChiave && !accesso) return no(401, 'Serve l’accesso di amministrazione.');
    if (accesso && scrive) {
      const csrf = req.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, accesso.sessione.csrf)) return no(403, 'La pagina è scaduta: ricaricala e riprova.');
    }
    const extraCsrf = accesso ? { csrf: accesso.sessione.csrf } : {};

    if (metodo === 'POST' && azione === 'uscita') {
      if (accesso) sessioni.delete(accesso.id);
      res.setHeader('set-cookie', cookie(req, '', 0));
      return sendJson(res, 200, { ok: true });
    }

    const m = /^([^/]+)\/(stato|abilita|approva|chiudi|elimina|conservazione|domanda|destinatario)(?:\/(.*))?$/.exec(azione);
    if (!m) return no(404, 'non trovato');
    const [, presentationIdRaw, sotto, resto] = m;
    const presentationId = decodeURIComponent(presentationIdRaw);

    try {
      if (metodo === 'GET' && sotto === 'stato') {
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (metodo === 'POST' && sotto === 'abilita') {
        const dati = await corpo();
        if (!dati) return;
        if (typeof dati.attiva !== 'boolean') return no(400, 'serve "attiva" (booleano)');
        if (dati.attiva && caricaAllineamento(deps, presentationId) === undefined) return no(404, 'presentazione sconosciuta');
        await deps.store.abilita(presentationId, dati.attiva);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (metodo === 'POST' && sotto === 'approva') {
        const a = caricaAllineamento(deps, presentationId);
        if (!a) return no(404, 'presentazione sconosciuta');
        await deps.store.approva(presentationId, a.impronta);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (metodo === 'POST' && sotto === 'chiudi') {
        await deps.store.chiudi(presentationId);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (metodo === 'POST' && sotto === 'elimina' && resto === undefined) {
        // Cancellazione reale di TUTTO per questa presentazione: nessuna conferma lato server, la chiede la pagina.
        deps.store.elimina(presentationId);
        return sendJson(res, 200, { ok: true, ...extraCsrf });
      }

      if (metodo === 'POST' && sotto === 'conservazione') {
        const dati = await corpo();
        if (!dati) return;
        const giorni = Number(dati.giorni);
        if (!Number.isInteger(giorni) || giorni < 1) return no(400, 'i giorni di conservazione devono essere un intero maggiore di zero');
        await deps.store.impostaConservazioneGiorni(presentationId, giorni);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (sotto === 'domanda' && resto) {
        const dm = /^([^/]+)\/(rispondi|approva-riuso|elimina)$/.exec(resto);
        if (!dm) return no(404, 'non trovato');
        const [, domandaId, azioneDomanda] = dm;
        if (metodo !== 'POST') return no(404, 'non trovato');

        if (azioneDomanda === 'rispondi') {
          const dati = await corpo();
          if (!dati) return;
          const testo = typeof dati.testo === 'string' ? dati.testo.trim() : '';
          if (!testo) return no(400, 'scrivi una risposta');
          await deps.store.rispondiPersona(presentationId, domandaId, testo);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }

        if (azioneDomanda === 'approva-riuso') {
          const dati = await corpo();
          if (!dati) return;
          const testo = typeof dati.testo === 'string' ? dati.testo.trim() : '';
          if (!testo) return no(400, 'scrivi il testo da riusare');
          const sessione = deps.store.leggi(presentationId);
          const domanda = sessione.domande.find((d) => d.id === domandaId);
          if (!domanda) return no(404, 'domanda sconosciuta');
          const normalizzata = normalizzaDomandaPerConfronto(domanda.testo);
          const slideCitata = domanda.rispostaAutomatica?.esito === 'presente' ? domanda.rispostaAutomatica.slideCitata : undefined;
          await deps.store.approvaPerRiuso(presentationId, domandaId, testo, normalizzata, domanda.testo.slice(0, 160), slideCitata);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }

        if (azioneDomanda === 'elimina') {
          await deps.store.eliminaDomanda(presentationId, domandaId);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }
      }

      if (sotto === 'destinatario' && resto) {
        const dm = /^([^/]+)\/elimina$/.exec(resto);
        if (!dm || metodo !== 'POST') return no(404, 'non trovato');
        await deps.store.eliminaDestinatario(presentationId, dm[1]);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }
    } catch (err) {
      return no(400, err instanceof Error ? err.message : 'richiesta non valida');
    }
    return no(404, 'non trovato');
  };
}
