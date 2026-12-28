// Primitive di sicurezza per l'esposizione pubblica del canale Live
// (vedi THREAT-MODEL.md). Zero dipendenze: solo node:crypto/node:http.
// Ogni funzione qui è pensata per essere testata in isolamento.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';

export const MIN_HMAC_SECRET_BYTES = 32;
export const MIN_ADMIN_KEY_BYTES = 16;

export const DEFAULT_REGIA_TOKEN_TTL_MS = 8 * 60 * 60 * 1000; // 8 ore
export const MAX_SESSIONS = 100;
export const MAX_POLL_OPTIONS = 10;
export const MAX_QUESTION_LENGTH = 300;
export const MAX_OPTION_LENGTH = 120;
export const MAX_VOTERS_PER_POLL = 20000;
// Una sala intera esce da un solo indirizzo Wi-Fi: i limiti per IP si misurano su 400 persone, quelli stretti sono per persona.
export const MAX_PERSONE_PER_IP = 400;
/** Voti per sondaggio accettati da un IP oltre a quelli dei telefoni collegati. */
export const VOTI_SENZA_COLLEGAMENTO = 10;
export const FINESTRA_NUOVE_PERSONE_MS = 10 * 60 * 1000;
/** Spettatori collegati insieme (SSE), in tutto il processo: circa 40 KB l'uno. */
export const MAX_SPETTATORI = 1500;
// Domande del pubblico e slide preparate dal vivo.
export const MAX_DOMANDA_LENGTH = 200;
export const MAX_DOMANDE_PER_PERSONA = 5;
export const MAX_DOMANDE_IN_ATTESA = 200;
export const MAX_DOMANDE_PUBBLICHE = 50;
export const MAX_PREPARAZIONI_INSIEME = 4; // in tutto il processo
export const MAX_SLIDE_DAL_VIVO = 50;
export const DEFAULT_PREPARAZIONE_TIMEOUT_MS = 45_000;
export const MAX_JSON_BODY_BYTES = 16 * 1024; // 16 KB: basta e avanza per comandi/voti
// Sala di prova: presenter-only, un token di regia proprio (mai quello del Live).
export const DEFAULT_PROVA_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 ore: una prova è una sessione di lavoro breve
export const MAX_PROVA_SESSIONS = 50;
export const DEFAULT_PROVA_TIMEOUT_MS = 60_000; // decidere un'interruzione può richiedere due stesure
export const DEFAULT_PROVA_REAZIONE_TIMEOUT_MS = 40_000;
export const MAX_PROVA_ROUND_INSIEME = 4; // in tutto il processo, come le domande dal vivo

export class ConfigError extends Error {}

/**
 * Carica il segreto HMAC da env: rifiuta l'avvio (non un default silenzioso)
 * se manca o è più corto di 32 byte. Byte, non caratteri: un emoji o un
 * accento non devono far sembrare "lungo" un segreto debole.
 */
export function requireHmacSecret(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DIFFEREN_LIVE_HMAC_SECRET;
  if (!value) {
    throw new ConfigError(
      'DIFFEREN_LIVE_HMAC_SECRET mancante: impostare un segreto di almeno 32 byte prima di avviare il servizio.',
    );
  }
  if (Buffer.byteLength(value, 'utf8') < MIN_HMAC_SECRET_BYTES) {
    throw new ConfigError(`DIFFEREN_LIVE_HMAC_SECRET troppo corto: servono almeno ${MIN_HMAC_SECRET_BYTES} byte.`);
  }
  return value;
}

/** Stessa logica del segreto HMAC, per la chiave che protegge le operazioni di amministrazione. */
export function requireAdminKey(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.DIFFEREN_LIVE_ADMIN_KEY;
  if (!value) {
    throw new ConfigError(
      'DIFFEREN_LIVE_ADMIN_KEY mancante: impostare una chiave di amministrazione di almeno 16 byte prima di avviare il servizio.',
    );
  }
  if (Buffer.byteLength(value, 'utf8') < MIN_ADMIN_KEY_BYTES) {
    throw new ConfigError(`DIFFEREN_LIVE_ADMIN_KEY troppo corta: servono almeno ${MIN_ADMIN_KEY_BYTES} byte.`);
  }
  return value;
}

/** Confronto a tempo costante per chiavi/token ricevuti da un chiamante esterno. */
export function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

// --- Identità anonima di chi vota ------------------------------------------

const firmaElettore = (segreto: string, id: string): string => createHmac('sha256', segreto).update(`elettore:${id}`).digest('base64url');

/** Valore del cookie: l'id con la firma del servizio, così chi se ne inventa uno conta come persona nuova. */
export function cookieElettore(segreto: string, id: string): string {
  return `${id}.${firmaElettore(segreto, id)}`;
}

/** Id di un cookie emesso da questo servizio; undefined se manca o non è firmato. */
export function elettoreDaCookie(segreto: string, valore: string | undefined): string | undefined {
  const m = /^([\w-]{1,64})\.([\w-]{43})$/.exec(valore ?? '');
  return m && safeEqual(m[2], firmaElettore(segreto, m[1])) ? m[1] : undefined;
}

// --- Limite di frequenza per IP (in memoria) ------------------------------

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs?: number;
}

/** Oltre questo numero di chiavi si eliminano quelle scadute, al massimo una volta per finestra. */
const RATE_LIMITER_SWEEP_SIZE = 10_000;
/** Tetto alla memoria: oltre, esce la chiave più vecchia. */
export const RATE_LIMITER_MAX_KEYS = 50_000;

