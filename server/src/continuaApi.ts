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
  servePersona,
  testoVisibile,
  type RispostaContinua,
} from '../../copione/src/continua.ts';
import { linguaDi, improntaOriginale, type Lingua } from '../../copione/src/versioni.ts';
import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { loadParsedPresentation, type PresentationSource } from './presentationContent.ts';
import {
  ContinuaStore,
  type ContinuaDomanda,
  type ContinuaSessione,
  type GestoreDomandaGirata,
} from './continuaStore.ts';
import { parseCookies, sendHtml, sendJson, withSecurity } from './httpServer.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';

// --- Limiti (default testabili, mai valori impliciti sparsi nel codice) --

export const MAX_DOMANDA_CONTINUA_LUNGHEZZA = 300;
export const MAX_DOMANDE_IN_ELABORAZIONE_PER_LINK = 2;
export const MAX_DOMANDE_TOTALI_PER_LINK = 30;
export const MAX_ELABORAZIONI_CONTINUA_INSIEME = 4; // nell'intero processo: un link non esaurisce il servizio per gli altri
export const DEFAULT_CONTINUA_TIMEOUT_MS = 90_000; // due stesure con un modello lento: quattro chiamate
const MAX_RISPOSTA_PERSONA = 2000;
const PULIZIA_OGNI_MS = 6 * 60 * 60 * 1000;
const PER_IP_LIMIT = { max: 30, windowMs: 60_000 };
const PER_LINK_LIMIT = { max: 12, windowMs: 60_000 };
/** Annullare toglie la domanda dal tetto totale, ma il modello è già partito: le annullate hanno un limite loro. */
const ANNULLATE_LIMIT = { max: 10, windowMs: 24 * 60 * 60 * 1000 };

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

function materialeDiSessione(a: Allineamento, sessione?: ContinuaSessione) {
  return materialeApprovatoDa(
    a.parsed!.title,
    a.parsed!.slides.map((s) => ({ title: s.title, text: s.text, notes: s.notes, visibile: s.vista ? testoVisibile(s.vista.html) : [] })),
    sessione?.riusabili.map((r) => ({ domanda: r.domandaEsempio, testo: r.testo })),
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
  };
}

// --- Contatore globale di elaborazioni in corso (processo intero) --------

let elaborazioniInCorso = 0;

// --- Lato destinatario (sul link personale) --------------------------------

export interface InformativaContinua {
  disponibile: boolean;
  /** Vero anche a domande chiuse, se questo destinatario ha già domande da rileggere. */
  mostra: boolean;
  giorni: number;
  /** Fornitori esterni che possono ricevere la domanda; vuoto se resta in casa o se non c'è un modello. */
  fornitori: string[];
  /** Il comando esterno decide da solo dove mandare i testi. */
  destinazioneIgnota: boolean;
}

export interface ContinuaPubblico {
  creaDomanda(presentationId: string, recipientId: string, testoGrezzo: unknown, req: IncomingMessage): Promise<{ status: number; body: unknown }>;
  lista(presentationId: string, recipientId: string): { status: number; body: unknown };
  /** Ciò che la pagina di lettura deve sapere e dire: se si può chiedere, per quanto si conserva, dove va la domanda. */
  informativa(presentationId: string, recipientId: string): InformativaContinua;
  gira(presentationId: string, recipientId: string, domandaId: string): Promise<{ status: number; body: unknown }>;
  annulla(presentationId: string, recipientId: string, domandaId: string): Promise<{ status: number; body: unknown }>;
}

