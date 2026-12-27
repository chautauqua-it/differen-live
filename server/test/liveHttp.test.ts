// Integrazione reale del canale Live via HTTP: avvia il server su una
// porta effimera, apre uno stream SSE vero e manda comandi con fetch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { LiveRegistry } from '../src/live.ts';
import { createHttpServer } from '../src/httpServer.ts';

const ADMIN_KEY = 'test-admin-key-live-http-non-reale';

const SAMPLE_MARKDOWN = `# Slide uno

Testo uno.

<!-- Nota riservata alla regia, slide uno. -->

---

## Slide due

Testo due.
`;

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-liveHttp-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'pres-live-http': SAMPLE_MARKDOWN });
  const liveRegistry = new LiveRegistry();
  const server = createHttpServer({ secret: 'irrilevante-qui', store, log, presentations, liveRegistry, adminKey: ADMIN_KEY });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Legge un singolo evento `data: {...}\n\n` da uno stream SSE e lo ritorna già parsato. */
async function readOneSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  while (!buffer.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('stream SSE chiuso prima di un evento completo');
    buffer += decoder.decode(value, { stream: true });
  }
  const eventBlock = buffer.slice(0, buffer.indexOf('\n\n'));
  const dataLine = eventBlock
    .split('\n')
    .find((l) => l.startsWith('data: '));
  if (!dataLine) throw new Error(`evento SSE senza riga data: ${eventBlock}`);
  return JSON.parse(dataLine.slice('data: '.length));
}

async function createSession(baseUrl: string, presentationId: string): Promise<{ regiaToken: string }> {
  const res = await fetch(`${baseUrl}/live/${presentationId}/sessione`, {
    method: 'POST',
    headers: { 'x-admin-key': ADMIN_KEY },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.totalSlides, 2);
  return { regiaToken: body.regiaToken };
}

test('Live HTTP: la regia cambia slide e gli spettatori la ricevono via SSE', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-live-http');

    const controller = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/live/pres-live-http/eventi`, { signal: controller.signal });
    assert.equal(eventsRes.status, 200);
    assert.equal(eventsRes.headers.get('content-type'), 'text/event-stream');
    const reader = eventsRes.body!.getReader();

    const initial = (await readOneSseEvent(reader)) as { currentIndex: number };
    assert.equal(initial.currentIndex, 0);

    const comandoRes = await fetch(`${baseUrl}/live/pres-live-http/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comandoRes.status, 200);

    const afterCommand = (await readOneSseEvent(reader)) as { currentIndex: number; slide: { title?: string } };
    assert.equal(afterCommand.currentIndex, 1);
    assert.equal(afterCommand.slide.title, 'Slide due');

    controller.abort();
  });
});

test('Live HTTP: uno spettatore senza token di regia non può comandare le slide né vedere le note', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-live-http');

    const comandoRes = await fetch(`${baseUrl}/live/pres-live-http/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comandoRes.status, 403, 'senza token il comando deve essere rifiutato');

    const comandoConTokenSbagliato = await fetch(`${baseUrl}/live/pres-live-http/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': 'token-inventato' },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comandoConTokenSbagliato.status, 403);

    const regiaRes = await fetch(`${baseUrl}/live/pres-live-http/regia`);
    assert.equal(regiaRes.status, 403, 'senza token la vista relatore (con le note) deve essere rifiutata');

    const regiaConTokenSbagliato = await fetch(`${baseUrl}/live/pres-live-http/regia?token=non-quello-giusto`);
    assert.equal(regiaConTokenSbagliato.status, 403);

    // la slide non deve essere cambiata da nessuno dei tentativi sopra
    const controller = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/live/pres-live-http/eventi`, { signal: controller.signal });
    const reader = eventsRes.body!.getReader();
    const snapshot = (await readOneSseEvent(reader)) as { currentIndex: number };
    assert.equal(snapshot.currentIndex, 0);
    controller.abort();
  });
});

test('Live HTTP: la vista regia (con token valido) contiene le note e non è accessibile al pubblico', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-live-http');

    const controller = new AbortController();
    const regiaRes = await fetch(`${baseUrl}/live/pres-live-http/regia?token=${regiaToken}`, {
      signal: controller.signal,
    });
    assert.equal(regiaRes.status, 200);
    const reader = regiaRes.body!.getReader();
    const snapshot = (await readOneSseEvent(reader)) as { notes: string[]; next: { title?: string } | null };
    assert.deepEqual(snapshot.notes, ['Nota riservata alla regia, slide uno.']);
    assert.equal(snapshot.next?.title, 'Slide due');
    controller.abort();

    // la stessa vista spettatore non ha mai il campo notes
    const controller2 = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/live/pres-live-http/eventi`, { signal: controller2.signal });
    const reader2 = eventsRes.body!.getReader();
    const viewerSnapshot = (await readOneSseEvent(reader2)) as Record<string, unknown>;
    assert.ok(!('notes' in viewerSnapshot));
    controller2.abort();
  });
});

