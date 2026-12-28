// Il contratto di LENTI.md, provato da un client che non è un browser: solo
// node:http, nessun cookie, nessuna pagina, token nell'intestazione.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as aspetta } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { inRighe } from '../src/lenti.ts';
import { LiveRegistry } from '../src/live.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { DURATA_PAROLA_MS } from '../src/schermi.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN = 'chiave-di-prova-lenti-non-reale-123';
type Dati = Record<string, any>;

async function banco(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-app-'));
  const mazzo = '# Uno\n\nPUBBLICO uno.\n\n<!-- Una nota abbastanza lunga da occupare due righe -->\n\n---\n\nPUBBLICO due.\n\n<!-- Seconda nota -->\n';
  const registro = new LiveRegistry();
  const server = createHttpServer({
    secret: 'irrilevante-qui-ma-lunga-abbastanza-si', store: new RevocationStore(join(dir, 'r.json')), log: new AccessLog(join(dir, 'a.jsonl')),
    presentations: new InMemoryPresentationSource({ alfa: mazzo }), liveRegistry: registro, adminKey: ADMIN, schermi: { battitoMs: 200 },
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const { port } = server.address() as AddressInfo;

  const apri = (metodo: string, path: string, headers: Record<string, string>, corpo?: unknown) => new Promise<IncomingMessage>((ok, no) => {
    const testo = corpo === undefined ? undefined : JSON.stringify(corpo);
    request({ port, host: '127.0.0.1', method: metodo, path, agent: false, headers: { ...headers, ...(testo ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(testo) } : {}) } }, ok).on('error', no).end(testo);
  });
  const chiama = async (metodo: string, path: string, headers: Record<string, string> = {}, corpo?: unknown): Promise<Dati> => {
    const r = await apri(metodo, path, headers, corpo);
    let testo = '';
    for await (const pezzo of r) testo += pezzo;
    return { stato: r.statusCode, cookie: r.headers['set-cookie'], ...JSON.parse(testo) };
  };
  /** Un lettore SSE minimo, come lo scriverebbe un'app. */
  const eventi = async (token: string, coda = '') => {
    const r = await apri('GET', `/lenti/api/v1/eventi${coda}`, { authorization: `Bearer ${token}` });
    assert.equal(r.statusCode, 200);
    const tutti: Dati[] = [];
    let chiuso = false;
    let resto = '';
    r.setEncoding('utf8').on('data', (d: string) => {
      const blocchi = (resto + d).split('\n\n');
      resto = blocchi.pop()!;
      for (const b of blocchi) if (b.startsWith('data: ')) tutti.push(JSON.parse(b.slice(6)));
    }).on('end', () => { chiuso = true; });
    const fino = async (vero: (e: Dati) => boolean): Promise<Dati> => {
      for (let i = 0; i < 500; i += 1) {
        const e = tutti.at(-1);
        if (e && vero(e)) return e;
        await aspetta(20);
      }
      throw new Error(`mai arrivato; ultimo: ${JSON.stringify(tutti.at(-1))}`);
    };
    return { tutti, fino, chiuso: () => chiuso, via: () => r.destroy() };
  };
  const { regiaToken } = await chiama('POST', '/live/alfa/sessione', { 'x-admin-key': ADMIN }, {});
  const regia = (corpo: unknown) => chiama('POST', '/live/alfa/lenti', { 'x-regia-token': regiaToken }, corpo);
  return { chiama, eventi, regia, registro };
}
const con = (token: string) => ({ authorization: `Bearer ${token}` });

test('app: codice, attesa, parola, appunti, frecce, revoca, tutto senza cookie', async (t) => {
  const { chiama, eventi, regia, registro } = await banco(t);
  const nata = await chiama('POST', '/lenti/api/v1/codice', {}, {});
  assert.deepEqual([nata.stato, nata.v, nata.ok, nata.cookie], [200, 1, true, undefined]);
  assert.match(nata.token, /^[\w-]{43}$/);
  const flusso = await eventi(nata.token, '?colonne=20');
  assert.equal((await flusso.fino((e) => e.fase === 'attesa')).codice, nata.codice);
  assert.equal((await chiama('POST', '/lenti/api/v1/comando', con(nata.token), { azione: 'avanti' })).stato, 404);

  const { abbinato } = await regia({ azione: 'abbina', codice: nata.codice });
  assert.equal((await flusso.fino((e) => e.fase === 'parola')).parola, abbinato.parola);
  assert.equal(flusso.tutti.some((e) => e.righe), false, 'nessun appunto prima della parola');
  const vista = await flusso.fino((e) => e.fase === 'sala');
  assert.ok(DURATA_PAROLA_MS < 10_000);
  assert.deepEqual(Object.keys(vista).sort(), ['adesso', 'fase', 'frecce', 'inizio', 'poi', 'punto', 'righe', 'v']);
  assert.deepEqual(vista.righe, ['Una nota abbastanza', 'lunga da occupare', 'due righe']);
  assert.deepEqual([vista.punto, vista.poi, vista.frecce, vista.inizio], [0, 'Seconda nota', false, registro.get('alfa')!.startedAt.getTime()]);
  assert.ok(Math.abs(vista.adesso - Date.now()) < 2000);
  assert.doesNotMatch(JSON.stringify(flusso.tutti), /PUBBLICO/);

  assert.equal((await chiama('POST', '/lenti/api/v1/comando', con(nata.token), { azione: 'avanti' })).stato, 403);
  await regia({ azione: 'permesso', id: abbinato.id, frecce: true });
  await flusso.fino((e) => e.frecce);
  assert.equal((await chiama('POST', '/lenti/api/v1/comando', con(nata.token), { azione: 'avanti' })).stato, 200);
  assert.deepEqual((await flusso.fino((e) => e.punto === 1)).righe, ['Seconda nota']);
  assert.equal((await chiama('POST', '/lenti/api/v1/comando', con(nata.token), { azione: 'salta' })).stato, 400);
  assert.deepEqual((await chiama('GET', '/lenti/api/v1/stato', con(nata.token))).righe, ['Seconda nota']);

  await regia({ azione: 'revoca', id: abbinato.id });
  await flusso.fino((e) => e.fase === 'fine');
  await aspetta(300);
  assert.equal(flusso.chiuso(), true, 'detta la fine, il flusso si chiude');
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', con(nata.token))).stato, 401);
});

test('app: caduta la rete si riprende con lo stesso token, senza un codice nuovo', async (t) => {
  const { chiama, eventi, regia } = await banco(t);
  const { token, codice } = await chiama('POST', '/lenti/api/v1/codice', {}, {});
  const primo = await eventi(token);
  await regia({ azione: 'abbina', codice });
  primo.via();
  const secondo = await eventi(token);
  assert.notEqual((await secondo.fino(() => true)).fase, 'attesa');
  secondo.via();
});

test('app: voti e domande non mandano nulla; l’evento resta piccolo', async (t) => {
  const { chiama, eventi, regia, registro } = await banco(t);
  const { token, codice } = await chiama('POST', '/lenti/api/v1/codice', {}, {});
  await regia({ azione: 'abbina', codice });
  const flusso = await eventi(token);
  await flusso.fino((e) => e.fase === 'sala');
  const prima = flusso.tutti.length;
  const s = registro.get('alfa')!;
  s.openPoll('DOMANDA?', ['a', 'b']);
  for (let i = 0; i < 100; i += 1) s.vote(`p${i}`, 0);
  await aspetta(60);
  assert.ok(flusso.tutti.length - prima <= 2, 'al più un battito, non un evento per voto');
  assert.ok(JSON.stringify(flusso.tutti.at(-1)).length < 300);
  flusso.via();
});

test('app: token solo nell’intestazione, mai da un altro sito, e non è un cookie né un link', async (t) => {
  const { chiama } = await banco(t);
  const { token } = await chiama('POST', '/lenti/api/v1/codice', {}, {});
  const altrove = { origin: 'https://altrove.example' };
  assert.equal((await chiama('POST', '/lenti/api/v1/codice', altrove, {})).stato, 403);
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', { ...con(token), ...altrove })).stato, 403);
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', { ...con(token), 'sec-fetch-site': 'cross-site' })).stato, 403);
  assert.equal((await chiama('GET', `/lenti/api/v1/stato?token=${token}`)).stato, 401);
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', { cookie: `differen_live_lenti=${token}` })).stato, 401);
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', con('x'.repeat(43)))).stato, 401);
  assert.equal((await chiama('POST', '/lenti/api/v1/comando', { cookie: `differen_live_lenti=${token}` }, { azione: 'avanti' })).stato, 401);
  assert.equal((await chiama('GET', '/lenti/api/v1/codice')).stato, 405);
  for (const colonne of ['0', '11', '121', 'x', '20.5']) assert.equal((await chiama('GET', `/lenti/api/v1/stato?colonne=${colonne}`, con(token))).stato, 400, colonne);
  assert.equal((await chiama('GET', '/lenti/api/v1/stato', con(token))).fase, 'attesa');
});

test('inRighe: mai oltre la misura, nessuna lettera persa, gli a capo restano', () => {
  const testo = `Prima riga.\n\n${'parola '.repeat(40)}\n${'x'.repeat(100)} 👓👓 fine`;
  for (const colonne of [12, 32, 120]) {
    const righe = inRighe(testo, colonne);
    assert.ok(righe.every((r) => r.length > 0 && Array.from(r).length <= colonne), String(colonne));
    assert.equal(righe.join('').replace(/\s/g, ''), testo.replace(/\s/g, ''));
    assert.ok(righe[0] === 'Prima riga.');
  }
  assert.deepEqual(inRighe(' \n ', 20), []);
});

test('LENTI.md descrive la versione e tutti i campi che il servizio manda', () => {
  const doc = readFileSync(new URL('../../LENTI.md', import.meta.url), 'utf8');
  assert.match(doc, /"v": 1/);
  for (const parola of ['codice', 'attesa', 'parola', 'sala', 'fine', 'righe', 'poi', 'inizio', 'adesso', 'frecce', 'punto', 'colonne', 'Authorization', '401', '403', '404', '429', '503']) assert.ok(doc.includes(parola), parola);
});
