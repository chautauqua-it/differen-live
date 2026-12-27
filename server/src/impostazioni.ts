// Impostazioni › Modelli: pagina e API, dietro la chiave di amministrazione.
//
// Dal browser la chiave si scrive una volta: in cambio arriva un cookie di
// sessione HttpOnly e SameSite=Strict, mai un token nell'indirizzo. Ogni
// modifica vuole anche il codice anti-CSRF e la stessa origine. Gli script
// possono usare direttamente l'intestazione X-Admin-Key, come altrove.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import { ModelloError } from '../../copione/src/modelli/rete.ts';
import { parseCookies, sendHtml, sendJson, withSecurity } from './httpServer.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';

export type Impostazioni = (req: IncomingMessage, res: ServerResponse, percorso: string) => Promise<void>;

const COOKIE = 'differen_live_impostazioni';
const INATTIVITA_MS = 30 * 60 * 1000;
const DURATA_MASSIMA_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONI = 50;

interface Sessione {
  csrf: string;
  creata: number;
  vista: number;
}

const risorsa = (nome: string): string => readFileSync(new URL(`./pannello/${nome}`, import.meta.url), 'utf8');

export function creaImpostazioni(modelli: GestoreModelli, adminKey: string): Impostazioni {
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'modelli.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('modelli.js') },
    'modelli.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('modelli.css') },
  };
  const pagina = risorsa('modelli.html');
  const sessioni = new Map<string, Sessione>();
  const accessiPerIp = new RateLimiter(5, 60_000);
  const richieste = new RateLimiter(120, 60_000);
  const prove = new RateLimiter(10, 60_000);
  let provaInCorso = false;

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
    `${COOKIE}=${valore}; Path=/impostazioni; HttpOnly; SameSite=Strict` +
    // Dietro il proxy HTTPS; in prova locale, su http, il cookie altrimenti non arriverebbe.
    (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') +
    (durata === undefined ? '' : `; Max-Age=${durata}`);

  /** Una pagina di un altro sito non può né scrivere qui né provare chiavi. */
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

  const chiaveValida = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && safeEqual(v, adminKey);

  return async (req, res, percorso) => {
    const metodo = req.method ?? 'GET';
    res.setHeader('cache-control', 'no-store');
    const no = (stato: number, message: string, extra: Record<string, unknown> = {}) => sendJson(res, stato, { ok: false, message, ...extra });

    if (metodo === 'GET') {
      if (percorso === '/impostazioni' || percorso === '/impostazioni/') {
        res.writeHead(303, withSecurity(NON_HTML_CSP, { location: '/impostazioni/modelli' }));
        res.end();
        return;
      }
      // La pagina è vuota finché l'API non riconosce chi la apre.
      if (percorso === '/impostazioni/modelli') {
        sendHtml(res, 200, pagina, { 'x-robots-tag': 'noindex' });
        return;
      }
      const nome = percorso.startsWith('/impostazioni/risorse/') ? percorso.slice('/impostazioni/risorse/'.length) : '';
      const r = Object.hasOwn(risorse, nome) ? risorse[nome] : undefined;
      if (r) {
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': r.tipo }));
        res.end(r.corpo);
        return;
      }
    }
    if (!percorso.startsWith('/impostazioni/api/')) return no(404, 'non trovato');

    const azione = percorso.slice('/impostazioni/api/'.length);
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
      if (!accessiPerIp.check(clientIpFrom(req)).allowed) {
        return no(429, 'Troppi tentativi: riprova tra un minuto.');
      }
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

    // Prima della chiave: anche i tentativi con X-Admin-Key hanno un limite.
    if (!richieste.check(clientIpFrom(req)).allowed) return no(429, 'Troppe richieste: riprova tra poco.');
    const conChiave = chiaveValida(req.headers['x-admin-key']);
    const accesso = conChiave ? undefined : sessioneDi(req);
    if (!conChiave && !accesso) return no(401, 'Serve l’accesso di amministrazione.');
    if (accesso && scrive) {
      const csrf = req.headers['x-csrf-token'];
      if (typeof csrf !== 'string' || !safeEqual(csrf, accesso.sessione.csrf)) return no(403, 'La pagina è scaduta: ricaricala e riprova.');
    }

    const stato = (extra: Record<string, unknown> = {}) =>
      sendJson(res, 200, { ok: true, ...extra, ...(accesso ? { csrf: accesso.sessione.csrf } : {}), stato: modelli.stato() });

    try {
      if (metodo === 'GET' && azione === 'stato') return stato();
      if (metodo === 'POST' && azione === 'uscita') {
        if (accesso) sessioni.delete(accesso.id);
        res.setHeader('set-cookie', cookie(req, '', 0));
        return sendJson(res, 200, { ok: true });
      }
      if (metodo === 'POST' && azione === 'scelte') {
        const dati = await corpo();
        if (!dati) return;
        modelli.scegli(dati);
        return stato();
      }
      if (metodo === 'POST' && azione === 'limiti') {
        const dati = await corpo();
        if (!dati) return;
        modelli.impostaLimiti(dati);
        return stato();
      }
      const m = /^collegamenti(?:\/([a-z0-9-]{1,40})(?:\/(chiave|prova))?)?$/.exec(azione);
      if (m) {
        const [, id, parte] = m;
        if (metodo === 'POST' && !parte) {
          const dati = await corpo();
          if (!dati) return;
          return stato({ id: await modelli.salva(id, dati) });
        }
        if (metodo === 'DELETE' && id && parte !== 'prova') {
          if (parte === 'chiave') modelli.eliminaChiave(id);
          else modelli.elimina(id);
          return stato();
        }
        if (metodo === 'POST' && id && parte === 'prova') {
          if (provaInCorso) return no(409, 'C’è già una prova in corso: aspetta che finisca.');
          if (!prove.check('').allowed) return no(429, 'Troppe prove di fila: riprova tra un minuto.');
          provaInCorso = true;
          const chiusa = new AbortController();
          res.on('close', () => chiusa.abort());
          try {
            return sendJson(res, 200, { ok: true, prova: await modelli.prova(id, chiusa.signal) });
          } finally {
            provaInCorso = false;
          }
        }
      }
    } catch (err) {
      if (err instanceof ModelloError) return no(400, err.message, { codice: err.codice });
      throw err;
    }
    return no(404, 'non trovato');
  };
}
