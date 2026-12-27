// «Una storia, molte versioni» — pagina e API, dietro la chiave di
// amministrazione. Stesso principio di impostazioni.ts: la chiave si
// scambia una volta con un cookie di sessione HttpOnly/SameSite=Strict
// più un codice anti-CSRF, mai un token nell'indirizzo; comodi anche gli
// script con X-Admin-Key diretto, come altrove nel servizio.
//
// Qui si genera solo una PROPOSTA (mai scritta su disco): slide per
// slide, chi presenta può escludere o rimettere una slide, poi approva —
// solo allora il file nasce, confinato e mai sovrascritto senza conferma
// esplicita (vedi copione/src/versioni.ts).

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { importHype, exportHype } from '../../client/src/hype/hype.ts';
import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import {
  SovrascritturaNonConfermataError,
  analizzaPresentazione,
  costruisciPresentazioneVersione,
  durataConRitocchi,
  nomeFileVersione,
  proponiVersione,
  scriviVersione,
  LINGUE_SUPPORTATE,
  MAX_PUBBLICO,
  type Lingua,
  type Overrides,
  type Proposta,
  type RichiestaVersione,
} from '../../copione/src/versioni.ts';
import { parseCookies, sendHtml, sendJson, withSecurity } from './httpServer.ts';
import type { PresentationSource } from './presentationContent.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';

export type VersioniApi = (req: IncomingMessage, res: ServerResponse, percorso: string) => Promise<void>;

const COOKIE = 'differen_live_versioni';
const INATTIVITA_MS = 30 * 60 * 1000;
const DURATA_MASSIMA_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONI = 50;
const MAX_PROPOSTE = 20;
/** Oltre questo tempo, la generazione passa in modalità senza modello (vedi proponiVersione: il fallback è un avviso, non un errore). */
export const PROPONI_TIMEOUT_MS = 240_000;

interface Sessione {
  csrf: string;
  creata: number;
  vista: number;
}

interface VoceProposta {
  presentationId: string;
  proposta: Proposta;
  overrides: Overrides;
  markdownOriginale: string;
}

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

export interface VersioniApiDeps {
  presentations: PresentationSource;
  /** Cartella dove vivono i file `<id>.hype.md`: le versioni nascono accanto, mai altrove. */
  cartellaPresentazioni: string;
  modelli?: GestoreModelli;
  adminKey: string;
}

