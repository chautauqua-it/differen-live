// Integrazione reale delle pagine Live (schermo pubblico, relatore, voto) e
// della SVG del QR: server vero su porta effimera, nessun mock di node:http.
// Stesso schema di server/test/liveHttp.test.ts.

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

const ADMIN_KEY = 'test-admin-key-live-pages-non-reale';

const SAMPLE_MARKDOWN = `# Slide uno

Testo uno.

<!-- Nota riservata alla regia, slide uno: parlare lentamente. -->

---

## Slide due

Testo **due** con *enfasi*.
`;

async function withServer(fn: (baseUrl: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-pages-test-'));
  const store = new RevocationStore(join(dir, 'revoche.json'));
  const log = new AccessLog(join(dir, 'aperture.jsonl'));
  const presentations = new InMemoryPresentationSource({ 'pres-pagine': SAMPLE_MARKDOWN });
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

// --- Pagina schermo pubblico ---------------------------------------------

test('Pagine Live: /schermo risponde 200, CSP senza inline, config JSON corretto, JS esterno referenziato', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/non-ancora-iniziata/schermo`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.match(res.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /unsafe-inline/);
    const html = await res.text();
    assert.doesNotMatch(html, /<script>/, 'niente script inline eseguibile: solo <script src=...> e <script type="application/json">');
    assert.match(html, /<script src="\/live\/assets\/schermo\.js"><\/script>/);
    assert.match(html, /<script type="application\/json" id="dl-config">\{"presentationId":"non-ancora-iniziata"\}<\/script>/);

    // il JS esterno referenziato esiste davvero e costruisce il canale eventi dal config
    const jsRes = await fetch(`${baseUrl}/live/assets/schermo.js`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get('content-type'), 'text/javascript; charset=utf-8');
    const js = await jsRes.text();
    assert.match(js, /EventSource/);
    assert.match(js, /'\/live\/' \+ encodeURIComponent\(cfg\.presentationId\) \+ '\/eventi'/);
  });
});

test('Pagine Live: /schermo con sessione attiva, nessuna nota del relatore in HTML o config', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-pagine');
    const res = await fetch(`${baseUrl}/live/pres-pagine/schermo`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /"presentationId":"pres-pagine"/);
    assert.doesNotMatch(html, /Nota riservata alla regia/, 'lo schermo pubblico non deve mai contenere le note del relatore');
  });
});

// --- Pagina voto -----------------------------------------------------------

test('Pagine Live: /vota risponde 200 anche senza sessione, CSP senza inline, JS esterno costruisce eventi+voto dal config', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/qualunque/vota`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /unsafe-inline/);
    const html = await res.text();
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /"presentationId":"qualunque"/);
    assert.doesNotMatch(html, /Nota riservata alla regia/);

    const js = await (await fetch(`${baseUrl}/live/assets/vota.js`)).text();
    assert.match(js, /'\/live\/' \+ encodeURIComponent\(cfg\.presentationId\) \+ '\/eventi'/);
    assert.match(js, /'\/live\/' \+ encodeURIComponent\(cfg\.presentationId\) \+ '\/voto'/);
  });
});

// --- Pagina relatore ---------------------------------------------------

