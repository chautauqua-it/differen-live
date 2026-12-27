// Pagina di gestione: accesso, avvio e chiusura della sala, link personali.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDeps } from '../src/serve.ts';
import { ArchivioLink } from '../src/gestioneApi.ts';
import { createHttpServer } from '../src/httpServer.ts';

const CHIAVE = 'c3'.repeat(24);
const ID = 'biblioteca-quartiere';

async function avvia(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gestione-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(new URL('../../examples/', import.meta.url).pathname, join(dir, 'presentazioni'), { recursive: true });
  const server = createHttpServer(buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a1'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: CHIAVE, DIFFEREN_LIVE_DATA_DIR: dir }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const chiedi = async (metodo: string, percorso: string, headers: Record<string, string> = {}, corpo?: unknown) => {
    const r = await fetch(base + percorso, { method: metodo, headers: { ...(corpo === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const testo = await r.text();
    let json: any;
    try { json = JSON.parse(testo); } catch { /* pagina */ }
    return { stato: r.status, testo, json, cookie: r.headers.get('set-cookie') ?? '' };
  };
  const api = (azione: string, corpo: unknown = {}) => chiedi('POST', `/gestione/api/${ID}/${azione}`, { 'x-admin-key': CHIAVE }, corpo);
  const mia = (r: { json: any }) => r.json.presentazioni.find((p: any) => p.id === ID);
  return { dir, base, chiedi, api, mia };
}

test('gestione: senza chiave nessun dato; cookie e codice anti-CSRF; uscita', async (t) => {
  const { chiedi } = await avvia(t);
  assert.equal((await chiedi('GET', '/gestione')).stato, 200);
  assert.equal((await chiedi('GET', '/gestione/api/stato')).stato, 401);
  assert.equal((await chiedi('POST', `/gestione/api/${ID}/avvia`, {}, {})).stato, 401);
  assert.equal((await chiedi('POST', '/gestione/api/accesso', {}, { chiave: 'sbagliata' })).stato, 403);
  assert.equal((await chiedi('POST', '/gestione/api/accesso', { origin: 'https://altrove.example' }, { chiave: CHIAVE })).stato, 403);
  const e = await chiedi('POST', '/gestione/api/accesso', { 'x-forwarded-proto': 'https' }, { chiave: CHIAVE });
  assert.match(e.cookie, /HttpOnly; SameSite=Strict; Secure/);
  const cookie = e.cookie.split(';')[0];
  assert.equal((await chiedi('POST', `/gestione/api/${ID}/avvia`, { cookie }, {})).stato, 403);
  assert.equal((await chiedi('POST', `/gestione/api/${ID}/avvia`, { cookie, 'x-csrf-token': e.json.csrf }, {})).stato, 200);
  await chiedi('POST', '/gestione/api/uscita', { cookie, 'x-csrf-token': e.json.csrf }, {});
  assert.equal((await chiedi('GET', '/gestione/api/stato', { cookie })).stato, 401);
});

test('gestione: apre la sala, non la sostituisce per sbaglio, la chiude davvero', async (t) => {
  const { base, chiedi, api, mia } = await avvia(t);
  const p = mia(await api('avvia'));
  for (const url of Object.values(p.live) as string[]) assert.equal((await chiedi('GET', url.replace(base, ''))).stato, 200, url);
  assert.equal((await api('avvia')).stato, 400);
  assert.equal(mia(await chiedi('GET', '/gestione/api/stato', { 'x-admin-key': CHIAVE })).live.relatore, p.live.relatore, 'la regia si ritrova riaprendo la pagina');
  assert.equal(mia(await api('chiudi')).live, null);
  assert.equal((await chiedi('GET', p.live.relatore.replace(base, ''))).stato, 404);
  assert.equal((await chiedi('GET', `/live/${ID}/eventi`)).stato, 404, 'l’ultima slide non resta pubblica');
  assert.equal((await chiedi('GET', mia(await api('prova')).prova.replace(base, ''))).stato, 200);
});

test('gestione: link personale creato, aperto, revocato senza toccare gli altri', async (t) => {
  const { dir, base, chiedi, api, mia } = await avvia(t);
  assert.equal((await api('link', { nome: '', giorni: 10 })).stato, 400);
  assert.equal((await api('link', { nome: 'x', giorni: 0 })).stato, 400);
  await api('link', { nome: 'Persona <b>Prova</b>', giorni: 10 });
  const [uno, due] = mia(await api('link', { nome: 'Persona <b>Prova</b>', giorni: 10 })).link;
  assert.notEqual(uno.id, due.id, 'stesso nome, link diversi');
  const apri = (l: any) => chiedi('GET', l.url.replace(base, ''), { accept: 'text/html' });
  assert.equal((await apri(uno)).stato, 200);
  assert.equal(statSync(join(dir, 'link.json')).mode & 0o777, 0o600);
  assert.ok(!readFileSync(join(dir, 'link.json'), 'utf8').includes(uno.url.split('/p/')[1]), 'il link non è sul disco');
  assert.equal(mia(await api('revoca', { link: uno.id })).link[0].url, undefined);
  assert.equal((await apri(uno)).stato, 410);
  assert.equal((await apri(due)).stato, 200);
  assert.equal((await api('revoca', { link: 'altro' })).stato, 400);
});

test('gestione: i link scaduti spariscono anche dal disco', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gestione-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'link.json');
  const a = new ArchivioLink(file);
  a.aggiungi({ id: 'v', nome: 'Vecchio', presentationId: 'p', creato: '', scade: '2020-01-01T00:00:00Z' });
  a.pulisci();
  assert.doesNotMatch(readFileSync(file, 'utf8'), /Vecchio/);
});