test('Live HTTP: sondaggio — voto doppio rifiutato, risultati aggregati corretti, arrivano al pubblico', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-live-http');

    const controller = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/live/pres-live-http/eventi`, { signal: controller.signal });
    const reader = eventsRes.body!.getReader();
    await readOneSseEvent(reader); // snapshot iniziale

    const apriRes = await fetch(`${baseUrl}/live/pres-live-http/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'apri-sondaggio', domanda: 'Vi piace?', opzioni: ['Sì', 'No'] }),
    });
    assert.equal(apriRes.status, 200);

    const afterOpen = (await readOneSseEvent(reader)) as { poll?: { open: boolean } };
    assert.equal(afterOpen.poll?.open, true);

    const voto1 = await fetch(`${baseUrl}/live/pres-live-http/voto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opzione: 0, elettore: 'persona-a' }),
    });
    assert.equal(voto1.status, 200);
    const afterVote1 = (await readOneSseEvent(reader)) as { poll?: { votes: number[]; totalVotes: number } };
    assert.deepEqual(afterVote1.poll?.votes, [1, 0]);

    const votoDoppio = await fetch(`${baseUrl}/live/pres-live-http/voto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opzione: 1, elettore: 'persona-a' }),
    });
    assert.equal(votoDoppio.status, 409, 'la stessa persona non può votare due volte');

    const voto2 = await fetch(`${baseUrl}/live/pres-live-http/voto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opzione: 1, elettore: 'persona-b' }),
    });
    assert.equal(voto2.status, 200);
    const afterVote2 = (await readOneSseEvent(reader)) as { poll?: { votes: number[]; totalVotes: number } };
    assert.deepEqual(afterVote2.poll?.votes, [1, 1]);
    assert.equal(afterVote2.poll?.totalVotes, 2);

    controller.abort();
  });
});

test('Live HTTP: GET /live/<id>/url-voto restituisce un URL usabile per il QR', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-live-http');
    const res = await fetch(`${baseUrl}/live/pres-live-http/url-voto`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(typeof body.url === 'string' && body.url.endsWith('/live/pres-live-http/vota'));
    const pagina = await fetch(body.url);
    assert.equal(pagina.status, 200, 'l\'URL messo nel QR deve aprire davvero la pagina di voto');
  });
});

test('Live HTTP: creare una sessione per una presentazione sconosciuta risponde 404 (con chiave admin valida)', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/non-esiste/sessione`, {
      method: 'POST',
      headers: { 'x-admin-key': ADMIN_KEY },
    });
    assert.equal(res.status, 404);
  });
});

test('Live HTTP: creare una sessione senza chiave admin risponde 403, nessuna sessione creata', async () => {
  await withServer(async (baseUrl) => {
    const senzaChiave = await fetch(`${baseUrl}/live/pres-live-http/sessione`, { method: 'POST' });
    assert.equal(senzaChiave.status, 403);

    const chiaveSbagliata = await fetch(`${baseUrl}/live/pres-live-http/sessione`, {
      method: 'POST',
      headers: { 'x-admin-key': 'chiave-sbagliata' },
    });
    assert.equal(chiaveSbagliata.status, 403);

    // nessuna sessione creata dai due tentativi sopra: /eventi deve rispondere 404
    const eventi = await fetch(`${baseUrl}/live/pres-live-http/eventi`);
    assert.equal(eventi.status, 404);
  });
});

test('Live HTTP: votare senza un sondaggio aperto risponde 409', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-live-http');
    const res = await fetch(`${baseUrl}/live/pres-live-http/voto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opzione: 0, elettore: 'qualcuno' }),
    });
    assert.equal(res.status, 409);
  });
});
