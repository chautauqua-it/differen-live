// Maintenance: the state in which nobody can open a room, so the service can
// be stopped, replaced and tried without interrupting anyone.
//
//   GET  /gestione/api/manutenzione                       state, open rooms, requests in progress
//   POST /gestione/api/manutenzione {"azione":"entra"}    only if no room is open; repeating it renews the time
//   POST /gestione/api/manutenzione {"azione":"esci"}
//
// Rooms are created only by avviaLive and avviaProva (httpServer.ts), which are
// synchronous and call `ammetti` themselves: a request whose body arrives
// slowly is judged when it opens the room, not when it was accepted. In the
// same way `entra` looks at the rooms and closes the door in one step.
//
// It always ends by itself after DURATA_MANUTENZIONE_MS: an updater that dies
// halfway cannot leave the service closed for good.

import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { sendJson, withSecurity } from './httpServer.ts';
import type { LiveRegistry } from './live.ts';
import type { SalaProvaRegistry } from './salaProva.ts';
import { NON_HTML_CSP, readJsonBodyLimited, safeEqual } from './security.ts';

export const DURATA_MANUTENZIONE_MS = 15 * 60 * 1000;
export const MESSAGGIO_MANUTENZIONE = 'Aggiornamento in corso, riprova tra poco.';
/** Carries the pass that lets the updater, and nobody else, open a room to try the new version. */
export const INTESTAZIONE_PROVA = 'x-prova-manutenzione';

const PERCORSO = '/gestione/api/manutenzione';
/** Pairing a screen or a pair of glasses. The regia routes need an open room, so they are already closed. */
const COLLEGAMENTI = /^\/(schermo\/api\/(entra|collega)|lenti\/api\/(entra|v1\/codice))$/;
/** Event streams stay open for hours: they are not work to wait for. */
const FLUSSI = /\/(eventi|regia)$/;

export class InManutenzioneError extends Error {}

export class Manutenzione {
  private pass = '';
  private fine = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly live: LiveRegistry;
  private readonly prove: SalaProvaRegistry | undefined;

  constructor(live: LiveRegistry, prove?: SalaProvaRegistry) {
    this.live = live;
    this.prove = prove;
  }

  get attiva(): boolean {
    return this.pass !== '';
  }

  get restaMs(): number {
    return this.attiva ? Math.max(0, Math.round(this.fine - performance.now())) : 0;
  }

  /** Ids of the rooms that a stop would interrupt, rehearsals included. */
  sale(): string[] {
    return [...new Set([...this.live.aperte(), ...(this.prove?.aperte() ?? [])])];
  }

  /** The pass, or undefined if a room is open. While active, the open rooms are the updater's own. */
  entra(durataMs = DURATA_MANUTENZIONE_MS): string | undefined {
    if (!this.attiva) {
      if (this.sale().length > 0) return undefined;
      this.pass = randomBytes(32).toString('base64url');
    }
    clearTimeout(this.timer);
    this.fine = performance.now() + durataMs;
    this.timer = setTimeout(() => this.esci(), durataMs).unref();
    return this.pass;
  }

  /** Rooms opened with the pass end here: from now on every open room is a real one. */
  esci(): void {
    if (!this.attiva) return;
    clearTimeout(this.timer);
    this.live.chiudiTutte();
    this.prove?.chiudiTutte();
    this.pass = '';
  }

  passa(req: IncomingMessage): boolean {
    const dato = req.headers[INTESTAZIONE_PROVA];
    return !this.attiva || (typeof dato === 'string' && safeEqual(dato, this.pass));
  }

  /** To be called in the same synchronous step that opens the room. */
  ammetti(req: IncomingMessage): void {
    if (!this.passa(req)) throw new InManutenzioneError(MESSAGGIO_MANUTENZIONE);
  }
}

/**
 * Starts closed if `file` was touched less than DURATA_MANUTENZIONE_MS ago. The
 * age counts from the file, not from the start: a service that keeps restarting
 * still opens on time. In /run the file does not survive a reboot either.
 */
export function manutenzioneAllAvvio(m: Manutenzione, file: string | undefined, ora = Date.now()): void {
  if (!file) return;
  let resta = DURATA_MANUTENZIONE_MS;
  try {
    const eta = ora - statSync(file).mtimeMs;
    // A date in the future would never expire.
    if (eta < -60_000) return;
    resta -= Math.max(0, eta);
  } catch (err) {
    // Unreadable is not absent: stay closed, for the usual time.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
  }
  if (resta > 0) m.entra(resta);
}

export function rispondiInManutenzione(res: ServerResponse): void {
  res.writeHead(503, withSecurity(NON_HTML_CSP, { 'content-type': 'application/json', 'retry-after': '30' }));
  res.end(JSON.stringify({ ok: false, message: MESSAGGIO_MANUTENZIONE }));
}

/**
 * True only for a program on this machine talking to the service directly.
 * Through nginx the connection is local too, but the example vhost always adds
 * these headers and the public name, and a client cannot make it leave them out.
 */
export function richiestaDiretta(req: IncomingMessage): boolean {
  if (!/^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(req.socket.remoteAddress ?? '')) return false;
  if (['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'forwarded', 'via'].some((h) => req.headers[h] !== undefined)) return false;
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
}

/** True if the request ends here. */
export function creaManutenzioneApi(m: Manutenzione, adminKey: string): (req: IncomingMessage, res: ServerResponse, url: URL) => boolean {
  let inCorso = 0;

  async function comando(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const no = (stato: number, message: string) => sendJson(res, stato, { ok: false, message });
    res.setHeader('cache-control', 'no-store');
    if (!richiestaDiretta(req)) return no(404, 'non trovato');
    const chiave = req.headers['x-admin-key'];
    // Only the key: a management session in a browser is not enough here.
    if (typeof chiave !== 'string' || !safeEqual(chiave, adminKey)) return no(401, 'Serve l’accesso di amministrazione.');
    const stato = () => ({ attiva: m.attiva, restaSecondi: Math.ceil(m.restaMs / 1000), sale: m.sale(), inCorso });
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...stato() });
    if (req.method !== 'POST') return no(405, 'metodo non ammesso');
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON');
    const letto = await readJsonBodyLimited(req);
    if (!letto.ok) return no(400, 'richiesta non valida');
    if (letto.body.azione === 'entra') {
      const prova = m.entra();
      return prova ? sendJson(res, 200, { ok: true, prova, ...stato() }) : sendJson(res, 409, { ok: false, message: 'c’è una sala aperta', ...stato() });
    }
    if (letto.body.azione !== 'esci') return no(400, 'azione sconosciuta');
    m.esci();
    sendJson(res, 200, { ok: true, ...stato() });
  }

  return (req, res, url) => {
    if (url.pathname === PERCORSO) {
      comando(req, res).catch((err) => {
        console.error('[differen-live] errore interno (manutenzione):', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, message: 'errore interno' });
      });
      return true;
    }
    if (!FLUSSI.test(url.pathname)) {
      inCorso += 1;
      res.once('close', () => { inCorso -= 1; });
    }
    if (req.method !== 'POST' || !COLLEGAMENTI.test(url.pathname) || m.passa(req)) return false;
    rispondiInManutenzione(res);
    return true;
  };
}