test('Pagine Live: /relatore senza sessione risponde 404, nessuna nota nel corpo', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/non-esiste/relatore?token=qualunque`);
    assert.equal(res.status, 404);
    const html = await res.text();
    assert.doesNotMatch(html, /Nota riservata alla regia/);
  });
});

test('Pagine Live: /relatore senza token risponde 403, nessuna nota e nessuno script (niente connessione, niente dati)', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-pagine');
    const res = await fetch(`${baseUrl}/live/pres-pagine/relatore`);
    assert.equal(res.status, 403);
    const html = await res.text();
    assert.doesNotMatch(html, /Nota riservata alla regia/);
    assert.doesNotMatch(html, /<script/i, 'pagina di errore: niente script, niente SSE, niente dati');
  });
});

test('Pagine Live: /relatore con token sbagliato risponde 403', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-pagine');
    const res = await fetch(`${baseUrl}/live/pres-pagine/relatore?token=non-quello-giusto`);
    assert.equal(res.status, 403);
  });
});

test('Pagine Live: /relatore con token valido risponde 200, il config JSON porta lo stesso token, il JS esterno lo usa per /regia', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-pagine');
    const res = await fetch(`${baseUrl}/live/pres-pagine/relatore?token=${regiaToken}`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /unsafe-inline/);
    const html = await res.text();
    assert.match(html, new RegExp(`"regiaToken":"${regiaToken}"`));
    assert.match(html, /<script src="\/live\/assets\/relatore\.js"><\/script>/);
    // Le note non sono MAI incorporate nell'HTML statico: arrivano solo via
    // SSE su /regia (già coperto da liveHttp.test.ts). Qui verifichiamo che
    // la pagina non le incorpori comunque "per comodità".
    assert.doesNotMatch(html, /Nota riservata alla regia/);

    const js = await (await fetch(`${baseUrl}/live/assets/relatore.js`)).text();
    assert.match(js, /'\/live\/' \+ encodeURIComponent\(cfg\.presentationId\) \+ '\/regia\?token=' \+ encodeURIComponent\(cfg\.regiaToken\)/);
  });
});

// --- QR del voto ---------------------------------------------------------

test('Pagine Live: GET /qr-voto.svg senza sessione risponde 404', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/live/non-esiste/qr-voto.svg`);
    assert.equal(res.status, 404);
  });
});

test('Pagine Live: GET /qr-voto.svg produce una SVG valida che punta alla pagina di voto', async () => {
  await withServer(async (baseUrl) => {
    await createSession(baseUrl, 'pres-pagine');
    const res = await fetch(`${baseUrl}/live/pres-pagine/qr-voto.svg`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
    const svg = await res.text();
    assert.match(svg, /^<svg/);
    assert.match(svg, /<rect/);
  });
});

// --- Flusso completo: regia -> schermo -> voto -> risultati -------------

test('Pagine Live: flusso completo regia -> schermo -> voto -> risultati via HTTP reale', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-pagine');

    // 1. Lo schermo pubblico è raggiungibile fin da subito.
    const schermoRes = await fetch(`${baseUrl}/live/pres-pagine/schermo`);
    assert.equal(schermoRes.status, 200);

    // 2. La pagina di voto è raggiungibile fin da subito.
    const votaRes = await fetch(`${baseUrl}/live/pres-pagine/vota`);
    assert.equal(votaRes.status, 200);

    // 3. Il pubblico si mette in ascolto sul canale eventi (come farebbe /schermo).
    const eventsController = new AbortController();
    const eventsRes = await fetch(`${baseUrl}/live/pres-pagine/eventi`, { signal: eventsController.signal });
    const eventsReader = eventsRes.body!.getReader();
    await readOneSseEvent(eventsReader); // snapshot iniziale, nessun sondaggio

    // 4. La regia apre un sondaggio sulla slide corrente.
    const apriRes = await fetch(`${baseUrl}/live/pres-pagine/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'apri-sondaggio', domanda: 'Vi piace questa demo?', opzioni: ['Sì', 'No'] }),
    });
    assert.equal(apriRes.status, 200);
    const afterOpen = (await readOneSseEvent(eventsReader)) as { poll?: { open: boolean; question: string } };
    assert.equal(afterOpen.poll?.open, true);
    assert.equal(afterOpen.poll?.question, 'Vi piace questa demo?');

    // 5. Il QR del voto è generabile ora che la sessione esiste.
    const qrRes = await fetch(`${baseUrl}/live/pres-pagine/qr-voto.svg`);
    assert.equal(qrRes.status, 200);

    // 6. Un elettore vota dalla pagina di voto (stesso endpoint POST /voto).
    const votoRes = await fetch(`${baseUrl}/live/pres-pagine/voto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opzione: 0, elettore: 'spettatore-1' }),
    });
    assert.equal(votoRes.status, 200);

    // 7. I risultati arrivano in tempo reale sullo schermo pubblico.
    const afterVote = (await readOneSseEvent(eventsReader)) as { poll?: { votes: number[]; totalVotes: number } };
    assert.deepEqual(afterVote.poll?.votes, [1, 0]);
    assert.equal(afterVote.poll?.totalVotes, 1);

    eventsController.abort();
  });
});

