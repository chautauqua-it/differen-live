// Vista lenti: logica (lenti.ts) e percorso HTTP intero. Punti chiave da
// provare, anche negati (vedi MANDATO/THREAT-MODEL): gli appunti/le note
// non escono mai senza un link valido; il link si revoca e scade con la
// sala; le frecce funzionano solo se il link lo permette; niente token di
// regia, domande o slide nel contenuto esposto.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as aspetta } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { LiveRegistry, LiveSession } from '../src/live.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { GestoreLenti, MAX_LENTI_PER_SALA, vistaLentiDi } from '../src/lenti.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN_KEY = 'chiave-di-prova-lenti-non-reale-123';

function sala(id = 'a', ttl?: number): LiveSession {
  const slides = [
    { index: 0, title: 'Apertura', text: 'Testo pubblico uno', notes: ['PUNTO-SEGRETO uno', 'seconda riga'] },
    { index: 1, title: 'Centro', text: 'Testo pubblico due', notes: ['PUNTO-SEGRETO due'] },
  ];
  return new LiveSession({ presentationId: id, slides, regiaToken: `token-${id}`, regiaTokenTtlMs: ttl });
}

test('vistaLentiDi: solo le note correnti, mai il testo pubblico/HTML/domande', () => {
  const s = sala();
  const g = new GestoreLenti();
  const lente = g.crea(s, false)!;
  const vista = vistaLentiDi(s, lente);
  assert.deepEqual(vista.corrente, ['PUNTO-SEGRETO uno', 'seconda riga']);
  assert.equal(vista.frecce, false);
  assert.deepEqual(Object.keys(vista).sort(), ['corrente', 'fine', 'frecce', 'prossimo', 'punto', 'tempoSecondi', 'titolo']);
});

test('revoca: il link smette di funzionare subito, la sala continua', () => {
  const s = sala();
  const g = new GestoreLenti();
  const lente = g.crea(s, true)!;
  assert.ok(g.daToken(lente.token));
  assert.equal(g.revoca(s, lente.id), true);
  assert.equal(g.daToken(lente.token), undefined);
  // Revocare due volte non è un errore interno, solo un no-op.
  assert.equal(g.revoca(s, lente.id), false);
});

test('scadenza: muore con la regia, non prima', async () => {
  const s = sala('breve', 40);
  const g = new GestoreLenti();
  const lente = g.crea(s, false)!;
  assert.ok(g.daToken(lente.token));
  await aspetta(90);
  assert.equal(g.daToken(lente.token), undefined);
});

test('sala chiusa o regia revocata: ogni lente della sala muore con essa', () => {
  const registro = new LiveRegistry();
  const g = new GestoreLenti();
  for (const [nome, fine] of [
    ['chiusa', (s: LiveSession) => registro.delete(s.presentationId)],
    ['revocata', (s: LiveSession) => s.revokeRegiaToken()],
  ] as const) {
    const s = registro.create({ presentationId: nome, slides: [{ index: 0, text: 'x', notes: ['segreto'] }], regiaToken: 't' });
    const lente = g.crea(s, false)!;
    assert.ok(g.daToken(lente.token), nome);
    fine(s);
    assert.equal(g.daToken(lente.token), undefined, nome);
  }
});

test('limite per sala: oltre MAX_LENTI_PER_SALA, nessun altro link', () => {
  const s = sala();
  const g = new GestoreLenti();
  for (let i = 0; i < MAX_LENTI_PER_SALA; i += 1) assert.ok(g.crea(s, false));
  assert.equal(g.crea(s, false), undefined);
});

test('avanti/indietro: solo se il link è stato creato con quel permesso', () => {
  const s = sala();
  const g = new GestoreLenti();
  const soloLettura = g.crea(s, false)!;
  const conFrecce = g.crea(s, true)!;
  assert.equal(soloLettura.frecce, false);
  assert.equal(conFrecce.frecce, true);
});

// --- HTTP -----------------------------------------------------------------

interface Banco {
  base: string;
  apri(id: string): Promise<string>;
}

