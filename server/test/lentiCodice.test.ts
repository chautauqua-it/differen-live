// Lenti abbinate con un codice, permessi e revoca; e la pagina: il tempo scorre
// da solo, un testo lungo si impagina senza perdere una parola, la rete assente
// si vede. La pagina gira davvero, su un documento finto con misure note.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setTimeout as aspetta } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { MAX_LENTI_PER_SALA, vistaLentiDi } from '../src/lenti.ts';
import { LiveRegistry, LiveSession } from '../src/live.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { DURATA_PAROLA_MS, MAX_CODICI_SBAGLIATI, MAX_IN_ATTESA_PER_IP } from '../src/schermi.ts';
import { RevocationStore } from '../src/store.ts';

test('«Poi»: il titolo della prossima slide, o la prima riga delle sue note se non ha titolo', () => {
  const s = new LiveSession({
    presentationId: 'p', regiaToken: 't',
    slides: [{ index: 0, text: '', notes: ['a'] }, { index: 1, title: 'Con titolo', text: '', notes: ['no'] }, { index: 2, text: 'PUBBLICO', notes: ['\n  prima riga\nseconda'] }, { index: 3, text: 'x', notes: [] }],
  });
  const visti = [];
  for (let i = 0; i < 4; i += 1) { s.goTo(i); visti.push(vistaLentiDi(s, { frecce: false }).prossimo); }
  assert.deepEqual(visti, ['Con titolo', 'prima riga', '…', null]);
});

// --- HTTP ---------------------------------------------------------------------

const ADMIN = 'chiave-di-prova-lenti-non-reale-123';
interface Lenti { cookie: string; stato(): Promise<Record<string, unknown>>; comando(azione: string): Promise<number> }

