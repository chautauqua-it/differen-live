// Link firmati HMAC per un destinatario di una presentazione.
// Nessun segreto in questo file: il secret HMAC è un parametro, mai un
// valore hard-coded (vedi README server, vincolo "nessun segreto nel repo").

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface LinkPayload {
  presentationId: string;
  recipientId: string;
  /** Nome mostrato nel marchio del PDF; se assente si usa recipientId. */
  recipientName?: string;
  issuedAt: string; // ISO 8601
  expiresAt?: string; // ISO 8601, opzionale
}

function base64url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

function sign(payloadB64: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

/** Crea un token firmato: <payload-base64url>.<firma-base64url>. */
export function createSignedLink(secret: string, payload: LinkPayload): string {
  const payloadB64 = base64url(JSON.stringify(payload));
  const signature = sign(payloadB64, secret);
  return `${payloadB64}.${signature}`;
}

export type VerifyResult =
  | { ok: true; payload: LinkPayload }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

/** Verifica un token: firma valida e non scaduto. Non controlla la revoca. */
export function verifySignedLink(secret: string, token: string): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [payloadB64, signature] = parts;

  const expected = sign(payloadB64, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, reason: 'bad-signature' };
  }

  let payload: LinkPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  // Una scadenza illeggibile vale come scaduta, non come assente.
  if (payload.expiresAt && !(Date.parse(payload.expiresAt) >= Date.now())) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, payload };
}
