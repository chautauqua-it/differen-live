// Test del PDF marchiato: scaricamento via HTTP, marchi visibile e
// invisibile nel testo del PDF, registro append-only con type 'pdf',
// verifica del codice copia (funzione + endpoint di sola lettura).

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
import { downloadMarkedPdf, lookupCopyCode } from '../src/service.ts';
import { createHttpServer } from '../src/httpServer.ts';

const SECRET = 'test-secret-pdf-non-reale';
const ADMIN_KEY = 'test-admin-key-pdf-non-reale';

const SAMPLE_MARKDOWN = `# Presentazione di prova

Testo della prima slide.

<!-- Nota per il relatore: respirare. -->

---

## Seconda slide

- punto uno
- punto due

\`\`\`svg
<svg viewBox="0 0 10 10">
<!-- questo commento è dentro un fence: non è una nota -->
---
</svg>
\`\`\`
`;

function freshDeps() {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-pdf-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'pres-pdf-1': SAMPLE_MARKDOWN });
  const liveRegistry = new LiveRegistry();
  return { dir, store, log, presentations, liveRegistry, secret: SECRET, adminKey: ADMIN_KEY };
}

function pdfToLatin1(pdf: Buffer): string {
  return pdf.toString('latin1');
}

test('PDF: link valido scarica un PDF che contiene il nome del destinatario e il codice copia', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-pdf-1',
    recipientId: 'cliente-pdf',
    recipientName: 'Cliente Demo',
    issuedAt: new Date().toISOString(),
  });

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error('unreachable');

  const text = pdfToLatin1(result.pdf);
  assert.ok(text.startsWith('%PDF-1.4'), 'deve essere un PDF valido (header)');
  assert.ok(text.includes('%%EOF'), 'deve avere un trailer EOF');
  assert.ok(text.includes('Cliente Demo'), 'il marchio visibile deve contenere il nome del destinatario');
  assert.ok(text.includes(result.copyCode), 'il codice copia completo deve comparire nel PDF (testo invisibile + metadati)');
  assert.ok(text.includes('/DifferenLiveCopyCode'), 'il codice copia deve essere anche nei metadati /Info');
  assert.ok(text.includes('Presentazione di prova'), 'il titolo della prima slide deve comparire');
  assert.ok(text.includes('Testo della prima slide'), 'il testo della prima slide deve comparire');
  assert.ok(text.includes('Seconda slide'), 'il titolo della seconda slide deve comparire');
  assert.ok(!text.includes('Nota per il relatore'), 'le note del relatore non devono comparire nel PDF del destinatario');

  rmSync(deps.dir, { recursive: true, force: true });
});

test('PDF: ogni scaricamento viene registrato nel registro append-only con type "pdf"', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-pdf-1',
    recipientId: 'cliente-reg',
    issuedAt: new Date().toISOString(),
  });

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error('unreachable');

  const entries = deps.log.readAll();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, 'pdf');
  assert.equal(entries[0].result, 'opened');
  assert.equal(entries[0].recipientId, 'cliente-reg');
  assert.equal(entries[0].copyCode, result.copyCode);

  rmSync(deps.dir, { recursive: true, force: true });
});

test('PDF: dopo la revoca lo scaricamento risponde 410, come la vista', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-pdf-1',
    recipientId: 'cliente-revocato',
    issuedAt: new Date().toISOString(),
  });

  deps.store.revoke('pres-pdf-1', 'cliente-revocato');

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 410);

  const entries = deps.log.readAll();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].type, 'pdf');
  assert.equal(entries[0].result, 'revoked');

  rmSync(deps.dir, { recursive: true, force: true });
});

test('PDF: presentazione sconosciuta risponde 404 senza generare un PDF', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-non-esiste',
    recipientId: 'cliente-x',
    issuedAt: new Date().toISOString(),
  });

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 404);

  rmSync(deps.dir, { recursive: true, force: true });
});

test('verifica codice copia: dal codice completo si risale a destinatario e ora', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-pdf-1',
    recipientId: 'cliente-verifica',
    issuedAt: new Date().toISOString(),
  });

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error('unreachable');

  const found = lookupCopyCode(result.copyCode, deps.log);
  assert.ok(found);
  assert.equal(found?.recipientId, 'cliente-verifica');
  assert.equal(found?.presentationId, 'pres-pdf-1');
  assert.equal(typeof found?.at, 'string');

  rmSync(deps.dir, { recursive: true, force: true });
});

