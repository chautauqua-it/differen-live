// Test di integrazione reale: avvia il server HTTP su una porta effimera
// (port 0) e fa richieste vere con fetch, senza mock del trasporto.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { createSignedLink } from '../src/links.ts';
import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { LiveRegistry } from '../src/live.ts';
import { createHttpServer } from '../src/httpServer.ts';

const SECRET = 'test-secret-http-non-reale';
const ADMIN_KEY = 'test-admin-key-http-non-reale';

async function withServer(fn: (baseUrl: string, deps: { store: RevocationStore; log: AccessLog }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-http-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource();
  const liveRegistry = new LiveRegistry();
  const server = createHttpServer({ secret: SECRET, store, log, presentations, liveRegistry, adminKey: ADMIN_KEY });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn(baseUrl, { store, log });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

test('HTTP: apertura reale di un link valido risponde 200', async () => {
  await withServer(async (baseUrl) => {
    const token = createSignedLink(SECRET, {
      presentationId: 'pres-http-1',
      recipientId: 'cliente-http',
      issuedAt: new Date().toISOString(),
    });
    const res = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
  });
});

test('HTTP: dopo la revoca lo stesso link risponde 410', async () => {
  await withServer(async (baseUrl, deps) => {
    const token = createSignedLink(SECRET, {
      presentationId: 'pres-http-2',
      recipientId: 'cliente-http-2',
      issuedAt: new Date().toISOString(),
    });

    const first = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}`);
    assert.equal(first.status, 200);

    deps.store.revoke('pres-http-2', 'cliente-http-2');

    const second = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}`);
    assert.equal(second.status, 410);
    const body = await second.json();
    assert.equal(body.ok, false);
  });
});

test('HTTP: link non firmato correttamente risponde 403', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/p/${encodeURIComponent('cGF5bG9hZA.firmaFalsa')}`);
    assert.equal(res.status, 403);
  });
});

test('HTTP: percorso sconosciuto risponde 404', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/qualcos-altro`);
    assert.equal(res.status, 404);
  });
});