export function creaContinuaPubblico(deps: ContinuaDeps): ContinuaPubblico {
  const perIp = new RateLimiter(PER_IP_LIMIT.max, PER_IP_LIMIT.windowMs);
  const perLink = new RateLimiter(PER_LINK_LIMIT.max, PER_LINK_LIMIT.windowMs);
  const annullate = new RateLimiter(ANNULLATE_LIMIT.max, ANNULLATE_LIMIT.windowMs);

  const inCorso = new Map<string, AbortController>();
  const no = (status: number, codice: string, message: string) => ({ status, body: { ok: false, codice, message } });
  const chiusa = () => no(403, 'chiuse', 'le domande non sono attive per questa presentazione');

  const pulisci = () => {
    try {
      deps.store.pulisciTutto();
    } catch (err) {
      console.error('[differen-live] pulizia delle domande non riuscita:', (err as NodeJS.ErrnoException).code ?? 'errore');
    }
  };
  pulisci();
  setInterval(pulisci, PULIZIA_OGNI_MS).unref();

  return {
    lista(presentationId, recipientId) {
      const sessione = deps.store.leggi(presentationId);
      const domande = sessione.domande.filter((d) => d.recipientId === recipientId).map(vistaDomandaDestinatario);
      return { status: 200, body: { ok: true, disponibile: sessione.abilitata && !sessione.chiusa, domande } };
    },

    informativa(presentationId, recipientId) {
      const sessione = deps.store.leggi(presentationId);
      const disponibile = sessione.abilitata && !sessione.chiusa;
      const dove = deps.modelli?.destinazioni('dopo-incontro') ?? [];
      return {
        disponibile,
        mostra: disponibile || sessione.domande.some((d) => d.recipientId === recipientId),
        giorni: sessione.conservazioneGiorni,
        fornitori: [...new Set(dove.filter((d) => d.dove === 'fuori').map((d) => d.etichetta.replace(/^va a /, '')))],
        destinazioneIgnota: dove.some((d) => d.dove === 'ignota'),
      };
    },

    async creaDomanda(presentationId, recipientId, testoGrezzo, req) {
      if (!perIp.check(clientIpFrom(req)).allowed || !perLink.check(`${presentationId}|${recipientId}`).allowed) {
        return no(429, 'troppe', 'troppe domande in poco tempo: riprova tra un minuto');
      }
      const testo = typeof testoGrezzo === 'string' ? testoGrezzo.trim() : '';
      const maxLen = deps.limiti?.maxDomandaLunghezza ?? MAX_DOMANDA_CONTINUA_LUNGHEZZA;
      if (!testo) return no(400, 'vuota', 'scrivi una domanda');
      if (testo.length > maxLen) return no(400, 'lunga', `la domanda supera ${maxLen} caratteri`);

      const sessione = deps.store.leggi(presentationId);
      if (!sessione.abilitata || sessione.chiusa) return chiusa();
      const mie = sessione.domande.filter((d) => d.recipientId === recipientId);
      if (mie.length >= (deps.limiti?.maxDomandeTotaliPerLink ?? MAX_DOMANDE_TOTALI_PER_LINK)) {
        return no(429, 'massimo', 'hai raggiunto il numero massimo di domande per questo link');
      }
      if (mie.filter((d) => d.stato === 'in-elaborazione').length >= (deps.limiti?.maxDomandeInElaborazionePerLink ?? MAX_DOMANDE_IN_ELABORAZIONE_PER_LINK)) {
        return no(429, 'attendi', 'aspetta la risposta alla domanda precedente');
      }
      const a = caricaAllineamento(deps, presentationId);
      if (!a) return no(404, 'sconosciuta', 'presentazione sconosciuta');

      const scrivi = async (domandaId: string, r: RispostaContinua) => {
        const aggiornata = await deps.store.impostaRispostaAutomatica(presentationId, domandaId, { ...r, quando: new Date().toISOString() });
        const d = trova(aggiornata, domandaId);
        // Annullata o eliminata mentre si rispondeva: non c'è più nulla da mostrare.
        return { status: 200, body: { ok: true, ...(d ? { domanda: vistaDomandaDestinatario(d) } : { annullata: true }) } };
      };

      // Una persona ha già risposto a questa stessa domanda: vale sempre, anche se il file è cambiato.
      const norm = normalizzaDomandaPerConfronto(testo);
      const riusabile = sessione.riusabili.find((r) => r.domandaNormalizzata === norm);
      const fornitore = provaFornitore(deps, presentationId);
      const motivo = riusabile ? undefined : !fornitore ? 'nessun-modello' : !allineato(sessione, a) ? 'contenuto-da-approvare' : undefined;
      if (riusabile || motivo) {
        const { domanda } = await deps.store.aggiungiDomanda(presentationId, recipientId, testo);
        const esito = await scrivi(domanda.id, riusabile ? { esito: 'presente', testo: riusabile.testo, approvataDaPersona: true } : servePersona(a.lingua));
        return motivo ? { ...esito, body: { ...esito.body, serveUnaPersona: true, motivo } } : esito;
      }

      // Prima di salvare: una domanda rifiutata non deve restare in sospeso.
      if (elaborazioniInCorso >= (deps.limiti?.maxElaborazioniInsieme ?? MAX_ELABORAZIONI_CONTINUA_INSIEME)) {
        return no(503, 'occupato', 'il servizio sta rispondendo a molte domande: riprova tra poco');
      }
      elaborazioniInCorso += 1;
      try {
        const { domanda } = await deps.store.aggiungiDomanda(presentationId, recipientId, testo);
        // Se chi chiede chiude la pagina si prosegue: troverà la risposta al ritorno. Ferma solo «Annulla».
        const annullo = new AbortController();
        inCorso.set(domanda.id, annullo);
        try {
          const risposta = await rispondiDomandaContinua({
            domanda: testo,
            materiale: materialeDiSessione(a, sessione),
            lingua: a.lingua,
            provider: fornitore!,
            signal: AbortSignal.any([annullo.signal, AbortSignal.timeout(deps.limiti?.timeoutMs ?? DEFAULT_CONTINUA_TIMEOUT_MS)]),
          });
          return await scrivi(domanda.id, risposta);
        } catch (err) {
          if (!annullo.signal.aborted) console.error('[differen-live] risposta automatica non riuscita:', err instanceof Error ? err.message : 'errore');
          const aggiornata = await deps.store.impostaErrore(presentationId, domanda.id, 'risposta automatica non riuscita');
          const d = trova(aggiornata, domanda.id);
          return { status: 200, body: { ok: true, ...(d ? { domanda: vistaDomandaDestinatario(d), serveUnaPersona: true, motivo: 'errore' } : { annullata: true }) } };
        } finally {
          inCorso.delete(domanda.id);
        }
      } finally {
        elaborazioniInCorso -= 1;
      }
    },

    async gira(presentationId, recipientId, domandaId) {
      const prima = deps.store.leggi(presentationId);
      const domanda = prima.domande.find((d) => d.id === domandaId && d.recipientId === recipientId);
      if (!domanda) return no(404, 'sconosciuta', 'domanda non trovata');
      if (!prima.abilitata || prima.chiusa) return chiusa();
      if (domanda.stato === 'in-elaborazione') return no(409, 'attendi', 'aspetta la risposta, poi puoi girarla');
      const nuova = !domanda.girata && !domanda.rispostaPersona;
      const aggiornata = trova(await deps.store.giraAPersona(presentationId, domandaId, recipientId), domandaId);
      if (nuova && aggiornata) {
        try {
          deps.onDomandaGirata?.({ presentationId, recipientId, domandaId, testo: aggiornata.testo });
        } catch {
          // Un connettore futuro che fallisce non deve mai bloccare il destinatario: la domanda resta "girata" comunque.
        }
      }
      return { status: 200, body: { ok: true, domanda: aggiornata && vistaDomandaDestinatario(aggiornata) } };
    },

    async annulla(presentationId, recipientId, domandaId) {
      const mia = deps.store.domandeDiDestinatario(presentationId, recipientId).some((d) => d.id === domandaId && d.stato === 'in-elaborazione');
      if (mia) {
        if (!annullate.check(`${presentationId}|${recipientId}`).allowed) return no(429, 'troppe', 'troppe domande annullate: aspetta la risposta');
        await deps.store.annullaDomanda(presentationId, domandaId, recipientId);
        inCorso.get(domandaId)?.abort();
      }
      return { status: 200, body: { ok: true } };
    },
  };
}

