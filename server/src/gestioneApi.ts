// Pagina di partenza di chi amministra: presentazioni, avvio e chiusura della
// sala, sala di prova, link personali. Stesso schema delle altre pagine di
// amministrazione: chiave scambiata con un cookie di sessione più codice
// anti-CSRF, oppure X-Admin-Key per gli script.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { avviaLive, avviaProva, parseCookies, sendHtml, sendJson, withSecurity, type HttpServerDeps } from './httpServer.ts';
import { createSignedLink } from './links.ts';
import { TooManySessionsError } from './live.ts';
import { TroppeProveError } from './salaProva.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';
import { InManutenzioneError, rispondiInManutenzione } from './manutenzione.ts';
import { revokeLink } from './service.ts';
import { ArchivioAppunti, RifiutoAppunti } from './senzaSlide.ts';

export interface LinkCreato {
  /** Id del destinatario, uno per link: così se ne revoca uno senza toccare gli altri. */
  id: string;
  nome: string;
  presentationId: string;
  creato: string;
  scade: string;
}

const MAX_LINK = 2000;

/** I link creati, per poterli ritrovare e revocare. Il link non si salva: si ricalcola dalla firma. */
export class ArchivioLink {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  /** Solo quelli non scaduti: un link scaduto non apre più nulla, e il nome non serve più. */
  elenco(ora = Date.now()): LinkCreato[] {
    if (!existsSync(this.file)) return [];
    return (JSON.parse(readFileSync(this.file, 'utf8')) as LinkCreato[]).filter((l) => Date.parse(l.scade) > ora);
  }

  aggiungi(l: LinkCreato): void {
    const tutti = this.elenco();
    if (tutti.length >= MAX_LINK) throw new RifiutoGestione('troppi link attivi: revocane o aspetta che scadano');
    this.scrivi([...tutti, l]);
  }

  /** Riscrive il file senza i link scaduti. */
  pulisci(): void {
    if (existsSync(this.file)) this.scrivi(this.elenco());
  }

  private scrivi(tutti: LinkCreato[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(tutti, null, 1), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, this.file);
  }
}

class RifiutoGestione extends Error {}

const COOKIE = 'differen_live_gestione';
const INATTIVITA_MS = 30 * 60 * 1000;
const DURATA_MASSIMA_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONI = 50;
const MAX_NOME = 80;
const PULIZIA_OGNI_MS = 6 * 60 * 60 * 1000;

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

export type GestioneApi = (req: IncomingMessage, res: ServerResponse, percorso: string) => Promise<void>;