export function creaVersioniApi(deps: VersioniApiDeps): VersioniApi {
  const pagina = risorsa('versioniPagina.html');
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'versioni.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('versioniPagina.js') },
    'versioni.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('versioniPagina.css') },
  };
  const sessioni = new Map<string, Sessione>();
  const accessiPerIp = new RateLimiter(5, 60_000);
  const richieste = new RateLimiter(120, 60_000);
  const proposte = new Map<string, VoceProposta>();
  let generazioneInCorso = false;

  const sessioneDi = (req: IncomingMessage): { id: string; sessione: Sessione } | undefined => {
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
    `${COOKIE}=${valore}; Path=/versioni; HttpOnly; SameSite=Strict` +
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

  function caricaOriginale(presentationId: string): { markdown: string; presentazione: ReturnType<typeof importHype> } | undefined {
    const markdown = deps.presentations.load(presentationId);
    if (markdown === undefined) return undefined;
    const presentazione = importHype(markdown, presentationId, presentationId);
    return { markdown, presentazione };
  }

  function statoProposta(voce: VoceProposta | undefined) {
    if (!voce) return null;
    return {
      ...voce.proposta,
      durataStimataSecondi: durataConRitocchi(voce.proposta, voce.overrides),
      slide: voce.proposta.slide.map((s) => ({
        ...s,
        incluso: voce.overrides.has(s.numero) ? voce.overrides.get(s.numero)! : s.esito !== 'tolta',
        forzato: voce.overrides.has(s.numero),
      })),
    };
  }

  return async (req, res, percorso) => {
    const metodo = req.method ?? 'GET';
    res.setHeader('cache-control', 'no-store');
    const no = (stato: number, message: string, extra: Record<string, unknown> = {}) => sendJson(res, stato, { ok: false, message, ...extra });

    if (metodo === 'GET') {
      const matchPagina = percorso.match(/^\/versioni\/([^/]+)$/);
      if (matchPagina) {
        // Mai HTML libero nel JSON incorporato: un id con "</script>" non deve poter chiudere il tag.
        const idJson = JSON.stringify(decodeURIComponent(matchPagina[1])).replace(/</g, '\\u003c');
        sendHtml(res, 200, pagina.replace('__PRESENTATION_ID__', () => idJson), { 'x-robots-tag': 'noindex' });
        return;
      }
      const nomeAsset = percorso.startsWith('/versioni/assets/') ? percorso.slice('/versioni/assets/'.length) : '';
      const asset = Object.hasOwn(risorse, nomeAsset) ? risorse[nomeAsset] : undefined;
      if (asset) {
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': asset.tipo }));
        res.end(asset.corpo);
        return;
      }
    }
    if (!percorso.startsWith('/versioni/api/')) return no(404, 'non trovato');

    const azione = percorso.slice('/versioni/api/'.length);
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

    const m = /^([^/]+)\/(stato|proponi|escludi|includi|approva)$/.exec(azione);
    if (!m) return no(404, 'non trovato');
    const [, presentationIdRaw, sotto] = m;
    const presentationId = decodeURIComponent(presentationIdRaw);

    try {
      if (metodo === 'GET' && sotto === 'stato') {
        const originale = caricaOriginale(presentationId);
        if (!originale) return no(404, 'presentazione sconosciuta');
        const analisi = analizzaPresentazione(originale.presentazione);
        return sendJson(res, 200, { ok: true, ...extraCsrf, presentationId, analisi, proposta: statoProposta(proposte.get(presentationId)), lingueSupportate: LINGUE_SUPPORTATE, maxPubblico: MAX_PUBBLICO });
      }

      if (metodo === 'POST' && sotto === 'proponi') {
        const dati = await corpo();
        if (!dati) return;
        const originale = caricaOriginale(presentationId);
        if (!originale) return no(404, 'presentazione sconosciuta');
        const durataMinuti = Number(dati.durataMinuti);
        const pubblico = typeof dati.pubblico === 'string' ? dati.pubblico : '';
        const lingua = dati.lingua;
        if (!Number.isFinite(durataMinuti) || durataMinuti <= 0) return no(400, 'i minuti devono essere un numero maggiore di zero');
        if (!(LINGUE_SUPPORTATE as readonly unknown[]).includes(lingua)) return no(400, `lingua non supportata: ammesse ${LINGUE_SUPPORTATE.join(', ')}`);
        if (generazioneInCorso) return no(409, 'C’è già una proposta in preparazione su questo servizio: aspetta che finisca.');
        if (!proposte.has(presentationId) && proposte.size >= MAX_PROPOSTE) proposte.delete(proposte.keys().next().value!);
        generazioneInCorso = true;
        try {
          const richiesta: RichiestaVersione = { durataMinuti, pubblico, lingua: lingua as Lingua };
          const proposta = await proponiVersione({
            presentazione: originale.presentazione,
            markdownOriginale: originale.markdown,
            richiesta,
            provider: deps.modelli?.fornitore('versioni', presentationId),
            signal: AbortSignal.timeout(PROPONI_TIMEOUT_MS),
          });
          proposte.set(presentationId, { presentationId, proposta, overrides: new Map(), markdownOriginale: originale.markdown });
          return sendJson(res, 200, { ok: true, ...extraCsrf, proposta: statoProposta(proposte.get(presentationId)) });
        } finally {
          generazioneInCorso = false;
        }
      }

      const voce = proposte.get(presentationId);
      if ((sotto === 'escludi' || sotto === 'includi') && metodo === 'POST') {
        if (!voce) return no(404, 'nessuna proposta in corso per questa presentazione: proponi prima una versione');
        const dati = await corpo();
        if (!dati) return;
        const numero = Number(dati.numero);
        if (!Number.isInteger(numero) || !voce.proposta.slide.some((s) => s.numero === numero)) return no(400, 'numero di slide mancante o sconosciuto');
        voce.overrides.set(numero, sotto === 'includi');
        return sendJson(res, 200, { ok: true, ...extraCsrf, proposta: statoProposta(voce) });
      }

      if (sotto === 'approva' && metodo === 'POST') {
        if (!voce) return no(404, 'nessuna proposta in corso per questa presentazione: proponi prima una versione');
        const dati = (await corpo()) ?? {};
        const conferma = dati.conferma === true;
        const originale = caricaOriginale(presentationId);
        if (!originale) return no(404, 'presentazione sconosciuta');
        if (originale.markdown !== voce.markdownOriginale) {
          return no(409, 'l’originale è cambiato da quando è stata generata questa proposta: rigenerala.');
        }
        if (!voce.proposta.slide.some((s) => voce.overrides.get(s.numero) ?? s.esito !== 'tolta')) return no(400, 'la versione non ha slide: rimettine almeno una');
        const finale = costruisciPresentazioneVersione(originale.presentazione, voce.proposta, voce.overrides);
        const markdownFinale = exportHype(finale);
        const nomeFile = nomeFileVersione(presentationId, voce.proposta.richiesta);
        try {
          const file = scriviVersione(deps.cartellaPresentazioni, nomeFile, markdownFinale, conferma);
          proposte.delete(presentationId);
          return sendJson(res, 200, { ok: true, ...extraCsrf, file: basename(file), slide: finale.slides.length });
        } catch (err) {
          if (err instanceof SovrascritturaNonConfermataError) return no(409, `${err.message}`, { serveConferma: true, nomeFile });
          throw err;
        }
      }
    } catch (err) {
      return no(400, err instanceof Error ? err.message : 'richiesta non valida');
    }
    return no(404, 'non trovato');
  };
}
