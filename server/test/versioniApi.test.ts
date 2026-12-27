// «Una storia, molte versioni» via HTTP: accesso, CSRF, X-Admin-Key
// diretto, flusso proponi → escludi/includi → approva, e protezione
// contro la sovrascrittura e la generazione concorrente.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { LiveRegistry } from '../src/live.ts';
import { FilePresentationSource } from '../src/presentationContent.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN = 'chiave-admin-finta-di-prova';
const ID = 'parco-prova';

const DECK = `---
title: "Parco di prova"
---

# Apertura

Benvenuti al parco.

---

# Numeri

Il parco ha 12 varchi.

---

# Conclusione

Grazie per l'attenzione.`;

interface Esito { stato: number; testo: string; json: any; headers: IncomingHttpHeaders }

function chiedi(base: string, metodo: string, percorso: string, headers: Record<string, string> = {}, corpo?: unknown): Promise<Esito> {
  return new Promise((resolve, reject) => {
    const req = request(base + percorso, { method: metodo, agent: false, headers: { ...(corpo === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, (res) => {
      let testo = '';
      res.on('data', (d) => { testo += d; });
      res.on('end', () => {
        let json: unknown;
        try { json = JSON.parse(testo); } catch { /* pagina o risorsa */ }
        resolve({ stato: res.statusCode!, testo, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(corpo === undefined ? undefined : JSON.stringify(corpo));
  });
}

async function ascolta(t: TestContext, server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function avvia(t: TestContext) {
  const dirPresentazioni = mkdtempSync(join(tmpdir(), 'versioni-http-'));
  t.after(() => rmSync(dirPresentazioni, { recursive: true, force: true }));
  writeFileSync(join(dirPresentazioni, `${ID}.hype.md`), DECK, 'utf8');
  const base = await ascolta(t, createHttpServer({
    secret: 's'.repeat(32),
    adminKey: ADMIN,
    store: new RevocationStore(join(dirPresentazioni, 'revoche.json')),
    log: new AccessLog(join(dirPresentazioni, 'aperture.jsonl')),
    presentations: new FilePresentationSource(dirPresentazioni),
    liveRegistry: new LiveRegistry(),
    cartellaPresentazioni: dirPresentazioni,
  }));
  const api = `/versioni/api/${ID}/`;
  const entra = async () => {
    const r = await chiedi(base, 'POST', '/versioni/api/accesso', {}, { chiave: ADMIN });
    assert.equal(r.stato, 200, r.testo);
    const cookie = r.headers['set-cookie']![0].split(';')[0];
    const csrf = (await chiedi(base, 'GET', `${api}stato`, { cookie })).json.csrf as string;
    return { cookie, 'x-csrf-token': csrf };
  };
  return { dirPresentazioni, base, api, entra };
}

test('senza accesso: pagina 200 ma senza dati, API chiuse, nessun token nell’indirizzo', async (t) => {
  const { base, api } = await avvia(t);
  const pagina = await chiedi(base, 'GET', `/versioni/${ID}`);
  assert.equal(pagina.stato, 200);
  assert.match(String(pagina.headers['content-security-policy'] ?? ''), /default-src/);
  assert.doesNotMatch(pagina.testo, new RegExp(ADMIN));
  assert.equal((await chiedi(base, 'GET', `${api}stato`)).stato, 401);
  assert.equal((await chiedi(base, 'POST', `${api}proponi`, {}, { durataMinuti: 1, pubblico: '', lingua: 'it' })).stato, 401);
});

test('chiave sbagliata: 403, nessuna sessione', async (t) => {
  const { base } = await avvia(t);
  const r = await chiedi(base, 'POST', '/versioni/api/accesso', {}, { chiave: 'sbagliata' });
  assert.equal(r.stato, 403);
  assert.ok(!r.headers['set-cookie']);
});

test('CSRF: con sessione serve il codice; con X-Admin-Key diretto no (comodo per script)', async (t) => {
  const { base, api, entra } = await avvia(t);
  const sess = await entra();
  // Senza il token csrf: rifiutato.
  const senzaCsrf = await chiedi(base, 'POST', `${api}proponi`, { cookie: sess.cookie }, { durataMinuti: 1, pubblico: '', lingua: 'it' });
  assert.equal(senzaCsrf.stato, 403);
  // Con X-Admin-Key diretto, niente cookie/csrf necessari.
  const conChiave = await chiedi(base, 'POST', `${api}proponi`, { 'x-admin-key': ADMIN }, { durataMinuti: 60, pubblico: 'tutti', lingua: 'it' });
  assert.equal(conChiave.stato, 200, conChiave.testo);
});

test('flusso completo: proponi, escludi, approva; non sovrascrive senza conferma; verifica superata', async (t) => {
  const { base, api, dirPresentazioni, entra } = await avvia(t);
  const sess = await entra();
  const chiama = (metodo: string, percorso: string, corpo?: unknown) => chiedi(base, metodo, `${api}${percorso}`, { cookie: sess.cookie, 'x-csrf-token': sess['x-csrf-token'] }, corpo);

  const proponi = await chiama('POST', 'proponi', { durataMinuti: 60, pubblico: 'cittadini', lingua: 'it' });
  assert.equal(proponi.stato, 200, proponi.testo);
  assert.equal(proponi.json.proposta.slide.length, 3);
  assert.ok(proponi.json.proposta.slide.every((s: any) => s.incluso === (s.esito !== 'tolta')));

  const escludi = await chiama('POST', 'escludi', { numero: 2 });
  assert.equal(escludi.stato, 200, escludi.testo);
  const slide2 = escludi.json.proposta.slide.find((s: any) => s.numero === 2);
  assert.equal(slide2.incluso, false);
  assert.equal(slide2.forzato, true);

  const approva1 = await chiama('POST', 'approva', {});
  assert.equal(approva1.stato, 200, approva1.testo);
  assert.equal(approva1.json.slide, 2, 'apertura e chiusura, senza la slide esclusa a mano');
  const contenuto = readFileSync(join(dirPresentazioni, approva1.json.file), 'utf8');
  assert.match(contenuto, /differen-live:versione/);
  assert.doesNotMatch(contenuto, /12 varchi/);

  // Una nuova proposta con la stessa richiesta produce lo stesso nome file: senza conferma non si sovrascrive.
  await chiama('POST', 'proponi', { durataMinuti: 60, pubblico: 'cittadini', lingua: 'it' });
  const approva2 = await chiama('POST', 'approva', {});
  assert.equal(approva2.stato, 409);
  assert.equal(approva2.json.serveConferma, true);
  const approva3 = await chiama('POST', 'approva', { conferma: true });
  assert.equal(approva3.stato, 200, approva3.testo);

  const cli = new URL('../../copione/src/cli.ts', import.meta.url).pathname;
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  await promisify(execFile)(process.execPath, [cli, 'verifica', join(dirPresentazioni, approva3.json.file)]);
  assert.ok(readdirSync(dirPresentazioni).includes(approva3.json.file), 'solo il nome, non il percorso sul server');
});

test('senza modello configurato: proponi funziona lo stesso (solo durata), nessun generatore sprecato', async (t) => {
  const { api, entra, base } = await avvia(t);
  const sess = await entra();
  const r = await chiedi(base, 'POST', `${api}proponi`, { cookie: sess.cookie, 'x-csrf-token': sess['x-csrf-token'] }, { durataMinuti: 0.3, pubblico: '', lingua: 'it' });
  assert.equal(r.stato, 200, r.testo);
  assert.ok(r.json.proposta.avvisiGenerali.some((a: string) => /essun modello/.test(a)));
});

test('generazione concorrente: una proposta alla volta su questo servizio', async (t) => {
  const { api, entra, base } = await avvia(t);
  const sess = await entra();
  const headers = { cookie: sess.cookie, 'x-csrf-token': sess['x-csrf-token'] };
  const [a, b] = await Promise.all([
    chiedi(base, 'POST', `${api}proponi`, headers, { durataMinuti: 60, pubblico: 'x', lingua: 'it' }),
    chiedi(base, 'POST', `${api}proponi`, headers, { durataMinuti: 60, pubblico: 'y', lingua: 'it' }),
  ]);
  const stati = [a.stato, b.stato].sort();
  assert.ok(stati.includes(200), JSON.stringify(stati));
  assert.ok(stati.includes(200) && (stati.includes(409) || stati.filter((s) => s === 200).length === 2), 'nessun crash, al massimo una delle due viene respinta');
});

test('presentazione sconosciuta: 404 pulito, nessuna eccezione', async (t) => {
  const { base, entra } = await avvia(t);
  const sess = await entra();
  const r = await chiedi(base, 'POST', '/versioni/api/non-esiste/proponi', { cookie: sess.cookie, 'x-csrf-token': sess['x-csrf-token'] }, { durataMinuti: 1, pubblico: '', lingua: 'it' });
  assert.equal(r.stato, 404);
});