/** Limitatore a finestra fissa, per chiave (tipicamente l'IP). Zero dipendenze, in memoria. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();
  private readonly maxHits: number;
  private readonly windowMs: number;
  private lastSweep = -Infinity;

  constructor(maxHits: number, windowMs: number) {
    this.maxHits = maxHits;
    this.windowMs = windowMs;
  }

  check(key: string, now: number = Date.now()): RateLimitResult {
    if (this.hits.size >= RATE_LIMITER_SWEEP_SIZE && now - this.lastSweep >= this.windowMs) {
      this.lastSweep = now;
      this.sweep(now);
    }
    const entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      if (!entry && this.hits.size >= RATE_LIMITER_MAX_KEYS) this.hits.delete(this.hits.keys().next().value!);
      this.hits.set(key, { count: 1, windowStart: now });
      return { allowed: true };
    }
    if (entry.count >= this.maxHits) {
      return { allowed: false, retryAfterMs: Math.max(0, this.windowMs - (now - entry.windowStart)) };
    }
    entry.count += 1;
    return { allowed: true };
  }

  /** Rimuove le chiavi con finestra scaduta, perché la Map non cresca all'infinito. */
  sweep(now: number = Date.now()): void {
    for (const [key, entry] of this.hits) {
      if (now - entry.windowStart >= this.windowMs) this.hits.delete(key);
    }
  }

  get size(): number {
    return this.hits.size;
  }
}

/** Connessioni aperte insieme, in tutto e per chiave. */
export class ConnectionLimiter {
  private readonly perKey = new Map<string, { open: number; peak: number }>();
  private total = 0;
  private readonly maxTotal: number;
  private readonly maxPerKey: number;

  constructor(maxTotal: number, maxPerKey: number) {
    this.maxTotal = maxTotal;
    this.maxPerKey = maxPerKey;
  }

  /** La funzione che libera il posto, o undefined se non ce n'è. */
  acquire(key: string): (() => void) | undefined {
    const n = this.perKey.get(key) ?? { open: 0, peak: 0 };
    if (this.total >= this.maxTotal || n.open >= this.maxPerKey) return undefined;
    this.total += 1;
    n.open += 1;
    n.peak = Math.max(n.peak, n.open);
    this.perKey.set(key, n);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      n.open -= 1;
      if (n.open === 0) this.perKey.delete(key);
    };
  }

  /** Il massimo di connessioni insieme da quando questa chiave ne ha almeno una: chi perde la rete un attimo conta ancora. */
  peak(key: string): number {
    return this.perKey.get(key)?.peak ?? 0;
  }
}

// --- Corpo delle richieste con limite di dimensione -----------------------

export type ReadJsonBodyResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; reason: 'too-large' | 'invalid-json' };

/**
 * Legge il corpo JSON di una richiesta con un tetto massimo di byte: oltre
 * quel limite interrompe subito (niente buffer illimitato in memoria).
 */
export function readJsonBodyLimited(
  req: IncomingMessage,
  limitBytes: number = MAX_JSON_BODY_BYTES,
): Promise<ReadJsonBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (result: ReadJsonBodyResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        // Non chiudiamo il socket (req.destroy() romperebbe anche la risposta,
        // che condivide la stessa connessione): rispondiamo subito e lasciamo
        // defluire in sordina i byte residui, ignorati dal guard 'settled'.
        finish({ ok: false, reason: 'too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      if (chunks.length === 0) {
        finish({ ok: true, body: {} });
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        finish({ ok: true, body: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {} });
      } catch {
        finish({ ok: false, reason: 'invalid-json' });
      }
    });
    req.on('error', () => finish({ ok: false, reason: 'invalid-json' }));
  });
}

// --- Intestazioni di sicurezza ---------------------------------------------

/** CSP per le pagine HTML del canale Live: niente inline, JS/CSS solo da file propri. */
export const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** CSP minima per risposte non-HTML (asset, JSON, SVG): non eseguono comunque nulla. */
export const NON_HTML_CSP = "default-src 'none'; frame-ancestors 'none'";

/** Il permesso di usare microfono e cattura dello schermo: solo la vista relatore, e solo ciò che le serve. */
export function permessi(p: { microfono?: boolean; cattura?: boolean } = {}): string {
  return `microphone=(${p.microfono ? 'self' : ''}), camera=(), geolocation=(), display-capture=(${p.cattura ? 'self' : ''})`;
}

/** Nessun'altra pagina può chiederli. */
export const SENZA_PERMESSI = permessi();

export function securityHeaders(contentSecurityPolicy: string): Record<string, string> {
  return {
    'content-security-policy': contentSecurityPolicy,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'permissions-policy': SENZA_PERMESSI,
  };
}

/** Messaggio generico per le risposte di errore: mai lo stack o il messaggio grezzo dell'eccezione. */
export function genericErrorBody(): { ok: false; message: string } {
  return { ok: false, message: 'errore interno' };
}

/**
 * IP del chiamante da usare come chiave del limitatore di frequenza. Dietro
 * nginx si legge l'ULTIMO valore di X-Forwarded-For: è quello aggiunto da
 * nginx (`$proxy_add_x_forwarded_for` accoda l'IP vero). I valori prima li
 * scrive il client, che cambiandoli a ogni richiesta aggirerebbe il limite.
 * Di un IPv6 conta la rete /64: chi ne ha una dispone di tutti i suoi indirizzi.
 */
export function clientIpFrom(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return ipKey(forwarded.split(',').at(-1)!.trim());
  }
  return ipKey(req.socket.remoteAddress ?? 'sconosciuto');
}

function ipKey(ip: string): string {
  if (!isIPv6(ip) || ip.includes('%')) return ip;
  const host = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const v4 = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(host);
  if (v4) return v4.slice(1).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.');
  const [head, tail] = host.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  return `${groups.slice(0, 4).join(':')}::/64`;
}