export function creaGestioneApi(deps: HttpServerDeps & { archivioLink: ArchivioLink; archivioAppunti?: ArchivioAppunti }): GestioneApi {
  const pagina = risorsa('gestionePagina.html');
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'gestione.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('gestionePagina.js') },
    'gestione.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('continuaPagina.css') },
    'appunti.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('gestioneAppunti.css') },
  };
  const sessioni = new Map<string, { csrf: string; creata: number; vista: number }>();
  const accessiPerIp = new RateLimiter(5, 60_000);
  const richieste = new RateLimiter(120, 60_000);
  const pulisci = () => {
    try {
      deps.archivioLink.pulisci();
    } catch (err) {
      console.error('[differen-live] pulizia dei link non riuscita:', (err as NodeJS.ErrnoException).code ?? 'file illeggibile');
    }
  };
  pulisci();
  setInterval(pulisci, PULIZIA_OGNI_MS).unref();

  const chiaveValida = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && safeEqual(v, deps.adminKey);
  const cookie = (req: IncomingMessage, valore: string, durata?: number): string =>
    `${COOKIE}=${valore}; Path=/gestione; HttpOnly; SameSite=Strict` +
    (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') +
    (durata === undefined ? '' : `; Max-Age=${durata}`);

  /** Più di così non serve a un comando, ma gli appunti di una serata intera sono lunghi. */
  const MAX_CORPO_APPUNTI = 400_000;

  function stato(req: IncomingMessage) {
    const base = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
    const link = deps.archivioLink.elenco();
    const appunti = new Map((deps.archivioAppunti?.elenco() ?? []).map((a) => [a.id, a]));
    return {
      presentazioni: (deps.presentations.elenco?.() ?? []).map((id) => {
        const p = encodeURIComponent(id);
        const live = deps.liveRegistry.get(id);
        const regia = live?.isRegiaToken(live.regiaToken) ? live.regiaToken : undefined;
        const prova = deps.salaProvaRegistry?.get(id);
        return {
          id,
          senzaSlide: appunti.has(id),
          titolo: appunti.get(id)?.titolo ?? null,
          live: live ? { schermo: `${base}/live/${p}/schermo`, vota: `${base}/live/${p}/vota`, ...(regia ? { relatore: `${base}/live/${p}/relatore?token=${regia}` } : {}) } : null,
          prova: prova?.isToken(prova.token) ? `${base}/prova/${p}/relatore?token=${prova.token}` : null,
          versioni: deps.cartellaPresentazioni && !appunti.has(id) ? `${base}/versioni/${p}` : null,
          continua: deps.continuaStore && !appunti.has(id) ? `${base}/continua/${p}` : null,
          seguito: deps.seguitoStore ? `${base}/seguito/${p}` : null,
          link: link.filter((l) => l.presentationId === id).map((l) => {
            const revocato = deps.store.isRevoked(id, l.id);
            return { id: l.id, nome: l.nome, creato: l.creato, scade: l.scade, revocato, ...(revocato ? {} : { url: `${base}/p/${firma(l)}` }) };
          }),
        };
      }),
      modelli: deps.modelli ? `${base}/impostazioni/modelli` : null,
      appunti: [...appunti.values()],
      manutenzione: deps.manutenzione?.attiva === true,
      appuntiDisponibile: deps.archivioAppunti !== undefined,
    };
  }

  const firma = (l: LinkCreato): string =>
    createSignedLink(deps.secret, { presentationId: l.presentationId, recipientId: l.id, recipientName: l.nome, issuedAt: l.creato, expiresAt: l.scade });

  function esegui(req: IncomingMessage, id: string, azione: string, dati: Record<string, unknown>): void {
    // Senza slide non c'è nulla da provare o da mandare: un link mostrerebbe una pagina vuota.
    if ((azione === 'prova' || azione === 'link') && deps.archivioAppunti?.eAppunti(id)) throw new RifiutoGestione('un incontro senza slide non ha sala di prova né link personali');
    if (azione === 'chiudi') {
      deps.liveRegistry.delete(id);
    } else if (azione === 'avvia') {
      // Riavviare per sbaglio butterebbe fuori una sala in corso.
      if (deps.liveRegistry.get(id)) throw new RifiutoGestione('la sala è già aperta: chiudila prima di riaprirla');
      if (!avviaLive(deps, id, req)) throw new RifiutoGestione('presentazione sconosciuta o senza slide');
    } else if (azione === 'prova') {
      if (!deps.salaProvaRegistry || !avviaProva(deps, deps.salaProvaRegistry, id, req)) throw new RifiutoGestione('presentazione sconosciuta o senza slide');
    } else if (azione === 'link') {
      const nome = typeof dati.nome === 'string' ? dati.nome.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() : '';
      const giorni = Number(dati.giorni);
      if (!nome || nome.length > MAX_NOME) throw new RifiutoGestione(`scrivi per chi è il link, al massimo ${MAX_NOME} caratteri`);
      if (!Number.isInteger(giorni) || giorni < 1 || giorni > 365) throw new RifiutoGestione('la durata va da 1 a 365 giorni');
      if (deps.presentations.load(id) === undefined) throw new RifiutoGestione('presentazione sconosciuta');
      const breve = nome.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '');
      deps.archivioLink.aggiungi({
        id: `${breve || 'link'}-${randomBytes(4).toString('hex')}`,
        nome,
        presentationId: id,
        creato: new Date().toISOString(),
        scade: new Date(Date.now() + giorni * 24 * 60 * 60 * 1000).toISOString(),
      });
    } else {
      const l = deps.archivioLink.elenco().find((x) => x.presentationId === id && x.id === dati.link);
      if (!l) throw new RifiutoGestione('link sconosciuto o già scaduto');
      revokeLink(id, l.id, deps.store);
    }
  }

  /** CRUD «senza slide»: solo se la cartella delle presentazioni è configurata (stesso cancello di «Una storia, molte versioni»). */
  function eseguiAppunti(azione: string, dati: Record<string, unknown>): void {
    if (!deps.archivioAppunti) throw new RifiutoGestione('questa installazione non ha una cartella di presentazioni configurata');
    try {
      if (azione === 'salva') deps.archivioAppunti.salva(dati, typeof dati.id === 'string' ? dati.id : undefined);
      else if (azione === 'elimina' && typeof dati.id === 'string') {
        if (!deps.archivioAppunti.elimina(dati.id)) throw new RifiutoGestione('questo incontro non esiste più');
        deps.liveRegistry.delete(dati.id);
      } else throw new RifiutoGestione('azione sconosciuta');
    } catch (err) {
      if (err instanceof RifiutoAppunti) throw new RifiutoGestione(err.message);
      throw err;
    }
  }

  return async (req, res, percorso) => {
    const metodo = req.method ?? 'GET';
    res.setHeader('cache-control', 'no-store');
    const no = (codice: number, message: string) => sendJson(res, codice, { ok: false, message });

    if (metodo === 'GET' && percorso === '/gestione') return sendHtml(res, 200, pagina, { 'x-robots-tag': 'noindex' });
    if (metodo === 'GET' && percorso.startsWith('/gestione/assets/')) {
      const nome = percorso.slice('/gestione/assets/'.length);
      if (!Object.hasOwn(risorse, nome)) return no(404, 'non trovato');
      res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': risorse[nome].tipo }));
      res.end(risorse[nome].corpo);
      return;
    }
    if (!percorso.startsWith('/gestione/api/')) return no(404, 'non trovato');
    const azione = percorso.slice('/gestione/api/'.length);

    let dati: Record<string, unknown> = {};
    if (metodo === 'POST') {
      if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
      if (azione === 'accesso' && !accessiPerIp.check(clientIpFrom(req)).allowed) return no(429, 'Troppi tentativi: riprova tra un minuto.');
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON');
      const conosciuto = chiaveValida(req.headers['x-admin-key']) || sessioni.has(parseCookies(req.headers.cookie)[COOKIE] ?? '');
      const letto = await readJsonBodyLimited(req, azione === 'appunti/salva' && conosciuto ? MAX_CORPO_APPUNTI : undefined);
      if (!letto.ok) return no(letto.reason === 'too-large' ? 413 : 400, 'richiesta non valida');
      dati = letto.body;
    } else if (metodo !== 'GET') return no(405, 'metodo non ammesso');

    if (metodo === 'POST' && azione === 'accesso') {
      if (!chiaveValida(dati.chiave)) return no(403, 'La chiave di amministrazione non è giusta.');
      if (sessioni.size >= MAX_SESSIONI) sessioni.delete(sessioni.keys().next().value!);
      const id = randomBytes(32).toString('base64url');
      const ora = Date.now();
      const csrf = randomBytes(32).toString('base64url');
      sessioni.set(id, { csrf, creata: ora, vista: ora });
      res.setHeader('set-cookie', cookie(req, id));
      return sendJson(res, 200, { ok: true, csrf, ...stato(req) });
    }

    if (!richieste.check(clientIpFrom(req)).allowed) return no(429, 'Troppe richieste: riprova tra poco.');
    const idSessione = parseCookies(req.headers.cookie)[COOKIE] ?? '';
    const sessione = sessioni.get(idSessione);
    const ora = Date.now();
    if (!chiaveValida(req.headers['x-admin-key'])) {
      if (!sessione || ora - sessione.vista > INATTIVITA_MS || ora - sessione.creata > DURATA_MASSIMA_MS) {
        sessioni.delete(idSessione);
        return no(401, 'Serve l’accesso di amministrazione.');
      }
      sessione.vista = ora;
      const csrf = req.headers['x-csrf-token'];
      if (metodo === 'POST' && (typeof csrf !== 'string' || !safeEqual(csrf, sessione.csrf))) return no(403, 'La pagina è scaduta: ricaricala e riprova.');
    }

    if (metodo === 'POST' && azione === 'uscita') {
      sessioni.delete(idSessione);
      res.setHeader('set-cookie', cookie(req, '', 0));
      return sendJson(res, 200, { ok: true });
    }
    const m = /^([^/]+)\/(avvia|chiudi|prova|link|revoca)$/.exec(azione);
    const appunti = /^appunti\/(salva|elimina)$/.exec(azione);
    if (metodo === 'POST' ? !m && !appunti : azione !== 'stato') return no(404, 'non trovato');
    try {
      if (m) esegui(req, decodeURIComponent(m[1]), m[2], dati);
      else if (appunti) eseguiAppunti(appunti[1], dati);
      return sendJson(res, 200, { ok: true, ...(sessione ? { csrf: sessione.csrf } : {}), ...stato(req) });
    } catch (err) {
      if (err instanceof InManutenzioneError) return rispondiInManutenzione(res);
      if (err instanceof RifiutoGestione) return no(400, err.message);
      if (err instanceof TooManySessionsError || err instanceof TroppeProveError) return no(503, 'troppe sale aperte: chiudine una');
      throw err;
    }
  };
}
