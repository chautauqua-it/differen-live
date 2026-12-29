// La mano di chi presenta: motore, canale SSE a parte, permessi, schermi collegati.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';

import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { applyLiveCommand, LiveRegistry, LiveSession } from '../src/live.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { GestoreSchermi } from '../src/schermi.ts';
import { Mano, MAX_COORDINATE_MESSAGGIO, MAX_TRATTI, SENZA_MANO, type MessaggioMano } from '../src/mano.ts';

const TRATTO = { id: 't1', penna: 'penna', da: 0, punti: [10, 20, 30, 40] };
const sessione = () => new LiveSession({
  presentationId: 'p', regiaToken: 'tok',
  slides: ['Uno', 'Due', 'Tre'].map((title, index) => ({ index, title, text: `Testo ${title}`, notes: [`RISERVATA ${title}`] })),
});

test('inchiostro: ogni slide ha il suo, si ritrova tornando, si annulla e si pulisce', () => {
  const s = sessione();
  assert.ok(s.mano.applica({ tratto: TRATTO }).ok);
  assert.ok(s.mano.applica({ tratto: { ...TRATTO, id: 't2', penna: 'evidenziatore' } }).ok);
  s.next();
  assert.deepEqual(s.mano.stato().tratti, []);
  s.prev();
  assert.deepEqual(s.mano.stato().tratti.map((t) => t.id), ['t1', 't2']);
  s.mano.applica({ annulla: true });
  assert.deepEqual(s.mano.stato().tratti.map((t) => t.id), ['t1']);
  s.mano.applica({ cancella: true });
  assert.deepEqual(s.mano.stato().tratti, []);
});

test('un tratto cresce a pezzi; rimandare un pezzo non lo raddoppia, saltarne uno si rifiuta', () => {
  const m = new Mano({});
  const punti = () => m.stato().tratti[0].punti;
  m.applica({ tratto: TRATTO });
  m.applica({ tratto: { ...TRATTO, da: 4, punti: [50, 60] } });
  m.applica({ tratto: { ...TRATTO, da: 4, punti: [50, 60] } });
  assert.deepEqual(punti(), [10, 20, 30, 40, 50, 60]);
  assert.equal(m.applica({ tratto: { ...TRATTO, da: 10, punti: [1, 1] } }).ok, false);
  // Raddrizzato: si riscrive da capo e la coda vecchia sparisce.
  m.applica({ tratto: { ...TRATTO, punti: [0, 0, 9, 9] } });
  assert.deepEqual(punti(), [0, 0, 9, 9]);
});

test('limiti e valori rotti: rifiutati senza cambiare niente, le coordinate restano nel foglio', () => {
  const m = new Mano({});
  for (const corpo of [
    {}, { punta: { tipo: 'bomba', x: 1, y: 1 } }, { punta: { tipo: 'laser', x: 'a', y: 1 } }, { punta: [] }, { sipario: 'rosso' }, { tratto: null },
    { tratto: { ...TRATTO, id: '<b>' } }, { tratto: { ...TRATTO, penna: 'x"onload' } }, { tratto: { ...TRATTO, punti: [1] } }, { tratto: { ...TRATTO, punti: [1, null] } },
    { tratto: { ...TRATTO, punti: Array(MAX_COORDINATE_MESSAGGIO + 2).fill(1) } }, { tratto: { ...TRATTO, da: -2 } }, { tratto: { ...TRATTO, da: 0.5 } },
  ]) assert.equal(m.applica(corpo as Record<string, unknown>).ok, false, JSON.stringify(corpo).slice(0, 80));
  assert.equal(m.rev(), '0');
  m.applica({ tratto: { ...TRATTO, punti: [-50, 5000, 1e9, 3.6] } });
  assert.deepEqual(m.stato().tratti[0].punti, [0, 1080, 1920, 4]);

  const pieno = new Mano({});
  for (let i = 0; i < MAX_TRATTI; i += 1) assert.ok(pieno.applica({ tratto: { ...TRATTO, id: `n${i}` } }).ok);
  assert.equal(pieno.applica({ tratto: { ...TRATTO, id: 'troppo' } }).ok, false);

  // Il tetto della sala vale su tutte le slide insieme, e pulire libera davvero lo spazio.
  const sala = new Mano({});
  const mille = Array(1000).fill(7);
  let entrati = 0;
  for (let s = 0; s < 20; s += 1) {
    sala.cambiaSlide({ s });
    for (let k = 0; k < 12; k += 1) if (sala.applica({ tratto: { ...TRATTO, id: `k${k}`, punti: mille } }).ok) entrati += 1;
  }
  assert.equal(entrati, 120);
  sala.cambiaSlide({});
  assert.equal(sala.applica({ tratto: TRATTO }).ok, false);
});