async function banco(t: TestContext, schermi: Record<string, number> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-lenti-'));
  const mazzo = '# Uno\n\nTesto pubblico uno.\n\n<!-- NOTA uno -->\n\n---\n\n## Due\n\nTesto pubblico due.\n\n<!-- NOTA due -->\n';
  const registro = new LiveRegistry();
  const server = createHttpServer({
    secret: 'irrilevante-qui-ma-lunga-abbastanza-si', store: new RevocationStore(join(dir, 'r.json')), log: new AccessLog(join(dir, 'a.jsonl')),
    presentations: new InMemoryPresentationSource({ alfa: mazzo, beta: mazzo }), liveRegistry: registro, adminKey: ADMIN, schermi,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const posta = (p: string, corpo: unknown, headers: Record<string, string> = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(corpo) });
  const sala = async (id: string) => {
    const { regiaToken } = await (await posta(`/live/${id}/sessione`, {}, { 'x-admin-key': ADMIN })).json();
    return async (corpo: unknown) => {
      const r = await posta(`/live/${id}/lenti`, corpo, { 'x-regia-token': regiaToken });
      return { status: r.status, ...(await r.json()) };
    };
  };
  const primo = async (p: string, cookie = '') => {
    const lettore = (await fetch(base + p, { headers: { cookie } })).body!.getReader();
    const testo = new TextDecoder().decode((await lettore.read()).value);
    await lettore.cancel();
    return JSON.parse(testo.replace(/^data: /, ''));
  };
  const lenti = async (): Promise<Lenti> => {
    const nata = await posta('/lenti/api/entra', {}, { origin: base });
    const intestazione = nata.headers.get('set-cookie')!;
    assert.match(intestazione, /Path=\/lenti; HttpOnly; SameSite=Strict/);
    const cookie = intestazione.split(';')[0];
    return { cookie, stato: () => primo('/lenti/eventi', cookie), comando: async (azione) => (await posta('/lenti/comando', { azione }, { cookie, origin: base })).status };
  };
  return { base, posta, sala, lenti, primo, registro };
}

test('codice: prima solo quello, poi la parola di controllo, poi le note; si revoca dalla regia', async (t) => {
  const { sala, lenti, registro } = await banco(t);
  const regia = await sala('alfa');
  const l = await lenti();
  const attesa = await l.stato();
  assert.deepEqual(Object.keys(attesa).sort(), ['codice', 'fase', 'parola']);
  assert.equal(await l.comando('avanti'), 404, 'in attesa non comanda nulla');

  const esito = await regia({ azione: 'abbina', codice: String(attesa.codice).toLowerCase() });
  assert.equal(esito.status, 200);
  assert.deepEqual(await l.stato(), { fase: 'parola', parola: esito.abbinato.parola }, 'la parola prima degli appunti');
  assert.equal((await regia({ azione: 'abbina', codice: attesa.codice })).status, 400, 'il codice vale una volta');
  await aspetta(DURATA_PAROLA_MS + 100);
  const vista = await l.stato();
  assert.deepEqual([vista.fase, vista.corrente, vista.prossimo], ['sala', ['NOTA uno'], 'Due']);
  assert.doesNotMatch(JSON.stringify(vista), /Testo pubblico|token/i);

  const { id } = esito.abbinato;
  assert.equal(await l.comando('avanti'), 403);
  assert.equal(registro.get('alfa')!.perAscolto().indice, 0);
  assert.equal((await regia({ azione: 'permesso', id, frecce: true })).lenti[0].frecce, true);
  assert.equal(await l.comando('avanti'), 200);
  assert.deepEqual((await l.stato()).corrente, ['NOTA due']);
  await regia({ azione: 'permesso', id, frecce: false });
  assert.equal(await l.comando('indietro'), 403);

  assert.deepEqual((await regia({ azione: 'revoca', id })).lenti, []);
  assert.equal(await l.comando('indietro'), 404);
  assert.equal((await l.stato()).ok, false, 'il segreto è morto: niente più flusso');
});

test('codici di lenti e di schermi non si scambiano: gli appunti non finiscono su uno schermo di sala, né il contrario', async (t) => {
  const { base, posta, sala, lenti, primo } = await banco(t);
  const regia = await sala('alfa');
  const cookie = (await posta('/schermo/api/entra', {})).headers.get('set-cookie')!.split(';')[0];
  const { codice } = await primo('/schermo/eventi', cookie);
  assert.equal((await regia({ azione: 'abbina', codice })).status, 400);
  assert.equal((await fetch(`${base}/lenti/eventi`, { headers: { cookie: cookie.replace('schermo', 'lenti') } })).status, 401);
  const l = await lenti();
  assert.equal((await l.stato()).fase, 'attesa');
});

test('limiti: tentativi, lenti per sala, lenti in attesa per indirizzo', async (t) => {
  const { base, posta, sala, lenti } = await banco(t);
  const regia = await sala('alfa');
  for (let i = 0; i < MAX_LENTI_PER_SALA - 1; i += 1) assert.equal((await regia({ azione: 'crea' })).status, 200);
  const [a, b] = [await lenti(), await lenti()];
  assert.equal((await regia({ azione: 'abbina', codice: (await a.stato()).codice })).status, 200);
  assert.equal((await regia({ azione: 'abbina', codice: (await b.stato()).codice })).status, 429, 'link e codici contano insieme');
  assert.equal((await regia({ azione: 'crea' })).status, 429);

  const altra = await sala('beta');
  for (let i = 0; i < MAX_CODICI_SBAGLIATI; i += 1) assert.equal((await altra({ azione: 'abbina', codice: 'AAAAAA' })).status, 400);
  assert.equal((await altra({ azione: 'abbina', codice: (await b.stato()).codice })).status, 429, 'finiti i tentativi non vale nemmeno quello giusto');

  for (let i = 0; i < MAX_IN_ATTESA_PER_IP - 1; i += 1) assert.equal((await posta('/lenti/api/entra', {}, { origin: base })).status, 200);
  assert.equal((await posta('/lenti/api/entra', {}, { origin: base })).status, 503);
});

test('una regia non tocca le lenti di un’altra; «tutti» non è un id; da un altro sito si rifiuta', async (t) => {
  const { posta, sala, lenti } = await banco(t);
  const [alfa, beta] = [await sala('alfa'), await sala('beta')];
  const l = await lenti();
  const { abbinato } = await alfa({ azione: 'abbina', codice: (await l.stato()).codice });
  for (const c of [{ azione: 'revoca', id: abbinato.id }, { azione: 'permesso', id: abbinato.id, frecce: true }]) assert.equal((await beta(c)).status, 404);
  assert.equal((await alfa({ azione: 'revoca', id: 'tutti' })).status, 404);
  assert.equal((await alfa({ azione: 'permesso', id: abbinato.id, frecce: 'sì' })).status, 400);
  assert.equal((await l.stato()).fase, 'parola');
  assert.equal((await posta('/lenti/api/entra', {}, { origin: 'https://altrove.example' })).status, 403);
  assert.equal((await posta('/lenti/comando', { azione: 'avanti' }, { origin: 'https://altrove.example', cookie: l.cookie })).status, 403);
  assert.equal((await posta('/lenti/comando', { azione: 'avanti' }, { cookie: l.cookie })).status, 403, 'con un cookie, la provenienza deve esserci');
});

test('sala chiusa: le lenti tornano a un codice nuovo', async (t) => {
  const { sala, lenti, registro } = await banco(t);
  const regia = await sala('alfa');
  const l = await lenti();
  await regia({ azione: 'abbina', codice: (await l.stato()).codice });
  registro.delete('alfa');
  assert.equal((await l.stato()).ok, false);
  assert.notEqual((await (await lenti()).stato()).codice, undefined);
});

// --- La pagina ------------------------------------------------------------------

const RIGA = 40;
const COLONNE = 24;
/** Righe occupate da un testo, andando a capo a parole (o a lettere se una parola non ci sta). */
function righe(testo: string): number {
  return testo.split('\n').reduce((tot, riga) => {
    let n = 1;
    let usate = 0;
    for (const parola of riga.split(/\s+/).filter(Boolean)) {
      if (usate && usate + 1 + parola.length > COLONNE) { n += 1; usate = 0; }
      usate += (usate ? 1 : 0) + parola.length;
      while (usate > COLONNE) { n += 1; usate -= COLONNE; }
    }
    return tot + n;
  }, 0);
}

function pagina(percorso = '/lenti/tok', altezza = 4 * RIGA) {
  const elementi: Record<string, any> = {};
  const el = (id: string) => (elementi[id] ??= {
    id, textContent: '', hidden: id !== 'ln-corrente' && id !== 'ln-testo', clientHeight: altezza, ascolta: {} as Record<string, (e: unknown) => void>,
    addEventListener(nome: string, fn: (e: unknown) => void) { this.ascolta[nome] = fn; },
    get scrollHeight() { return righe(this.textContent) * RIGA; },
  });
  const tasti: Record<string, (e: unknown) => void> = {};
  const finestra: Record<string, () => void> = {};
  const richieste: { url: string; corpo: unknown }[] = [];
  const cicli: (() => void)[] = [];
  let ora = 1_000_000;
  let fonte: any;
  class EventSource {
    readyState = 1;
    onmessage?: (e: { data: string }) => void;
    onerror?: () => void;
    constructor() { fonte = this; }
    close() { this.readyState = 2; }
  }
  runInNewContext(readFileSync(new URL('../src/lentiPagina.js', import.meta.url), 'utf8'), {
    document: { getElementById: el, addEventListener: (n: string, fn: (e: unknown) => void) => { tasti[n] = fn; }, visibilityState: 'visible' },
    window: { addEventListener: (n: string, fn: () => void) => { finestra[n] = fn; }, innerWidth: 600 },
    location: { pathname: percorso }, navigator: {}, EventSource, encodeURIComponent, getComputedStyle: () => ({ lineHeight: `${RIGA}px` }),
    Date: { now: () => ora }, setInterval: (fn: () => void) => cicli.push(fn), setTimeout: () => 0, clearTimeout: () => {},
    fetch: (url: string, o: { body: string }) => { richieste.push({ url, corpo: JSON.parse(o.body) }); return Promise.resolve({ ok: true }); },
  });
  return {
    el, richieste, finestra,
    arriva: (s: Record<string, unknown>) => fonte.onmessage({ data: JSON.stringify({ corrente: [], punto: 0, prossimo: null, tempoSecondi: 0, frecce: false, fine: false, ...s }) }),
    passa: (secondi: number) => { for (let i = 0; i < secondi; i += 1) { ora += 1000; cicli.forEach((c) => c()); } },
    dorme: (secondi: number) => { ora += secondi * 1000; cicli.forEach((c) => c()); },
    cade: () => fonte.onerror(),
    tasto: (key: string) => tasti.keydown({ key, preventDefault() {} }),
  };
}

test('pagina lenti: il tempo scorre tra un evento e l’altro', () => {
  const p = pagina();
  p.arriva({ corrente: ['ciao'], tempoSecondi: 58 });
  assert.equal(p.el('ln-tempo').textContent, '0:58');
  p.passa(5);
  assert.equal(p.el('ln-tempo').textContent, '1:03');
});

test('pagina lenti: un testo lungo si divide in pagine che ci stanno, numerate, senza perdere una parola', () => {
  const lungo = `${Array.from({ length: 120 }, (_, i) => `parola${i}${i % 9 === 8 ? '.' : ''}`).join(' ')}\nseconda riga ${'x'.repeat(300)} fine`;
  const p = pagina();
  p.arriva({ corrente: lungo.split('\n') });
  const totale = Number(/^1\/(\d+) ▸$/.exec(p.el('ln-pagina').textContent)![1]);
  assert.ok(totale > 5);
  let letto = '';
  for (let i = 1; i <= totale; i += 1) {
    assert.match(p.el('ln-pagina').textContent, new RegExp(`^${i}/${totale}`));
    assert.ok(p.el('ln-testo').scrollHeight <= 4 * RIGA, 'ogni pagina sta nel display');
    letto += p.el('ln-testo').textContent;
    p.tasto('ArrowRight');
  }
  assert.equal(letto.replace(/\s/g, ''), lungo.replace(/\s/g, ''));
  assert.equal(p.richieste.length, 0, 'senza il permesso, dall’ultima pagina non parte nessun comando');
});

test('pagina lenti: con le frecce si cambia punto solo dai bordi del testo; un punto nuovo riparte da capo', () => {
  const p = pagina();
  const testo = 'una frase che ritorna '.repeat(12);
  p.arriva({ corrente: [testo], frecce: true });
  p.tasto('ArrowDown');
  assert.equal(p.richieste.length, 0, 'prima si finisce di leggere');
  // Un battito con lo stesso punto non fa perdere il segno.
  p.arriva({ corrente: [testo], frecce: true, tempoSecondi: 9 });
  assert.match(p.el('ln-pagina').textContent, /^2\//);
  p.arriva({ corrente: [testo], frecce: true, punto: 1 });
  assert.match(p.el('ln-pagina').textContent, /^1\//, 'stesso testo, punto diverso');
  p.tasto('ArrowLeft');
  assert.deepEqual(p.richieste, [{ url: '/lenti/tok/comando', corpo: { azione: 'indietro' } }]);
});

test('pagina lenti: anche su un display più basso di una riga si va avanti, senza bloccarsi', () => {
  const p = pagina('/lenti/tok', 5);
  p.arriva({ corrente: ['tre parole lunghissimissimissimissimissime qui'] });
  assert.match(p.el('ln-pagina').textContent, /^1\/\d+ ▸$/);
});

test('pagina lenti: la rete assente si segnala dopo un attimo, gli appunti restano, e al ritorno il segno sparisce', () => {
  const p = pagina();
  p.arriva({ corrente: ['ciao'] });
  p.passa(5);
  assert.equal(p.el('ln-rete').hidden, true);
  p.cade();
  p.passa(1);
  assert.equal(p.el('ln-rete').hidden, true, 'una riconnessione al volo non distrae');
  p.passa(4);
  assert.equal(p.el('ln-rete').hidden, false);
  assert.equal(p.el('ln-testo').textContent, 'ciao');
  p.finestra.online();
  p.arriva({ corrente: ['ciao'] });
  p.passa(1);
  assert.equal(p.el('ln-rete').hidden, true);
});

test('pagina lenti: link revocato = messaggio, e gli appunti non si vedono più', () => {
  const p = pagina();
  p.arriva({ corrente: ['ciao'] });
  p.arriva({ fine: true });
  assert.equal(p.el('ln-vista').hidden, true);
  assert.equal(p.el('ln-testo').textContent, '');
  assert.match(p.el('ln-messaggio').textContent, /non è più valido/);
});

test('pagina lenti: dopo 45 secondi senza notizie gli appunti si cancellano, e tornano con la rete', () => {
  for (const cade of [true, false]) {
    const p = pagina();
    p.arriva({ corrente: ['SEGRETO'], prossimo: 'POI-SEGRETO' });
    if (cade) p.cade();
    p.passa(44);
    assert.equal(p.el('ln-testo').textContent, 'SEGRETO', 'una caduta breve non toglie gli appunti a chi parla');
    p.passa(2);
    assert.equal(p.el('ln-vista').hidden, true);
    assert.equal(p.el('ln-attesa').hidden, false);
    assert.match(p.el('ln-spiega').textContent, /Rete assente/);
    p.finestra.resize();
    for (const id of ['ln-testo', 'ln-prossimo']) assert.equal(p.el(id).textContent, '', 'nemmeno nascosti');
    p.finestra.online();
    p.arriva({ corrente: ['SEGRETO'], prossimo: 'POI-SEGRETO' });
    assert.equal(p.el('ln-vista').hidden, false);
    assert.equal(p.el('ln-testo').textContent, 'SEGRETO');
    assert.equal(p.el('ln-prossimo').textContent, 'Poi: POI-SEGRETO');
  }
});

test('pagina lenti: dispositivo risvegliato dopo una lunga pausa = appunti cancellati al primo giro', () => {
  const p = pagina();
  p.arriva({ corrente: ['SEGRETO'] });
  p.dorme(600);
  assert.equal(p.el('ln-testo').textContent, '');
});

test('pagina lenti: scollegate dalla regia = appunti cancellati subito, senza aspettare il codice nuovo', () => {
  const p = pagina('/lenti');
  return new Promise((r) => setImmediate(r)).then(() => {
    p.arriva({ fase: 'sala', corrente: ['SEGRETO'], prossimo: 'POI-SEGRETO' });
    assert.equal(p.el('ln-testo').textContent, 'SEGRETO');
    p.arriva({ fase: 'fine' });
    assert.equal(p.el('ln-vista').hidden, true);
    for (const id of ['ln-testo', 'ln-prossimo']) assert.equal(p.el(id).textContent, '');
  });
});
