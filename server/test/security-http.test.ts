// Integrazione HTTP reale dei controlli di sicurezza per l'esposizione
// pubblica (vedi THREAT-MODEL.md): un test per ogni punto.
// Stesso schema (server vero, porta effimera) di liveHttp.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { InMemoryPresentationSource, type PresentationSource } from '../src/presentationContent.ts';
import { LiveRegistry } from '../src/live.ts';
import { createHttpServer, type HttpServerDeps } from '../src/httpServer.ts';

const ADMIN_KEY = 'test-admin-key-security-http-non-reale';
const SAMPLE_MARKDOWN = `# Slide uno

Testo uno.

---

## Slide due

Testo due.
`;

async function withServer(
  depsOverride: Partial<HttpServerDeps>,
  fn: (baseUrl: string) => Promise<void>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-security-http-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'pres-sec': SAMPLE_MARKDOWN });
  const liveRegistry = new LiveRegistry();
  const server = createHttpServer({
    secret: 'irrilevante-qui',
    adminKey: ADMIN_KEY,
    store,
    log,
    presentations,
    liveRegistry,
    ...depsOverride,
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    // Rete di sicurezza: se un test lascia aperta una connessione SSE senza
    // abortirla, server.close() da solo aspetterebbe per sempre che si
    // chiuda da sola (Node non forza le connessioni keep-alive esistenti).
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

async function createSession(baseUrl: string, presentationId: string): Promise<{ regiaToken: string }> {
  const res = await fetch(`${baseUrl}/live/${presentationId}/sessione`, {
    method: 'POST',
    headers: { 'x-admin-key': ADMIN_KEY },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  return { regiaToken: body.regiaToken };
}

async function readOneSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';
  while (!buffer.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('stream SSE chiuso prima di un evento completo');
    buffer += decoder.decode(value, { stream: true });
  }
  const eventBlock = buffer.slice(0, buffer.indexOf('\n\n'));
  const dataLine = eventBlock.split('\n').find((l) => l.startsWith('data: '));
  if (!dataLine) throw new Error(`evento SSE senza riga data: ${eventBlock}`);
  return JSON.parse(dataLine.slice('data: '.length));
}

/** Legge l'evento SSE successivo, oppure null se lo stream si chiude prima (server-side res.end()). */
async function readOneSseEventOrClose(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<unknown | null> {
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return null;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.includes('\n\n')) break;
  }
  const eventBlock = buffer.slice(0, buffer.indexOf('\n\n'));
  const dataLine = eventBlock.split('\n').find((l) => l.startsWith('data: '));
  if (!dataLine) return null; // es. commento di chiusura, non un evento dati
  return JSON.parse(dataLine.slice('data: '.length));
}

// --- 1. Intestazioni di sicurezza -----------------------------------------

test('Sicurezza: intestazioni (CSP, nosniff, referrer-policy, frame-ancestors) su pagine HTML, API JSON e asset', async () => {
  await withServer({}, async (baseUrl) => {
    const htmlRes = await fetch(`${baseUrl}/live/pres-sec/schermo`);
    assert.match(htmlRes.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(htmlRes.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');

    const jsonRes = await fetch(`${baseUrl}/live/pres-sec/url-voto`);
    assert.equal(jsonRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(jsonRes.headers.get('referrer-policy'), 'no-referrer');

    const assetRes = await fetch(`${baseUrl}/live/assets/schermo.js`);
    assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff');
  });
});

// --- 2. Niente stack trace nelle risposte di errore -----------------------

class ThrowingPresentationSource implements PresentationSource {
  load(): string | undefined {
    throw new Error('errore interno di prova: percorso /var/segreto/interno non deve mai uscire dalla risposta');
  }
}

test('Sicurezza: un errore interno inatteso risponde 500 generico, mai lo stack o il messaggio grezzo', async () => {
  await withServer({ presentations: new ThrowingPresentationSource() }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/qualunque/sessione`, {
      method: 'POST',
      headers: { 'x-admin-key': ADMIN_KEY },
    });
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.message, 'errore interno');
    const raw = JSON.stringify(body);
    assert.doesNotMatch(raw, /var\/segreto/, 'il messaggio originale non deve trapelare');
    assert.doesNotMatch(raw, /at .*\.ts:\d+/, 'nessuno stack trace nella risposta');
  });
});

// --- 3. Limite sulla dimensione del corpo delle POST ----------------------

test('Sicurezza: un corpo POST oltre il limite configurato su /comando risponde 413, non va in timeout né crasha', async () => {
  await withServer({}, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');
    const corpoEnorme = JSON.stringify({ azione: 'apri-sondaggio', domanda: 'x'.repeat(50_000), opzioni: ['a', 'b'] });
    const res = await fetch(`${baseUrl}/live/pres-sec/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: corpoEnorme,
    });
    assert.equal(res.status, 413);

    // il server resta vivo e funzionante dopo il rifiuto (chiudiamo subito lo
    // stream SSE: /eventi resta aperto a oltranza, altrimenti il cleanup di
    // withServer si bloccherebbe aspettando che la connessione finisca da sola).
    const controller = new AbortController();
    const ancoraVivo = await fetch(`${baseUrl}/live/pres-sec/eventi`, { signal: controller.signal });
    assert.equal(ancoraVivo.status, 200);
    controller.abort();
  });
});

// --- 4. Limite di frequenza per IP su voto e comandi ----------------------

test('Sicurezza: limite di frequenza su /comando (per IP), 429 oltre la soglia, si libera dopo la finestra', async () => {
  await withServer({ comandoRateLimit: { max: 3, windowMs: 200 } }, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');
    const invia = () =>
      fetch(`${baseUrl}/live/pres-sec/comando`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
        body: JSON.stringify({ azione: 'avanti' }),
      });

    assert.equal((await invia()).status, 200);
    assert.equal((await invia()).status, 200);
    assert.equal((await invia()).status, 200);
    assert.equal((await invia()).status, 429, 'quarta richiesta nella stessa finestra: rifiutata');

    await new Promise((r) => setTimeout(r, 250));
    assert.equal((await invia()).status, 200, 'dopo la finestra, si riparte');
  });
});

