import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSignedLink } from '../src/links.ts';
import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { openLink, revokeLink } from '../src/service.ts';

const SECRET = 'test-secret-non-reale-solo-per-i-test';

function freshDeps() {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  return { dir, store, log, secret: SECRET };
}

test('apertura ok: link valido e non revocato restituisce 200 e registra "opened"', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-1',
    recipientId: 'cliente-esempio',
    issuedAt: new Date().toISOString(),
  });

  const result = openLink(token, deps);
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);

  const entries = deps.log.readAll();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].result, 'opened');
  assert.equal(entries[0].presentationId, 'pres-1');
  assert.equal(entries[0].recipientId, 'cliente-esempio');

  rmSync(deps.dir, { recursive: true, force: true });
});

test('revoca: dopo revokeLink lo stesso link è negato con 410', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-2',
    recipientId: 'destinatario-x',
    issuedAt: new Date().toISOString(),
  });

  // prima apertura: concessa
  const first = openLink(token, deps);
  assert.equal(first.status, 200);

  revokeLink('pres-2', 'destinatario-x', deps.store);

  // seconda apertura dello stesso link: negata, 410 Gone
  const second = openLink(token, deps);
  assert.equal(second.status, 410);
  assert.equal(second.body.ok, false);

  rmSync(deps.dir, { recursive: true, force: true });
});

test('apertura negata: firma manomessa restituisce 403, mai 200', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-3',
    recipientId: 'cliente-y',
    issuedAt: new Date().toISOString(),
  });
  const tampered = `${token.split('.')[0]}.firmaInventata`;

  const result = openLink(tampered, deps);
  assert.equal(result.status, 403);
  assert.equal(result.body.ok, false);

  rmSync(deps.dir, { recursive: true, force: true });
});

test('apertura negata: link firmato con secret diverso non è valido', () => {
  const deps = freshDeps();
  const token = createSignedLink('un-secret-diverso', {
    presentationId: 'pres-4',
    recipientId: 'cliente-z',
    issuedAt: new Date().toISOString(),
  });

  const result = openLink(token, deps);
  assert.equal(result.status, 403);

  rmSync(deps.dir, { recursive: true, force: true });
});

test('registro scritto: ogni tentativo (concesso o negato) aggiunge una riga, mai riscritta', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-5',
    recipientId: 'cliente-w',
    issuedAt: new Date().toISOString(),
  });

  openLink(token, deps); // opened
  openLink(`${token.split('.')[0]}.rotta`, deps); // denied
  revokeLink('pres-5', 'cliente-w', deps.store);
  openLink(token, deps); // revoked

  const entries = deps.log.readAll();
  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((e) => e.result),
    ['opened', 'denied', 'revoked'],
  );

  rmSync(deps.dir, { recursive: true, force: true });
});

test('link scaduto restituisce 404, non 200', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-6',
    recipientId: 'cliente-scaduto',
    issuedAt: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
    expiresAt: new Date(Date.now() - 1000 * 60).toISOString(), // scaduto 1 minuto fa
  });

  const result = openLink(token, deps);
  assert.equal(result.status, 404);

  rmSync(deps.dir, { recursive: true, force: true });
});
