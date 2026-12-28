// Manutenzione: durante un aggiornamento nessuno apre sale, tranne chi aggiorna.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHttpServer } from '../src/httpServer.ts';
import { DURATA_MANUTENZIONE_MS, INTESTAZIONE_PROVA, MESSAGGIO_MANUTENZIONE, Manutenzione, manutenzioneAllAvvio } from '../src/manutenzione.ts';
import { buildDeps } from '../src/serve.ts';

const CHIAVE = 'c3'.repeat(24);
const ID = 'biblioteca-quartiere';
const QUI = '/gestione/api/manutenzione';
const attendi = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function avvia(t: TestContext, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'manutenzione-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(new URL('../../examples/', import.meta.url).pathname, join(dir, 'presentazioni'), { recursive: true });
  const deps = buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a1'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: CHIAVE, DIFFEREN_LIVE_DATA_DIR: dir, ...env });
  const server = createHttpServer(deps);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const porta = (server.address() as AddressInfo).port;
  // node:http e non fetch: qui serve scegliere anche Host.
  const manda = (metodo: string, percorso: string, headers: Record<string, string> = {}, corpo?: unknown) => {
    let invia!: (resto?: string) => void;
    const esito = new Promise<{ stato: number; json: any; headers: Record<string, unknown> }>((risolvi, rifiuta) => {
      const r = request({ host: '127.0.0.1', port: porta, method: metodo, path: percorso, headers: { 'x-admin-key': CHIAVE, ...(metodo === 'POST' ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
        let testo = '';
        res.on('data', (d) => { testo += d; });
        res.on('end', () => {
          let json: any;
          try { json = JSON.parse(testo); } catch { /* pagina */ }
          risolvi({ stato: res.statusCode!, json, headers: res.headers });
        });
      });
      r.on('error', rifiuta);
      if (corpo === 'a pezzi') {
        r.write('{');
        invia = () => r.end('}');
      } else r.end(metodo === 'POST' ? JSON.stringify(corpo ?? {}) : undefined);
    });
    return Object.assign(esito, { finisci: () => invia() });
  };
  const comanda = (azione: string, headers = {}) => manda('POST', QUI, headers, { azione });
  const apri = (headers = {}) => manda('POST', `/gestione/api/${ID}/avvia`, headers);
  return { deps, manda, comanda, apri };
}

test('manutenzione: da accesa non si aprono sale né si collegano schermi e lenti; da spenta sì', async (t) => {
  const { manda, comanda, apri } = await avvia(t);
  assert.equal((await comanda('entra')).stato, 200);
  const chiuse = [`/gestione/api/${ID}/avvia`, `/gestione/api/${ID}/prova`, `/live/${ID}/sessione`, `/prova/${ID}/sessione`, '/schermo/api/entra', '/schermo/api/collega', '/lenti/api/entra', '/lenti/api/v1/codice'];
  for (const p of chiuse) {
    const r = await manda('POST', p, { origin: 'http://127.0.0.1', host: '127.0.0.1' });
    assert.equal(r.stato, 503, p);
    assert.equal(r.json.message, MESSAGGIO_MANUTENZIONE, p);
    assert.equal(r.headers['retry-after'], '30', p);
  }
  const stato = await manda('GET', '/gestione/api/stato');
  assert.equal(stato.json.manutenzione, true);
  assert.ok(stato.json.presentazioni.every((p: any) => p.live === null && p.prova === null));
  assert.equal((await comanda('esci')).stato, 200);
  assert.equal((await manda('GET', '/gestione/api/stato')).json.manutenzione, false);
  for (const p of chiuse.filter((x) => !x.endsWith('collega'))) assert.equal((await manda('POST', p, { origin: 'http://127.0.0.1', host: '127.0.0.1' })).stato, 200, p);
  assert.equal((await apri()).stato, 400, 'già aperta');
});

test('manutenzione: non si accende con una sala aperta, dal vivo o di prova, e la sala resta viva', async (t) => {
  const { deps, manda, comanda, apri } = await avvia(t);
  await apri();
  const no = await comanda('entra');
  assert.equal(no.stato, 409);
  assert.deepEqual(no.json.sale, [ID]);
  assert.equal(no.json.attiva, false);
  assert.ok(deps.liveRegistry.get(ID));
  await manda('POST', `/gestione/api/${ID}/chiudi`);
  await manda('POST', `/gestione/api/${ID}/prova`);
  assert.equal((await comanda('entra')).stato, 409);
  await manda('POST', `/prova/${ID}/revoca`);
  assert.equal((await comanda('entra')).stato, 200);
});

test('manutenzione: un’apertura cominciata prima e finita dopo è rifiutata, e intanto risulta in corso', async (t) => {
  const { deps, manda, comanda } = await avvia(t);
  const lenta = manda('POST', `/gestione/api/${ID}/avvia`, { 'transfer-encoding': 'chunked' }, 'a pezzi');
  while ((await manda('GET', QUI)).json.inCorso !== 1) await attendi(5);
  const entrata = await comanda('entra');
  assert.equal(entrata.stato, 200);
  assert.equal(entrata.json.inCorso, 1);
  lenta.finisci();
  assert.equal((await lenta).stato, 503);
  assert.equal(deps.liveRegistry.get(ID), undefined);
  while ((await manda('GET', QUI)).json.inCorso !== 0) await attendi(5);
});

test('manutenzione: un flusso di eventi aperto non conta come richiesta in corso', async (t) => {
  const { manda, comanda, apri } = await avvia(t);
  const { prova } = (await comanda('entra')).json;
  await apri({ [INTESTAZIONE_PROVA]: prova });
  const flusso = manda('GET', `/live/${ID}/eventi`);
  await attendi(50);
  assert.equal((await manda('GET', QUI)).json.inCorso, 0);
  await comanda('esci');
  void flusso.catch(() => undefined);
});

test('manutenzione: il comando vale solo con la chiave e solo da questa macchina, non passando da un proxy', async (t) => {
  const { deps, manda, comanda } = await avvia(t);
  for (const h of [{ 'x-forwarded-for': '127.0.0.1' }, { 'x-real-ip': '127.0.0.1' }, { 'x-forwarded-proto': 'https' }, { forwarded: 'for=127.0.0.1' }, { host: 'live.example.org' }, { host: '127.0.0.1.example.org' }]) {
    assert.equal((await comanda('entra', h)).stato, 404, JSON.stringify(h));
    assert.equal((await manda('GET', QUI, h)).stato, 404);
  }
  assert.equal((await comanda('entra', { 'x-admin-key': '' })).stato, 401);
  assert.equal((await comanda('entra', { 'x-admin-key': 'sbagliata' })).stato, 401);
  assert.equal((await comanda('entra', { origin: 'https://altrove.example' })).stato, 403);
  assert.equal((await comanda('altro')).stato, 400);
  assert.equal(deps.manutenzione!.attiva, false);
});

test('manutenzione: solo chi ha il lasciapassare apre la sala di prova; uscendo quella sala si chiude', async (t) => {
  const { deps, manda, comanda, apri } = await avvia(t);
  const { prova } = (await comanda('entra')).json;
  assert.equal((await apri({ [INTESTAZIONE_PROVA]: 'x'.repeat(43) })).stato, 503);
  assert.equal((await apri({ [INTESTAZIONE_PROVA]: prova })).stato, 200);
  assert.equal((await manda('POST', '/lenti/api/v1/codice', { [INTESTAZIONE_PROVA]: prova })).stato, 200);
  const ancora = await comanda('entra');
  assert.equal(ancora.stato, 200, 'rinnovare si può anche con la propria sala aperta');
  assert.equal(ancora.json.prova, prova);
  await comanda('esci');
  assert.equal(deps.liveRegistry.get(ID), undefined);
  await apri();
  const vera = deps.liveRegistry.get(ID);
  await comanda('esci');
  assert.equal(deps.liveRegistry.get(ID), vera, 'uscire due volte non tocca una sala vera');
  assert.equal((await comanda('entra')).stato, 409);
  assert.equal((await apri({ [INTESTAZIONE_PROVA]: prova })).stato, 400);
});

test('manutenzione: finisce da sola, e rinnovarla sposta la fine', async (t) => {
  const { deps } = await avvia(t);
  const m = new Manutenzione(deps.liveRegistry);
  m.entra(60);
  await attendi(30);
  m.entra(200);
  await attendi(80);
  assert.equal(m.attiva, true);
  assert.ok(m.restaMs > 0 && m.restaMs < 200);
  await attendi(200);
  assert.equal(m.attiva, false);
  assert.equal(m.restaMs, 0);
});

test('manutenzione: all’avvio vale il file, ma mai oltre la sua durata', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'manutenzione-file-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'manutenzione');
  const { deps, apri } = await avvia(t, { DIFFEREN_LIVE_MANUTENZIONE_FILE: file });
  assert.equal(deps.manutenzione!.attiva, false, 'il file non c’è');
  assert.equal((await apri()).stato, 200);
  const prova = (minutiFa: number) => {
    utimesSync(file, new Date(), new Date(Date.now() - minutiFa * 60_000));
    const m = new Manutenzione(buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a1'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: CHIAVE, DIFFEREN_LIVE_DATA_DIR: dir }).liveRegistry);
    manutenzioneAllAvvio(m, file);
    const resta = m.restaMs;
    m.esci();
    return resta;
  };
  writeFileSync(file, '');
  assert.ok(prova(0) > DURATA_MANUTENZIONE_MS - 5000);
  const resta = prova(10);
  assert.ok(resta > 4 * 60_000 && resta <= 5 * 60_000, 'conta dal file, non dalla partenza');
  assert.equal(prova(16), 0);
  assert.equal(prova(-60), 0, 'una data futura non chiude per sempre');
  const nuovo = await avvia(t, { DIFFEREN_LIVE_MANUTENZIONE_FILE: file });
  assert.equal(nuovo.deps.manutenzione!.attiva, false, 'la data futura vale anche qui');
  utimesSync(file, new Date(), new Date());
  const chiuso = await avvia(t, { DIFFEREN_LIVE_MANUTENZIONE_FILE: file });
  assert.equal((await chiuso.apri()).stato, 503);
  await chiuso.comanda('esci');
  assert.equal((await chiuso.apri()).stato, 200);
});

test('manutenzione: la pagina di gestione riconosce il rifiuto dal testo del suo avviso', () => {
  const pagina = readFileSync(new URL('../src/gestionePagina.html', import.meta.url), 'utf8');
  assert.equal(/<p id="manutenzione"[^>]*hidden>([^<]*)<\/p>/.exec(pagina)?.[1], MESSAGGIO_MANUTENZIONE);
});