async function conServer(fn: (b: Banco) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-lenti-'));
  const registro = new LiveRegistry();
  const mazzo = `# Uno\n\nTesto pubblico uno.\n\n<!-- PUNTO-SEGRETO uno -->\n\n---\n\n## Due\n\nTesto pubblico due.\n\n<!-- PUNTO-SEGRETO due -->\n`;
  const server = createHttpServer({
    secret: 'irrilevante-qui-ma-lunga-abbastanza-si', store: new RevocationStore(join(dir, 'revoche.json')), log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new InMemoryPresentationSource({ alfa: mazzo }), liveRegistry: registro, adminKey: ADMIN_KEY, sseHeartbeatMs: 20000,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn({ base, apri: async (id) => (await (await fetch(`${base}/live/${id}/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } })).json()).regiaToken });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

async function primoEvento(url: string): Promise<Record<string, unknown>> {
  const risposta = await fetch(url, { headers: { accept: 'text/event-stream' } });
  const reader = risposta.body!.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  const testo = new TextDecoder().decode(value);
  const m = /^data: (.*)$/m.exec(testo);
  return JSON.parse(m![1]);
}

test('HTTP: senza token di regia non si crea nessun link lenti', async () => {
  await conServer(async ({ base, apri }) => {
    await apri('alfa');
    const senzaToken = await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ azione: 'crea' }) });
    assert.equal(senzaToken.status, 403);
    const tokenSbagliato = await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': 'non-quello-giusto' }, body: JSON.stringify({ azione: 'crea' }) });
    assert.equal(tokenSbagliato.status, 403);
  });
});

test('HTTP: la regia crea un link, la pagina/SSE mostrano solo le note correnti, mai le slide pubbliche o il token', async () => {
  await conServer(async ({ base, apri }) => {
    const regiaToken = await apri('alfa');
    const crea = await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea', frecce: false }) });
    assert.equal(crea.status, 200);
    const { lenti } = await crea.json();
    assert.equal(lenti.length, 1);
    const url: string = lenti[0].url;
    assert.doesNotMatch(url, new RegExp(regiaToken));

    const pagina = await fetch(url);
    assert.equal(pagina.status, 200);
    const html = await pagina.text();
    assert.doesNotMatch(html, /PUNTO-SEGRETO/);
    assert.doesNotMatch(html, new RegExp(regiaToken));

    const stato = await primoEvento(`${url}/eventi`);
    assert.deepEqual(stato.corrente, ['PUNTO-SEGRETO uno']);
    assert.equal(stato.frecce, false);
    assert.equal(JSON.stringify(stato).includes('Testo pubblico'), false, 'mai il testo pubblico della slide: solo le note');
  });
});

test('HTTP: le frecce funzionano solo con il permesso, e cambiano davvero il punto visto dalla lente', async () => {
  await conServer(async ({ base, apri }) => {
    const regiaToken = await apri('alfa');
    const senzaFrecce = await (await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea', frecce: false }) })).json();
    const urlSenza: string = senzaFrecce.lenti[0].url;
    const negato = await fetch(`${urlSenza}/comando`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ azione: 'avanti' }) });
    assert.equal(negato.status, 403);

    const conFrecce = await (await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea', frecce: true }) })).json();
    const urlCon: string = conFrecce.lenti[1].url;
    const concesso = await fetch(`${urlCon}/comando`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ azione: 'avanti' }) });
    assert.equal(concesso.status, 200);
    const stato = await primoEvento(`${urlCon}/eventi`);
    assert.deepEqual(stato.corrente, ['PUNTO-SEGRETO due'], 'la sala è davvero avanzata');
  });
});

test('HTTP: la regia revoca, il link smette subito di rispondere', async () => {
  await conServer(async ({ base, apri }) => {
    const regiaToken = await apri('alfa');
    const creato = await (await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea' }) })).json();
    const { id, url } = creato.lenti[0];
    assert.equal((await fetch(url)).status, 200);
    const revoca = await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'revoca', id }) });
    assert.equal(revoca.status, 200);
    assert.equal((await fetch(url)).status, 404);
    const stato = await primoEvento(`${url}/eventi`);
    assert.equal(stato.fine, true);
  });
});

test('HTTP: la sala si chiude -> il link lenti smette di funzionare', async () => {
  await conServer(async ({ base, apri }) => {
    const regiaToken = await apri('alfa');
    const creato = await (await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea' }) })).json();
    const { url } = creato.lenti[0];
    const chiudi = await fetch(`${base}/live/alfa/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY, 'content-type': 'application/json' }, body: '{}' });
    assert.ok(chiudi.ok);
    // Riaprire la sala rigenera un token di regia diverso: il vecchio link non vale più.
    assert.equal((await fetch(url)).status, 404);
  });
});

test('HTTP: un link lenti non è né uno schermo né un link personale: rotte estranee restano 404', async () => {
  await conServer(async ({ base, apri }) => {
    const regiaToken = await apri('alfa');
    const creato = await (await fetch(`${base}/live/alfa/lenti`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken, origin: base }, body: JSON.stringify({ azione: 'crea' }) })).json();
    const { id } = creato.lenti[0];
    assert.equal((await fetch(`${base}/lenti/${id}`)).status, 404, 'id interno, non il token: non deve aprire nulla');
    assert.notEqual((await fetch(`${base}/p/${id}`)).status, 200);
  });
});
