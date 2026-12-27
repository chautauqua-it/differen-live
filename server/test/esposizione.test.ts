// Difese per il servizio esposto su Internet: sala dietro un solo indirizzo,
// connessioni lente, registro e revoche, indirizzi malformati.

import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHttpServer, type HttpServerDeps } from '../src/httpServer.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { RevocationStore } from '../src/store.ts';
import { AccessLog, MAX_RIFIUTI_AL_MINUTO } from '../src/accessLog.ts';
import { ContinuaStore } from '../src/continuaStore.ts';
import { LiveRegistry } from '../src/live.ts';
import { createSignedLink } from '../src/links.ts';
import { lookupCopyCode } from '../src/service.ts';
import { ConnectionLimiter, RATE_LIMITER_MAX_KEYS, RateLimiter, clientIpFrom, cookieElettore, elettoreDaCookie } from '../src/security.ts';
import { titoloSvg, pulisciSvg } from '../../client/src/viewer/svg.ts';
import { codiceHtml, inlineHtml } from '../../client/src/viewer/markdown.ts';

const SEGRETO = 'segreto-di-prova-non-reale-0123456789';
const ADMIN = 'chiave-admin-di-prova-non-reale';
const MARKDOWN = '# Uno\n\nTesto\n\n---\n\n# Due\n\nAltro testo';

function cartella(): string {
  return mkdtempSync(join(tmpdir(), 'differen-live-esposizione-'));
}