test('Sicurezza: limite di frequenza su /voto (per IP), 429 oltre la soglia', async () => {
  await withServer({ votoRateLimit: { max: 2, windowMs: 1000 } }, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');
    await fetch(`${baseUrl}/live/pres-sec/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'apri-sondaggio', domanda: 'D?', opzioni: ['a', 'b'] }),
    });
    const vota = (elettore: string) =>
      fetch(`${baseUrl}/live/pres-sec/voto`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ opzione: 0, elettore }),
      });
    assert.equal((await vota('v1')).status, 200);
    assert.equal((await vota('v2')).status, 200);
    assert.equal((await vota('v3')).status, 429, 'terzo voto dallo stesso IP nella finestra: rifiutato');
  });
});

// --- 5. Sessioni e voti limitati per numero e dimensione (via HTTP) -------

test('Sicurezza: oltre il numero massimo di sessioni Live, /sessione risponde 503 (non crasha, non supera il tetto)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-security-cap-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'p1': SAMPLE_MARKDOWN, 'p2': SAMPLE_MARKDOWN, 'p3': SAMPLE_MARKDOWN });
  const liveRegistry = new LiveRegistry(2); // tetto basso per un test rapido
  const server = createHttpServer({ secret: 'x', adminKey: ADMIN_KEY, store, log, presentations, liveRegistry });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await createSession(baseUrl, 'p1');
    await createSession(baseUrl, 'p2');
    const terza = await fetch(`${baseUrl}/live/p3/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } });
    assert.equal(terza.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- 6. Token di regia: scadenza/revoca anche via HTTP, con chiusura SSE --

test('Sicurezza: POST /revoca-regia (chiave admin) invalida subito il token: nuovi comandi 403', async () => {
  await withServer({}, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');

    const revoca = await fetch(`${baseUrl}/live/pres-sec/revoca-regia`, {
      method: 'POST',
      headers: { 'x-admin-key': ADMIN_KEY },
    });
    assert.equal(revoca.status, 200);

    const comando = await fetch(`${baseUrl}/live/pres-sec/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comando.status, 403, 'il token revocato non deve più funzionare');
  });
});

test('Sicurezza: POST /revoca-regia senza chiave admin risponde 403, il token resta valido', async () => {
  await withServer({}, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');
    const revoca = await fetch(`${baseUrl}/live/pres-sec/revoca-regia`, { method: 'POST' });
    assert.equal(revoca.status, 403);

    const comando = await fetch(`${baseUrl}/live/pres-sec/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comando.status, 200, 'senza chiave admin la revoca non ha effetto: il token resta valido');
  });
});

test('Sicurezza: revocare il token di regia chiude anche lo stream SSE /regia già aperto, entro il prossimo heartbeat', async () => {
  // Heartbeat brevissimo (solo nel test, default produzione 20s) così la
  // chiusura si osserva subito invece di aspettare 20s reali.
  await withServer({ sseHeartbeatMs: 30 }, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');

    const controller = new AbortController();
    const regiaRes = await fetch(`${baseUrl}/live/pres-sec/regia?token=${regiaToken}`, { signal: controller.signal });
    assert.equal(regiaRes.status, 200);
    const reader = regiaRes.body!.getReader();
    await readOneSseEvent(reader); // snapshot iniziale: la connessione è viva

    await fetch(`${baseUrl}/live/pres-sec/revoca-regia`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } });

    // Il prossimo heartbeat (30ms) rivaluta isStillAuthorized, lo trova
    // falso e chiude lo stream: la lettura successiva deve terminare (done).
    // Prima possono esserci battiti partiti mentre la revoca era in viaggio: pochi, mai senza fine.
    let next = await readOneSseEventOrClose(reader);
    for (let i = 0; next !== null && i < 20; i += 1) next = await readOneSseEventOrClose(reader);
    assert.equal(next, null, 'lo stream deve chiudersi da solo dopo la revoca, non restare aperto a oltranza');

    controller.abort();
  });
});