function trova(sessione: ContinuaSessione, id: string): ContinuaDomanda | undefined {
  return sessione.domande.find((x) => x.id === id);
}

// --- Lato chi presenta (pannello, dietro chiave di amministrazione) -------

/** Una pagina di un altro sito non può scrivere qui, né dal pannello né da un link personale. */
export function richiestaDaStessaOrigine(req: IncomingMessage): boolean {
  const sito = req.headers['sec-fetch-site'];
  if (sito !== undefined && sito !== 'same-origin' && sito !== 'none') return false;
  const { origin, host } = req.headers;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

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

  const stessaOrigine = (req: IncomingMessage): boolean => richiestaDaStessaOrigine(req);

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
      // Ciò che si approva, da leggere prima di approvare. L'impronta torna indietro con l'approvazione.
      impronta: a?.impronta,
      contenuti: a ? materialeDiSessione(a).slide.map(({ numero, titolo, testo, fonti }) => ({ numero, titolo, testo, fonti })) : [],
      inAttesa: sessione.domande.filter((d) => d.stato === 'girata').length,
      // Prima quelle che aspettano una persona, poi le più recenti.
      domande: [...sessione.domande].reverse().sort((x, y) => Number(y.stato === 'girata') - Number(x.stato === 'girata')),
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

    const m = /^([^/]+)\/(stato|abilita|approva|chiudi|elimina|conservazione|domanda|destinatario|riusabile)(?:\/(.*))?$/.exec(azione);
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
        const dati = await corpo();
        if (!dati) return;
        const a = caricaAllineamento(deps, presentationId);
        if (!a) return no(404, 'presentazione sconosciuta');
        // Si approva ciò che si è letto, non ciò che il file è diventato nel frattempo.
        if (dati.impronta !== a.impronta) return no(409, 'la presentazione è cambiata: ricarica la pagina, rileggi i contenuti e approva di nuovo.');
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
        if (!Number.isInteger(giorni) || giorni < 1 || giorni > 3650) return no(400, 'i giorni di conservazione vanno da 1 a 3650');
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
          if (testo.length > MAX_RISPOSTA_PERSONA) return no(400, `la risposta supera ${MAX_RISPOSTA_PERSONA} caratteri`);
          if (!trova(deps.store.leggi(presentationId), domandaId)) return no(404, 'domanda sconosciuta');
          await deps.store.rispondiPersona(presentationId, domandaId, testo);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }

        if (azioneDomanda === 'approva-riuso') {
          const dati = await corpo();
          if (!dati) return;
          const testo = typeof dati.testo === 'string' ? dati.testo.trim() : '';
          const domanda = typeof dati.domanda === 'string' ? dati.domanda.trim() : '';
          const normalizzata = normalizzaDomandaPerConfronto(domanda);
          if (!testo || !normalizzata) return no(400, 'scrivi la domanda e la risposta da riusare');
          if (testo.length > MAX_RISPOSTA_PERSONA || domanda.length > MAX_DOMANDA_CONTINUA_LUNGHEZZA) return no(400, 'il testo da riusare è troppo lungo');
          if (!trova(deps.store.leggi(presentationId), domandaId)) return no(404, 'domanda sconosciuta');
          await deps.store.approvaPerRiuso(presentationId, domandaId, testo, normalizzata, domanda);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }

        if (azioneDomanda === 'elimina') {
          await deps.store.eliminaDomanda(presentationId, domandaId);
          return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
        }
      }

      if (sotto === 'riusabile' && resto) {
        const dm = /^([^/]+)\/elimina$/.exec(resto);
        if (!dm || metodo !== 'POST') return no(404, 'non trovato');
        await deps.store.eliminaRiusabile(presentationId, dm[1]);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }

      if (sotto === 'destinatario' && resto) {
        const dm = /^([^/]+)\/elimina$/.exec(resto);
        if (!dm || metodo !== 'POST') return no(404, 'non trovato');
        await deps.store.eliminaDestinatario(presentationId, decodeURIComponent(dm[1]));
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...statoCompleto(presentationId) });
      }
    } catch (err) {
      // Un errore del disco contiene il percorso sul server: nel registro va il codice, alla pagina niente.
      const { code } = err as NodeJS.ErrnoException;
      if (code) {
        console.error('[differen-live] continua:', code);
        return no(500, 'operazione non riuscita: riprova');
      }
      return no(400, err instanceof Error ? err.message : 'richiesta non valida');
    }
    return no(404, 'non trovato');
  };
}