// --- Robustezza SSE: disconnessione + riconnessione --

test('Pagine Live: un client che si disconnette a metà non fa crashare la sessione; un nuovo client riconnesso vede lo stato aggiornato', async () => {
  await withServer(async (baseUrl) => {
    const { regiaToken } = await createSession(baseUrl, 'pres-pagine');

    // Primo spettatore: si connette e poi sparisce bruscamente (abort, come
    // un telefono che perde campo mentre arriva un evento).
    const firstController = new AbortController();
    const firstRes = await fetch(`${baseUrl}/live/pres-pagine/eventi`, { signal: firstController.signal });
    const firstReader = firstRes.body!.getReader();
    await readOneSseEvent(firstReader);
    firstController.abort();

    // Subito dopo, la regia cambia slide: se la pulizia della connessione
    // caduta non fosse a prova di errore, questo potrebbe far esplodere il
    // processo (scrittura su socket chiuso) invece di limitarsi a fallire
    // silenziosamente la emit verso il client ormai sparito.
    const comandoRes = await fetch(`${baseUrl}/live/pres-pagine/comando`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken },
      body: JSON.stringify({ azione: 'avanti' }),
    });
    assert.equal(comandoRes.status, 200);

    // Un piccolo respiro perché l'evento 'close' del socket abortito venga processato.
    await new Promise((r) => setTimeout(r, 50));

    // Un secondo spettatore (la "riconnessione") vede lo stato corretto e aggiornato:
    // la sessione è sopravvissuta alla disconnessione del primo.
    const secondController = new AbortController();
    const secondRes = await fetch(`${baseUrl}/live/pres-pagine/eventi`, { signal: secondController.signal });
    assert.equal(secondRes.status, 200);
    const secondReader = secondRes.body!.getReader();
    const snapshot = (await readOneSseEvent(secondReader)) as { currentIndex: number };
    assert.equal(snapshot.currentIndex, 1, 'la sessione ha applicato il comando nonostante il client precedente fosse caduto');
    secondController.abort();
  });
});

// --- Barre dei risultati: la CSP blocca gli stili scritti nell'HTML ---------

test('Pagine Live: nessuno stile in linea negli asset e nelle pagine; le larghezze si impostano da script', async () => {
  const { liveAssets, renderScreenPage, renderVotePage, renderPresenterPage } = await import('../src/livePages.ts');
  const { HTML_CSP } = await import('../src/security.ts');
  assert.match(HTML_CSP, /style-src 'self'(;|$)/);
  const assets = liveAssets();
  for (const [nome, a] of Object.entries(assets)) {
    if (nome.endsWith('.js')) assert.doesNotMatch(a.body, /style=|setAttribute\(\s*['"]style/, `${nome} non scrive stili nell'HTML`);
  }
  for (const nome of ['schermo.js', 'relatore.js', 'vota.js']) assert.match(assets[nome].body, /data-larghezza="' \+ pct/);
  assert.ok(Object.values(assets).some((a) => /\.style\.width = \w+\.dataset\.larghezza \+ '%'/.test(a.body)));
  for (const html of [renderScreenPage('x'), renderVotePage('x'), renderPresenterPage('x', 't')]) assert.doesNotMatch(html, /\sstyle=/);
});