async function conServer(extra: Partial<HttpServerDeps>, fn: (base: string, token: string, dir: string) => Promise<void>, markdown = MARKDOWN) {
  const dir = cartella();
  const server = createHttpServer({
    secret: SEGRETO,
    adminKey: ADMIN,
    store: new RevocationStore(join(dir, 'revoche.json')),
    log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new InMemoryPresentationSource({ p: markdown }),
    liveRegistry: new LiveRegistry(),
    ...extra,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { regiaToken } = await (await fetch(`${base}/live/p/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN } })).json();
    await fn(base, regiaToken, dir);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
}

const posta = (url: string, corpo: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(corpo) });
const apriSondaggio = (base: string, token: string) =>
  posta(`${base}/live/p/comando`, { azione: 'apri-sondaggio', domanda: 'Ci siete?', opzioni: ['sì', 'no'] }, { 'x-regia-token': token });

/** Una risposta non letta e non più citata verrebbe chiusa dal garbage collector: un telefono vero resta collegato. */
const collegati: Response[] = [];

/** Apre gli eventi e restituisce stato e cookie; il segnale chiude tutto alla fine. */
async function collega(base: string, signal: AbortSignal, headers: Record<string, string> = {}, query = '') {
  const res = await fetch(`${base}/live/p/eventi${query}`, { signal, headers });
  collegati.push(res);
  return { status: res.status, cookie: res.headers.get('set-cookie') ?? '' };
}

// --- Una sala, un indirizzo -------------------------------------------------

test('sala: 150 persone sullo stesso IP si collegano, votano e fanno una domanda senza rifiuti', async () => {
  await conServer({}, async (base, token) => {
    await apriSondaggio(base, token);
    const fine = new AbortController();
    const ip = { 'x-forwarded-for': '203.0.113.7' };
    const inizio = performance.now();
    const persona = async (i: number) => {
      const pagina = await fetch(`${base}/live/p/vota`, { headers: ip });
      await pagina.text();
      const { status, cookie } = await collega(base, fine.signal, ip);
      const h = { ...ip, cookie: cookie.split(';')[0] };
      const voto = await posta(`${base}/live/p/voto`, { opzione: i % 2 }, h);
      const domanda = await posta(`${base}/live/p/domanda`, { testo: `Domanda numero ${i}?` }, h);
      return [pagina.status, status, voto.status, domanda.status].join(' ');
    };
    const esiti: string[] = [];
    // A gruppi: 150 connessioni nello stesso istante supererebbero la coda di accettazione di alcuni sistemi, che qui non si prova.
    for (let i = 0; i < 150; i += 25) esiti.push(...(await Promise.all(Array.from({ length: 25 }, (_, k) => persona(i + k)))));
    fine.abort();
    assert.ok(performance.now() - inizio < 10_000, 'tutti nella stessa finestra dei limiti');
    assert.equal(esiti.length, 150);
    assert.deepEqual([...new Set(esiti)], ['200 200 200 200']);
  });
});

test('voto: chi cancella i cookie si ferma al limite di persone nuove, anche cambiando id o inventando il cookie', async () => {
  await conServer({ nuovePersoneRateLimit: { max: 5, windowMs: 60_000 } }, async (base, token) => {
    await apriSondaggio(base, token);
    const stati: number[] = [];
    for (let i = 0; i < 4; i += 1) stati.push((await posta(`${base}/live/p/voto`, { opzione: 0 })).status);
    for (let i = 0; i < 4; i += 1) stati.push((await posta(`${base}/live/p/voto`, { opzione: 0, elettore: `io-${i}` })).status);
    for (let i = 0; i < 4; i += 1) stati.push((await posta(`${base}/live/p/voto`, { opzione: 0 }, { cookie: `differen_live_voter=falso-${i}` })).status);
    assert.equal(stati.filter((s) => s === 200).length, 5);
    assert.ok(stati.slice(5).every((s) => s === 429));
    // Chi guarda soltanto non viene escluso, ma non riceve un'identità per votare.
    const fine = new AbortController();
    assert.deepEqual(await collega(base, fine.signal), { status: 200, cookie: '' });
    fine.abort();
  });
});

test('voto: identità raccolte nel tempo non superano una sala piena per sondaggio e per IP', () => {
  const s = new LiveRegistry().create({ presentationId: 'p', slides: [{ index: 0, text: 'x', notes: [] }], regiaToken: 't' });
  s.openPoll('q', ['a', 'b']);
  let ok = 0;
  for (let i = 0; i < 1000; i += 1) ok += s.vote(`v${i}`, 0, '203.0.113.7') === 'ok' ? 1 : 0;
  assert.equal(ok, 400);
  assert.equal(s.vote('altro', 0, '203.0.113.8'), 'ok');
});

test('voto: da un IP i voti sono in proporzione ai telefoni collegati', async () => {
  await conServer({}, async (base, token) => {
    await apriSondaggio(base, token);
    const fine = new AbortController();
    const vota = async (ip: string) => {
      const stati: number[] = [];
      for (let i = 0; i < 14; i += 1) stati.push((await posta(`${base}/live/p/voto`, { opzione: 0 }, { 'x-forwarded-for': ip })).status);
      return stati.filter((s) => s === 200).length;
    };
    await collega(base, fine.signal, { 'x-forwarded-for': '10.0.0.1' });
    assert.equal(await vota('10.0.0.1'), 12, 'un solo collegamento, cookie cancellati ogni volta');
    for (let i = 0; i < 4; i += 1) await collega(base, fine.signal, { 'x-forwarded-for': '10.0.0.2' });
    assert.equal(await vota('10.0.0.2'), 14);
    fine.abort();
  });
});

test('voto: il limite per persona vale anche con un cookie valido', async () => {
  await conServer({ votoPersonaRateLimit: { max: 2, windowMs: 60_000 } }, async (base, token) => {
    await apriSondaggio(base, token);
    const primo = await posta(`${base}/live/p/voto`, { opzione: 0 });
    const cookie = primo.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await posta(`${base}/live/p/voto`, { opzione: 0 }, { cookie })).status, 409);
    assert.equal((await posta(`${base}/live/p/voto`, { opzione: 0 }, { cookie })).status, 429);
  });
});

test('cookie: l\'id nell\'indirizzo non entra nel cookie, che è firmato e Secure dietro HTTPS', async () => {
  await conServer({}, async (base) => {
    const fine = new AbortController();
    const { cookie } = await collega(base, fine.signal, { 'x-forwarded-proto': 'https' }, `?elettore=${encodeURIComponent('x; Domain=example.org; Max-Age=999')}`);
    fine.abort();
    assert.doesNotMatch(cookie, /Domain|Max-Age/);
    assert.match(cookie, /; HttpOnly; SameSite=Lax; Secure$/);
    assert.ok(elettoreDaCookie(SEGRETO, cookie.split(';')[0].split('=')[1]));
  });
  assert.equal(elettoreDaCookie('un-altro-segreto', cookieElettore(SEGRETO, 'a')), undefined);
  assert.equal(elettoreDaCookie(SEGRETO, 'a'.repeat(10_000)), undefined);
});

// --- Connessioni -------------------------------------------------------------

test('eventi: tetto per IP e totale, e il posto si libera alla chiusura', async () => {
  await conServer({ spettatori: { max: 3, perIp: 2 } }, async (base) => {
    const [a, b] = [new AbortController(), new AbortController()];
    const da = (ip: string, s: AbortSignal) => collega(base, s, { 'x-forwarded-for': ip }).then((r) => r.status);
    assert.equal(await da('10.0.0.1', a.signal), 200);
    assert.equal(await da('10.0.0.1', b.signal), 200);
    assert.equal(await da('10.0.0.1', b.signal), 503, 'terzo dallo stesso IP');
    assert.equal(await da('10.0.0.2', b.signal), 200);
    assert.equal(await da('10.0.0.3', b.signal), 503, 'quarto in tutto');
    a.abort();
    let dopo = 503;
    for (let i = 0; i < 50 && dopo === 503; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      dopo = await da('10.0.0.1', b.signal);
    }
    assert.equal(dopo, 200);
    b.abort();
  });
});

test('eventi: chi non legge viene chiuso, invece di accumulare stati in memoria', async () => {
  const grande = Array.from({ length: 2 }, (_, i) => `# Slide ${i}\n\n${'parola '.repeat(400_000)}`).join('\n\n---\n\n');
  await conServer({ sseHeartbeatMs: 60, comandoRateLimit: { max: 1000, windowMs: 1000 } }, async (base, token) => {
    const { hostname, port } = new URL(base);
    const socket: Socket = connect(Number(port), hostname);
    socket.write('GET /live/p/eventi HTTP/1.1\r\nHost: x\r\n\r\n');
    await new Promise((r) => setTimeout(r, 400)); // nessun lettore: i dati restano al mittente
    const chiuso = new Promise<boolean>((r) => {
      socket.on('error', () => r(true));
      socket.on('close', () => r(true));
      setTimeout(() => r(false), 1500).unref();
    });
    await posta(`${base}/live/p/comando`, { azione: 'avanti' }, { 'x-regia-token': token });
    let ricevuti = 0;
    socket.on('data', (d: Buffer) => { ricevuti += d.length; });
    assert.equal(await chiuso, true, 'la connessione ferma deve chiudersi');
    assert.ok(ricevuti < 6_000_000, `solo il primo stato, in parte: ${ricevuti}`);
    socket.destroy();
  }, grande);
});

test('ConnectionLimiter: liberare due volte non regala posti', () => {
  const l = new ConnectionLimiter(2, 2);
  const a = l.acquire('x')!;
  l.acquire('x');
  a();
  a();
  assert.ok(l.acquire('x'));
  assert.equal(l.acquire('x'), undefined);
});

test('limiti di frequenza: memoria con un tetto; di un IPv6 conta la rete /64', () => {
  const l = new RateLimiter(1, 60_000);
  for (let i = 0; i < RATE_LIMITER_MAX_KEYS + 500; i += 1) l.check(`k${i}`, 1000);
  assert.equal(l.size, RATE_LIMITER_MAX_KEYS);
  const ip = (v: string) => clientIpFrom({ headers: { 'x-forwarded-for': v }, socket: {} } as unknown as IncomingMessage);
  assert.equal(ip('2001:db8:1:2::1'), ip('2001:db8:1:2:ffff:1:2:3'));
  assert.notEqual(ip('2001:db8:1:2::1'), ip('2001:db8:1:3::1'));
  assert.equal(ip('::ffff:203.0.113.9'), '203.0.113.9');
});

// --- Link personali, revoche, registro ----------------------------------------

test('revoche: valgono subito anche se scritte da un altro processo; un file rovinato non riapre i link', async () => {
  const dir = cartella();
  const file = join(dir, 'revoche.json');
  try {
    const servizio = new RevocationStore(file);
    assert.equal(servizio.isRevoked('p', 'r'), false);
    new RevocationStore(file).revoke('p', 'r');
    assert.equal(servizio.isRevoked('p', 'r'), true);
    servizio.revoke('p', 's');
    assert.equal(new RevocationStore(file).isRevoked('p', 'r'), true, 'la revoca altrui non si perde');
    writeFileSync(file, '{"revoked": {"p::');
    assert.throws(() => servizio.isRevoked('p', 'r'), /illeggibile/);
    assert.throws(() => new RevocationStore(file), /illeggibile/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('link: una scadenza illeggibile vale come scaduta', async () => {
  await conServer({}, async (base) => {
    const link = createSignedLink(SEGRETO, { presentationId: 'p', recipientId: 'r', issuedAt: 'x', expiresAt: 'domani' });
    assert.equal((await fetch(`${base}/p/${link}`)).status, 404);
  });
});

test('link: aperture e PDF hanno un limite per IP', async () => {
  await conServer({ letturaRateLimit: { max: 2, windowMs: 60_000 } }, async (base) => {
    const link = createSignedLink(SEGRETO, { presentationId: 'p', recipientId: 'r', issuedAt: 'x' });
    assert.equal((await fetch(`${base}/p/${link}`)).status, 200);
    assert.equal((await fetch(`${base}/p/${link}/pdf`)).status, 200);
    assert.equal((await fetch(`${base}/p/${link}/pdf`)).status, 429);
  });
});

test('registro: i link falsi non lo riempiono, le aperture vere si scrivono sempre, una riga interrotta non lo blocca', () => {
  const dir = cartella();
  const file = join(dir, 'aperture.jsonl');
  try {
    const log = new AccessLog(file);
    for (let i = 0; i < 500; i += 1) log.append({ type: 'view', presentationId: 'unknown', recipientId: 'unknown', result: 'denied' });
    assert.equal(log.readAll().length, MAX_RIFIUTI_AL_MINUTO);
    for (let i = 0; i < 100; i += 1) log.append({ type: 'view', presentationId: 'p', recipientId: 'perché', result: 'opened' });
    assert.equal(log.readAll().filter((e) => e.recipientId === 'perché').length, 100);
    appendFileSync(file, '{"at":"2026-01-0\n');
    log.append({ type: 'pdf', presentationId: 'p', recipientId: 'r', result: 'opened', copyCode: 'abcd-1' });
    assert.equal(lookupCopyCode('abcd', log)?.recipientId, 'r');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- Conservazione delle domande ------------------------------------------------

test('conservazione: un file estraneo non la ferma, e le copie provvisorie abbandonate spariscono', () => {
  const dir = cartella();
  const c = join(dir, 'continua');
  try {
    mkdirSync(c);
    writeFileSync(join(c, '._x.json'), 'estraneo');
    writeFileSync(join(c, 'p.json'), JSON.stringify({ presentationId: 'p', domande: [{ id: '1', recipientId: 'r', testo: 'scaduta', creata: '2020-01-01T00:00:00Z', stato: 'girata' }] }));
    const tmp = join(c, 'p.json.abc.tmp');
    writeFileSync(tmp, 'domanda');
    utimesSync(tmp, 1, 1);
    new ContinuaStore(dir).pulisciTutto();
    assert.doesNotMatch(readFileSync(join(c, 'p.json'), 'utf8'), /scaduta/);
    assert.equal(existsSync(tmp), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- Indirizzi e contenuti ostili --------------------------------------------------

test('indirizzi malformati: 404 su ogni rotta, mai un errore interno', async () => {
  await conServer({}, async (base) => {
    for (const p of ['/p/%ff', '/p/%ff/pdf', '/live/%ff/vota', '/live/%ff/eventi', '/verifica-copia/%ff']) {
      assert.equal((await fetch(base + p, { headers: { 'x-admin-key': ADMIN } })).status, 404, p);
    }
  });
});

test('indirizzo di voto: https quando la richiesta è arrivata in https', async () => {
  await conServer({}, async (base) => {
    const url = async (h: Record<string, string>) => (await (await fetch(`${base}/live/p/url-voto`, { headers: h })).json()).url as string;
    assert.match(await url({ 'x-forwarded-proto': 'https' }), /^https:/);
    assert.match(await url({}), /^http:/);
  });
});

test('testi ostili: nessuna espressione regolare diventa lentissima', () => {
  const inizio = performance.now();
  inlineHtml('_a '.repeat(50_000));
  inlineHtml('[a]('.repeat(50_000));
  codiceHtml('"\\'.repeat(50_000), 'js');
  titoloSvg('<title'.repeat(50_000));
  pulisciSvg(`<svg>${'<title'.repeat(30_000)}`);
  assert.ok(performance.now() - inizio < 1500);
});