test('verifica codice copia: anche il codice breve (visibile sul marchio) trova il destinatario', () => {
  const deps = freshDeps();
  const token = createSignedLink(deps.secret, {
    presentationId: 'pres-pdf-1',
    recipientId: 'cliente-breve',
    issuedAt: new Date().toISOString(),
  });

  const result = downloadMarkedPdf(token, deps);
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error('unreachable');

  const shortCode = result.copyCode.slice(0, 8).toUpperCase();
  const found = lookupCopyCode(shortCode, deps.log);
  assert.equal(found?.recipientId, 'cliente-breve');

  rmSync(deps.dir, { recursive: true, force: true });
});

test('verifica codice copia: codice sconosciuto non trova nulla', () => {
  const deps = freshDeps();
  const found = lookupCopyCode('codice-che-non-esiste', deps.log);
  assert.equal(found, undefined);
  rmSync(deps.dir, { recursive: true, force: true });
});

// --- Integrazione HTTP reale --------------------------------------------

async function withServer(
  fn: (baseUrl: string, deps: ReturnType<typeof freshDeps>) => Promise<void>,
) {
  const deps = freshDeps();
  const server = createHttpServer(deps);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl, deps);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(deps.dir, { recursive: true, force: true });
  }
}

test('HTTP: GET /p/<link>/pdf scarica il PDF con content-type application/pdf', async () => {
  await withServer(async (baseUrl, deps) => {
    const token = createSignedLink(deps.secret, {
      presentationId: 'pres-pdf-1',
      recipientId: 'cliente-http-pdf',
      recipientName: 'Cliente HTTP',
      issuedAt: new Date().toISOString(),
    });

    const res = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}/pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await res.arrayBuffer());
    const text = bytes.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4'));
    assert.ok(text.includes('Cliente HTTP'));
  });
});

test('HTTP: dopo la revoca GET /p/<link>/pdf risponde 410', async () => {
  await withServer(async (baseUrl, deps) => {
    const token = createSignedLink(deps.secret, {
      presentationId: 'pres-pdf-1',
      recipientId: 'cliente-http-revocato',
      issuedAt: new Date().toISOString(),
    });

    deps.store.revoke('pres-pdf-1', 'cliente-http-revocato');

    const res = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}/pdf`);
    assert.equal(res.status, 410);
  });
});

test('HTTP: GET /verifica-copia/<codice> restituisce destinatario e ora dopo uno scaricamento reale', async () => {
  await withServer(async (baseUrl, deps) => {
    const token = createSignedLink(deps.secret, {
      presentationId: 'pres-pdf-1',
      recipientId: 'cliente-http-verifica',
      issuedAt: new Date().toISOString(),
    });

    const pdfRes = await fetch(`${baseUrl}/p/${encodeURIComponent(token)}/pdf`);
    assert.equal(pdfRes.status, 200);
    await pdfRes.arrayBuffer();

    const entries = deps.log.readAll();
    const copyCode = entries.find((e) => e.type === 'pdf' && e.result === 'opened')?.copyCode;
    assert.ok(copyCode);

    const verifyRes = await fetch(`${baseUrl}/verifica-copia/${copyCode}`, { headers: { 'x-admin-key': ADMIN_KEY } });
    assert.equal(verifyRes.status, 200);
    const body = await verifyRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.recipientId, 'cliente-http-verifica');
    assert.equal(typeof body.at, 'string');
  });
});

test('HTTP: GET /verifica-copia/<codice> senza chiave admin risponde 403, mai il dato del destinatario', async () => {
  await withServer(async (baseUrl) => {
    const senzaChiave = await fetch(`${baseUrl}/verifica-copia/qualunque-codice`);
    assert.equal(senzaChiave.status, 403);
    const body = await senzaChiave.json();
    assert.equal('recipientId' in body, false, 'senza chiave admin non deve trapelare alcun dato personale');

    const chiaveSbagliata = await fetch(`${baseUrl}/verifica-copia/qualunque-codice`, {
      headers: { 'x-admin-key': 'chiave-sbagliata' },
    });
    assert.equal(chiaveSbagliata.status, 403);
  });
});

test('HTTP: GET /verifica-copia/<codice> risponde 404 per un codice inesistente', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/verifica-copia/non-esiste-questo-codice`, { headers: { 'x-admin-key': ADMIN_KEY } });
    assert.equal(res.status, 404);
  });
});