test('sipario: «Avanti» lo alza e resta sulla stessa slide, il tocco dopo prosegue', () => {
  const s = sessione();
  assert.ok(s.mano.applica({ sipario: 'nero' }).ok);
  assert.equal(s.perAscolto().deviazione, true, 'al buio la regia che ascolta non si muove da sola');
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(s.mano.sipario, null);
  assert.equal(s.viewerSnapshot().currentIndex, 0);
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(s.viewerSnapshot().currentIndex, 1);
});

test('la punta non tocca lo stato: nessuna revisione, nessun nuovo snapshot', () => {
  const s = sessione();
  let cambi = 0;
  const visti: (MessaggioMano | undefined)[] = [];
  s.on('change', () => { cambi += 1; });
  s.mano.on('mano', (m) => visti.push(m));
  s.mano.applica({ punta: { tipo: 'laser', x: 5, y: 6 } });
  s.mano.applica({ punta: null });
  assert.deepEqual(visti, [{ punta: { tipo: 'laser', x: 5, y: 6 } }, { punta: null }]);
  assert.equal(cambi, 0);
  assert.equal(s.mano.rev(), '0');
});

// --- Via HTTP ---------------------------------------------------------------

async function conServer(fn: (base: string, registro: LiveRegistry) => Promise<void>, extra: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-mano-'));
  const liveRegistry = new LiveRegistry();
  const server = createHttpServer({
    secret: 'irrilevante-qui', store: new RevocationStore(join(dir, 'r.json')), log: new AccessLog(join(dir, 'a.jsonl')),
    presentations: new InMemoryPresentationSource({ p: '# Uno\n\nTesto.\n\n<!-- RISERVATA -->\n\n---\n\n## Due\n\nAltro.\n' }),
    liveRegistry, adminKey: 'chiave-di-prova-non-reale-000000', ...extra,
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(base, liveRegistry);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
}

async function apri(base: string): Promise<string> {
  const r = await fetch(`${base}/live/p/sessione`, { method: 'POST', headers: { 'x-admin-key': 'chiave-di-prova-non-reale-000000' } });
  return (await r.json()).regiaToken;
}

/** Raccoglie gli eventi di uno stream finché `basta` è vero, poi lo chiude. */
async function ascolta(url: string, headers: Record<string, string> = {}) {
  const stop = new AbortController();
  const res = await fetch(url, { headers, signal: stop.signal });
  assert.equal(res.status, 200);
  const eventi: { tipo: string; dati: any }[] = [];
  const lettura = (async () => {
    let resto = '';
    const d = new TextDecoder();
    for await (const pezzo of res.body as unknown as AsyncIterable<Uint8Array>) {
      resto += d.decode(pezzo, { stream: true });
      const blocchi = resto.split('\n\n');
      resto = blocchi.pop()!;
      for (const b of blocchi) {
        const dati = b.match(/^data: (.*)$/m);
        if (dati) eventi.push({ tipo: b.match(/^event: (.*)$/m)?.[1] ?? 'message', dati: JSON.parse(dati[1]) });
      }
    }
  })().catch(() => {});
  return {
    eventi,
    mano: () => eventi.filter((e) => e.tipo === 'mano').map((e) => e.dati),
    async finche(basta: () => boolean) {
      for (let i = 0; i < 200 && !basta(); i += 1) await new Promise((ok) => setTimeout(ok, 10));
      assert.ok(basta(), `evento non arrivato: ${JSON.stringify(eventi).slice(0, 400)}`);
    },
    async chiudi() { stop.abort(); await lettura; },
  };
}

const manda = (base: string, token: string, corpo: unknown) =>
  fetch(`${base}/live/p/mano`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': token }, body: JSON.stringify(corpo) });

test('HTTP: lo schermo riceve punta, tratto e sipario; il telefono non riceve la punta', async () => {
  await conServer(async (base) => {
    const token = await apri(base);
    const schermo = await ascolta(`${base}/live/p/eventi?punta=1`);
    const telefono = await ascolta(`${base}/live/p/eventi`);
    await schermo.finche(() => schermo.mano().length === 1);
    await telefono.finche(() => telefono.mano().length === 1);
    assert.deepEqual(schermo.mano()[0], { tutto: { tratti: [], sipario: null } });
    assert.equal((await manda(base, token, { punta: { tipo: 'laser', x: 100, y: 200 }, tratto: TRATTO })).status, 200);
    assert.equal((await manda(base, token, { sipario: 'nero' })).status, 200);
    await schermo.finche(() => schermo.mano().length === 4);
    await telefono.finche(() => telefono.mano().length === 3);
    assert.deepEqual(schermo.mano()[1], { tratto: TRATTO });
    assert.deepEqual(schermo.mano()[2], { punta: { tipo: 'laser', x: 100, y: 200 } });
    assert.equal(schermo.mano()[3].tutto.sipario, 'nero');
    assert.ok(telefono.mano().every((m) => !('punta' in m)));
    // La slide non è stata rimandata per nessuno di questi.
    assert.equal(schermo.eventi.filter((e) => e.tipo === 'message').length, 1);
    // Chi arriva dopo trova tutto.
    const tardi = await ascolta(`${base}/live/p/eventi`);
    await tardi.finche(() => tardi.mano().length === 1);
    assert.deepEqual(tardi.mano()[0].tutto, { tratti: [{ id: 't1', penna: 'penna', punti: TRATTO.punti }], sipario: 'nero' });
    for (const x of [schermo, telefono, tardi]) await x.chiudi();
  });
});

test('HTTP: senza token di regia niente mano e niente mazzo; dopo la revoca nemmeno', async () => {
  await conServer(async (base) => {
    const token = await apri(base);
    for (const t of ['', 'sbagliato']) {
      assert.equal((await manda(base, t, { sipario: 'nero' })).status, 403);
      assert.equal((await fetch(`${base}/live/p/mazzo`, { headers: { 'x-regia-token': t } })).status, 403);
    }
    const r = await fetch(`${base}/live/p/mazzo`, { headers: { 'x-regia-token': token } });
    assert.equal(r.headers.get('cache-control'), 'no-store', 'contiene slide non ancora mostrate');
    const mazzo = await r.json();
    assert.deepEqual(mazzo.slides.map((s: { title: string }) => s.title), ['Uno', 'Due']);
    assert.ok(mazzo.slides[1].vista.html.includes('Altro'));
    assert.ok(!JSON.stringify(mazzo).includes('RISERVATA'));
    await fetch(`${base}/live/p/revoca-regia`, { method: 'POST', headers: { 'x-regia-token': token, 'x-admin-key': 'chiave-di-prova-non-reale-000000' } });
    assert.equal((await manda(base, token, { sipario: 'nero' })).status, 403);
  });
});

/** Un POST il cui corpo arriva a metà: `durante` succede mentre il servizio lo sta ancora leggendo. */
async function aMeta(url: string, token: string, corpo: string, durante: () => unknown): Promise<number> {
  return new Promise((ok, ko) => {
    const req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': token, 'content-length': corpo.length } }, (res) => {
      res.resume();
      ok(res.statusCode!);
    });
    req.on('error', ko);
    req.write(corpo.slice(0, 5));
    setTimeout(async () => {
      await durante();
      req.end(corpo.slice(5));
    }, 60);
  });
}

test('HTTP: revoca o sala sostituita mentre arriva il corpo: il comando non ha effetto', async () => {
  for (const [azione, corpo] of [['mano', '{"sipario":"nero"}'], ['comando', '{"azione":"avanti"}']]) {
    for (const come of ['revoca', 'sostituita']) {
      await conServer(async (base, registro) => {
        const token = await apri(base);
        const session = registro.get('p')!;
        const stato = await aMeta(`${base}/live/p/${azione}`, token, corpo, () => (come === 'revoca' ? session.revokeRegiaToken() : apri(base)));
        assert.equal(stato, 403, `${azione}, ${come}`);
        assert.equal(session.mano.sipario, null);
        assert.equal(session.viewerSnapshot().currentIndex, 0);
      });
    }
  }
});

test('HTTP: il puntatore ha un limite suo e non consuma quello dei comandi', async () => {
  await conServer(async (base) => {
    const token = await apri(base);
    const esiti = [];
    for (let i = 0; i < 4; i += 1) esiti.push((await manda(base, token, { punta: { tipo: 'laser', x: i, y: i } })).status);
    assert.deepEqual(esiti, [200, 200, 200, 429]);
    const r = await fetch(`${base}/live/p/comando`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': token }, body: '{"azione":"avanti"}' });
    assert.equal(r.status, 200);
  }, { manoRateLimit: { max: 3, windowMs: 10_000 } });
});

test('schermo abbinato: segue la mano solo finché segue la slide in corso', () => {
  const registro = new LiveRegistry();
  const gestore = new GestoreSchermi();
  const session = registro.create({ presentationId: 'p', regiaToken: 'tok', slides: [{ index: 0, title: 'Uno', text: 'Testo', notes: [] }] });
  const { schermo } = gestore.nuovo('10.0.0.1')!;
  const scollega = gestore.collega(schermo);
  assert.equal(schermo.rev(), SENZA_MANO, 'in attesa non riceve niente');
  assert.ok(gestore.abbina(session, schermo.codice).ok);
  const visti: unknown[] = [];
  schermo.on('mano', (m) => visti.push(m));
  session.mano.applica({ tratto: TRATTO, punta: { tipo: 'laser', x: 1, y: 1 }, sipario: 'nero' });
  assert.equal(visti.length, 3);
  assert.equal(schermo.statoMano().sipario, 'nero');
  schermo.modo = 'qr';
  session.mano.applica({ punta: { tipo: 'laser', x: 2, y: 2 } });
  assert.equal(visti.length, 3);
  assert.equal(schermo.rev(), SENZA_MANO);
  assert.deepEqual(schermo.statoMano(), { tratti: [], sipario: null });
  registro.delete('p');
  scollega();
  assert.equal(session.mano.listenerCount('mano'), 0, 'chiusa la sala non resta nessuno in ascolto');
});

// --- Nel browser: le parti che sono pura geometria -----------------------------

const finestra: any = {};
vm.runInNewContext(readFileSync(new URL('../../client/src/viewer/mano.js', import.meta.url), 'utf8'), { window: finestra, Math, Object });
const { raddrizza, linea } = finestra.DifferenMano;
const giro = (f: (a: number) => [number, number], n = 40) => Array.from({ length: n + 1 }, (_, i) => f((i / n) * 2 * Math.PI)).flat();

test('raddrizza: linea, ellisse e rettangolo sì; uno scarabocchio e una firma no', () => {
  assert.deepEqual([...raddrizza([100, 100, 200, 104, 300, 97, 400, 108])], [100, 100, 400, 100], 'quasi orizzontale: in squadra');
  const tondo = raddrizza(giro((a) => [500 + 200 * Math.cos(a) + 6 * Math.sin(5 * a), 400 + 100 * Math.sin(a)]));
  assert.equal(tondo.length, 98);
  const quadro: number[] = [];
  for (const [x0, y0, x1, y1] of [[100, 100, 500, 105], [500, 105, 495, 300], [495, 300, 104, 304], [104, 304, 100, 106]]) {
    for (let q = 0; q < 10; q += 1) quadro.push(x0 + ((x1 - x0) * q) / 10, y0 + ((y1 - y0) * q) / 10);
  }
  assert.equal(raddrizza(quadro).length, 194);
  assert.equal(raddrizza(Array.from({ length: 60 }, (_, i) => [100 + i * 5, 300 + 80 * Math.sin(i / 3)]).flat()), null);
  assert.equal(raddrizza([5, 5, 6, 6]), null);
});

test('linea: un punto solo si vede, e nel percorso entrano soltanto numeri', () => {
  assert.equal(linea([5, 6]), 'M5 6l0.1 0');
  assert.match(linea([0, 0, 10, 10, 20, 0, 30, 10]), /^[MQL0-9. ]+$/);
});
