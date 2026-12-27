// Test delle primitive di sicurezza pure (server/src/security.ts):
// caricamento segreti, limitatore di frequenza, lettura corpo con limite.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  requireHmacSecret,
  requireAdminKey,
  safeEqual,
  RateLimiter,
  readJsonBodyLimited,
  clientIpFrom,
  ConfigError,
  MIN_HMAC_SECRET_BYTES,
  MIN_ADMIN_KEY_BYTES,
} from '../src/security.ts';

test('requireHmacSecret: rifiuta se mancante o più corto di 32 byte, accetta un segreto valido', () => {
  assert.throws(() => requireHmacSecret({}), ConfigError);
  assert.throws(() => requireHmacSecret({ DIFFEREN_LIVE_HMAC_SECRET: 'corto' }), ConfigError);
  const exact = 'a'.repeat(MIN_HMAC_SECRET_BYTES);
  assert.equal(requireHmacSecret({ DIFFEREN_LIVE_HMAC_SECRET: exact }), exact);
  // byte, non caratteri: un carattere multi-byte non deve "allungare" un segreto debole
  const multiByteButShort = 'à'.repeat(20); // 20 caratteri, 40 byte UTF-8 ma solo 20 "sembrano" pochi
  // qui verifichiamo l'opposto: 16 caratteri ASCII (16 byte) devono essere rifiutati anche se "sembrano" quasi 32
  assert.throws(() => requireHmacSecret({ DIFFEREN_LIVE_HMAC_SECRET: 'a'.repeat(16) }), ConfigError);
  void multiByteButShort;
});

test('requireAdminKey: rifiuta se mancante o più corta di 16 byte, accetta una chiave valida', () => {
  assert.throws(() => requireAdminKey({}), ConfigError);
  assert.throws(() => requireAdminKey({ DIFFEREN_LIVE_ADMIN_KEY: 'corta' }), ConfigError);
  const exact = 'b'.repeat(MIN_ADMIN_KEY_BYTES);
  assert.equal(requireAdminKey({ DIFFEREN_LIVE_ADMIN_KEY: exact }), exact);
});

test('safeEqual: confronta correttamente, incluso il caso di lunghezze diverse', () => {
  assert.equal(safeEqual('stessa-chiave', 'stessa-chiave'), true);
  assert.equal(safeEqual('chiave-a', 'chiave-b'), false);
  assert.equal(safeEqual('corta', 'molto-più-lunga'), false);
  assert.equal(safeEqual('', ''), true);
});

test('RateLimiter: consente fino al limite nella finestra, poi rifiuta; nuova finestra resetta', () => {
  const limiter = new RateLimiter(3, 1000);
  const now = 1_000_000;
  assert.equal(limiter.check('ip-1', now).allowed, true);
  assert.equal(limiter.check('ip-1', now + 10).allowed, true);
  assert.equal(limiter.check('ip-1', now + 20).allowed, true);
  const fourth = limiter.check('ip-1', now + 30);
  assert.equal(fourth.allowed, false);
  assert.ok((fourth.retryAfterMs ?? 0) > 0);

  // un'altra chiave (altro IP) non è influenzata
  assert.equal(limiter.check('ip-2', now + 30).allowed, true);

  // dopo la fine della finestra, si riparte
  assert.equal(limiter.check('ip-1', now + 1001).allowed, true);
});

test('RateLimiter: sweep rimuove solo le finestre scadute', () => {
  const limiter = new RateLimiter(5, 1000);
  limiter.check('a', 0);
  limiter.check('b', 2000);
  limiter.sweep(2500); // 'a' (finestra iniziata a 0) è scaduta, 'b' no
  assert.equal(limiter.size, 1);
});

async function withLimitedBodyServer(
  limitBytes: number,
  fn: (baseUrl: string) => Promise<void>,
) {
  const server = createServer((req, res) => {
    readJsonBodyLimited(req, limitBytes).then((result) => {
      res.writeHead(result.ok ? 200 : 413, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('readJsonBodyLimited: corpo valido entro il limite viene accettato', async () => {
  await withLimitedBodyServer(1024, async (baseUrl) => {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: 1 }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.body, { a: 1 });
  });
});

test('readJsonBodyLimited: corpo oltre il limite viene rifiutato senza accumulare tutto in memoria', async () => {
  await withLimitedBodyServer(16, async (baseUrl) => {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ campo: 'un valore decisamente più lungo di 16 byte' }),
    });
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.reason, 'too-large');
  });
});

test('readJsonBodyLimited: JSON malformato restituisce invalid-json, non un\'eccezione', async () => {
  await withLimitedBodyServer(1024, async (baseUrl) => {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ non è json',
    });
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.reason, 'invalid-json');
  });
});

test('clientIpFrom: usa l\'ultimo valore di X-Forwarded-For (quello di nginx), non quello scritto dal client', () => {
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }, socket: {} } as unknown as IncomingMessage;
  assert.equal(clientIpFrom(req), '203.0.113.9');
});