test('Sicurezza: una nuova connessione /regia con un token già revocato è comunque rifiutata (403)', async () => {
  await withServer({}, async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-sec');
    await fetch(`${baseUrl}/live/pres-sec/revoca-regia`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } });
    const res = await fetch(`${baseUrl}/live/pres-sec/regia?token=${regiaToken}`);
    assert.equal(res.status, 403);
  });
});

test('Sicurezza: una volta scaduto il TTL del token di regia, /comando e /regia rispondono 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-security-ttl-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'pres-ttl': SAMPLE_MARKDOWN });
  const liveRegistry = new LiveRegistry();
  const server = createHttpServer({ secret: 'x', adminKey: ADMIN_KEY, store, log, presentations, liveRegistry });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    // Creiamo direttamente la sessione nel registry con un TTL cortissimo
    // (l'endpoint HTTP /sessione non espone ancora un TTL personalizzato:
    // qui testiamo la sessione sottostante, già raggiungibile dalle stesse
    // route HTTP).
    const session = liveRegistry.create({
      presentationId: 'pres-ttl',
      slides: [{ index: 0, title: 'Unica', text: 'Testo', notes: [] }],
      regiaToken: 'token-che-scade',
      regiaTokenTtlMs: 10,
    });
    void session;
    await new Promise((r) => setTimeout(r, 30));

    const comando = await fetch(`${baseUrl}/live/pres-ttl/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': 'token-che-scade' },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comando.status, 403);

    const regia = await fetch(`${baseUrl}/live/pres-ttl/regia?token=token-che-scade`);
    assert.equal(regia.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

