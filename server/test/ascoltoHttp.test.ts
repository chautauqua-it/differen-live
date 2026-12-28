import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { createSignedLink } from '../src/links.ts';
import { LiveRegistry } from '../src/live.ts';
import { FilePresentationSource } from '../src/presentationContent.ts';
import { RevocationStore } from '../src/store.ts';
import { MAX_AUDIO_BYTES } from '../src/ascoltoApi.ts';
import { BYTE_AL_SECONDO, type Trascrittore } from '../src/trascrittore.ts';

const ADMIN = 'chiave-di-prova-ascolto';
const VOCE = Buffer.alloc(BYTE_AL_SECONDO, Buffer.from([0x00, 0x10, 0x00, 0xf0]));
const DETTO = 'Le panchine da riparare sono quaranta, diceva xilofono.';

interface Banco {
  base: string;
  dir: string;
  token: string;
  posta(dove: string, corpo: BodyInit | undefined, headers?: Record<string, string>): Promise<Response>;
  comanda(o: object, headers?: Record<string, string>): Promise<Response>;
  audio(id: string, corpo?: BodyInit, headers?: Record<string, string>): Promise<Response>;
  /** Gli eventi di un canale, man mano che arrivano. */
  eventi(dove: 'eventi' | 'regia'): Promise<string[]>;
}

async function banco(fn: (b: Banco) => Promise<void>, trascrittore: Trascrittore | null = { problema: async () => undefined, trascrivi: async () => DETTO }) {
  const dir = mkdtempSync(join(tmpdir(), 'ascolto-http-'));
  const server = createHttpServer({
    secret: 'segreto', adminKey: ADMIN, store: new RevocationStore(join(dir, 'r.json')), log: new AccessLog(join(dir, 'a.jsonl')),
    presentations: new FilePresentationSource(join(import.meta.dirname, '../../examples')), liveRegistry: new LiveRegistry(), ...(trascrittore ? { trascrittore } : {}),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const live = `${base}/live/parco-fiumelento`;
  const fermi: AbortController[] = [];
  const token = (await (await fetch(`${live}/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN } })).json()).regiaToken;
  const posta: Banco['posta'] = (dove, corpo, headers = {}) => fetch(live + dove, { method: 'POST', body: corpo, headers });
  try {
    await fn({
      base, dir, token, posta,
      comanda: (o, headers = { 'x-regia-token': token }) => posta('/ascolto/comando', JSON.stringify(o), { 'content-type': 'application/json', ...headers }),
      audio: (id, corpo = VOCE, headers = {}) => posta('/ascolto/audio', corpo, { 'content-type': 'application/octet-stream', 'x-regia-token': token, 'x-ascolto-id': id, ...headers }),
      async eventi(dove) {
        const c = new AbortController();
        fermi.push(c);
        const res = await fetch(`${live}/${dove}`, { headers: { 'x-regia-token': token }, signal: c.signal });
        const fuori: string[] = [];
        void (async () => {
          let coda = '';
          try {
            for await (const b of res.body!) {
              coda += Buffer.from(b).toString();
              for (let i; (i = coda.indexOf('\n\n')) >= 0; coda = coda.slice(i + 2)) if (coda.startsWith('data: ')) fuori.push(coda.slice(6, i));
            }
          } catch { /* chiuso dal test */ }
        })();
        return fuori;
      },
    });
  } finally {
    for (const c of fermi) c.abort();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
}

async function finche(che: () => unknown, cosa: string) {
  const t = Date.now();
  while (!che()) {
    if (Date.now() - t > 3000) assert.fail(`mai arrivato: ${cosa}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const slide = (b: Banco, numero: number) => b.posta('/comando', JSON.stringify({ azione: 'vai-a-slide', numero }), { 'x-regia-token': b.token });

test('Ascolto HTTP: dall’audio all’avviso sulla vista relatore, e nulla altrove', async () => {
  await banco(async (b) => {
    const regia = await b.eventi('regia');
    const sala = await b.eventi('eventi');
    await slide(b, 9);
    await finche(() => sala.length === 2, 'cambio di slide in sala');
    const { id } = await (await b.comanda({ azione: 'accendi', modo: 'suggerisci' })).json();
    assert.equal((await b.audio(id)).status, 202);
    const stato = () => JSON.parse(regia.at(-1)!).ascolto;
    await finche(() => stato().numero, 'numero diverso');
    assert.deepEqual([stato().numero.detto, stato().numero.scritto], ['40', '11']);
    assert.ok(!regia.join().includes('xilofono'), 'il testo trascritto non esce nemmeno verso il relatore');
    assert.ok((await b.comanda({ azione: 'spegni' })).ok);
    await finche(() => stato().acceso === false, 'spento');
    assert.deepEqual(stato(), { acceso: false, disponibile: true });

    // Sala, pubblico, registro e disco: niente di detto, e nemmeno un evento in più che lo tradisca.
    assert.equal(sala.length, 2, 'accendere e ascoltare non sveglia il canale pubblico');
    const link = createSignedLink('segreto', { presentationId: 'parco-fiumelento', recipientId: 'x', recipientName: 'X', issuedAt: new Date().toISOString() });
    const pagine = await Promise.all(['/live/parco-fiumelento/schermo', '/live/parco-fiumelento/vota', `/p/${link}`].map(async (p) => {
      const res = await fetch(b.base + p, { headers: { accept: 'text/html' } });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('permissions-policy')!, /microphone=\(\)/, `microfono vietato su ${p}`);
      return res.text();
    }));
    const pubblico = [...sala, ...pagine, ...readdirSync(b.dir).map((f) => readFileSync(join(b.dir, f), 'utf8'))].join('\n');
    assert.doesNotMatch(pubblico, /xilofono|ascolto|suggerimento|"punti"|"margine"|noleggio/);
  });
});

test('Ascolto HTTP: niente di detto nei registri, neanche se il motore sbaglia', async () => {
  const righe: string[] = [];
  const veri = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => { righe.push(a.map(String).join(' ')); };
  try {
    let giri = 0;
    await banco(async (b) => {
      const regia = await b.eventi('regia');
      const { id } = await (await b.comanda({ azione: 'accendi' })).json();
      for (let i = 0; i < 3; i += 1) await b.audio(id);
      await finche(() => JSON.parse(regia.at(-1)!).ascolto.avviso?.includes('spento'), 'spento dopo tre errori');
      assert.equal((await b.audio(id)).status, 409);
      assert.ok(!regia.join().includes('xilofono'));
    }, { problema: async () => undefined, trascrivi: async () => { giri += 1; throw new Error(DETTO); } });
    assert.equal(giri, 3);
  } finally {
    Object.assign(console, veri);
  }
  assert.doesNotMatch(righe.join('\n'), /xilofono|panchine/);
});

test('Ascolto HTTP: il microfono è permesso solo sulla vista relatore, e solo se il motore c’è', async () => {
  const politica = async (b: Banco) => (await fetch(`${b.base}/live/parco-fiumelento/relatore?token=${b.token}`)).headers.get('permissions-policy')!;
  await banco(async (b) => {
    assert.match(await politica(b), /microphone=\(self\), camera=\(\)/);
    const senza = await fetch(`${b.base}/live/parco-fiumelento/relatore?token=no`);
    assert.match(senza.headers.get('permissions-policy')!, /microphone=\(\)/);
    const html = await (await fetch(`${b.base}/live/parco-fiumelento/relatore?token=${b.token}`)).text();
    assert.match(html, /ascolto\.js/);
    for (const f of ['ascolto.js', 'ascolto.css', 'ascolto-microfono.js']) assert.equal((await fetch(`${b.base}/live/assets/${f}`)).status, 200, f);
  });
  await banco(async (b) => {
    assert.match(await politica(b), /microphone=\(\)/);
    const r = await b.comanda({ azione: 'accendi' });
    assert.equal(r.status, 503);
    assert.match((await r.json()).message, /motore di trascrizione locale.*non viene mandato altrove/);
  }, null);
});

test('Ascolto HTTP: token solo nell’intestazione, stessa origine, revoca immediata', async () => {
  await banco(async (b) => {
    assert.equal((await b.comanda({ azione: 'accendi' }, {})).status, 403);
    assert.equal((await b.comanda({ azione: 'accendi' }, { 'x-regia-token': 'sbagliato' })).status, 403);
    assert.equal((await b.posta(`/ascolto/comando?token=${b.token}`, '{"azione":"accendi"}')).status, 403, 'l’indirizzo non basta');
    assert.equal((await b.comanda({ azione: 'accendi' }, { 'x-regia-token': b.token, origin: 'https://altrove.example' })).status, 403);
    assert.equal((await b.audio('x', VOCE, { origin: 'https://altrove.example' })).status, 403);
    assert.equal((await fetch(`${b.base}/live/sconosciuta/ascolto/comando`, { method: 'POST', headers: { 'x-regia-token': b.token } })).status, 404);
    const { id } = await (await b.comanda({ azione: 'accendi' })).json();
    await fetch(`${b.base}/live/parco-fiumelento/revoca-regia`, { method: 'POST', headers: { 'x-admin-key': ADMIN } });
    assert.equal((await b.audio(id)).status, 403);
  });
});

test('Ascolto HTTP: audio di chi non è il microfono attivo, troppo lungo, malformato o a raffica', async () => {
  await banco(async (b) => {
    assert.equal((await b.audio('qualunque')).status, 409, 'spento: nessun audio entra');
    const { id } = await (await b.comanda({ azione: 'accendi' })).json();
    assert.equal((await b.audio('altro')).status, 409);
    assert.equal((await b.audio(id, VOCE, { 'content-type': 'audio/wav' })).status, 415);
    assert.equal((await b.audio(id, VOCE.subarray(0, 100))).status, 400);
    assert.equal((await b.audio(id, VOCE.subarray(0, 20_001))).status, 400);
    assert.equal(await b.audio(id, Buffer.alloc(MAX_AUDIO_BYTES + 2)).then((r) => r.status, () => 413), 413);
    const stati = await Promise.all(Array.from({ length: 14 }, () => b.audio(id).then((r) => r.status)));
    assert.ok(stati.includes(429), stati.join());
  });
});

// --- Il pezzo che gira nel browser ----------------------------------------

function microfono(frequenza: number) {
  const messaggi: { pcm?: ArrayBuffer; netto?: boolean; livello?: number }[] = [];
  let Classe: new () => { process(i: Float32Array[][]): boolean };
  vm.runInNewContext(readFileSync(new URL('../src/ascoltoMicrofono.js', import.meta.url), 'utf8'), {
    sampleRate: frequenza, Int16Array, Math,
    AudioWorkletProcessor: class { port = { postMessage: (m: never) => messaggi.push(m) }; },
    registerProcessor: (_: string, c: never) => { Classe = c; },
  });
  const p = new Classe!();
  let t = 0;
  return {
    pezzi: () => messaggi.filter((m) => m.pcm),
    suona(secondi: number, ampiezza: number) {
      for (let resta = Math.round(secondi * frequenza); resta > 0; resta -= 128) {
        const b = new Float32Array(128);
        for (let i = 0; i < 128; i += 1) b[i] = ampiezza * Math.sin((2 * Math.PI * 300 * t++) / frequenza);
        p.process([[b]]);
      }
    },
  };
}
const secondi = (m: { pcm?: ArrayBuffer }) => m.pcm!.byteLength / BYTE_AL_SECONDO;

for (const frequenza of [16_000, 44_100, 48_000]) {
  test(`Microfono a ${frequenza} Hz: taglia nelle pause, il silenzio non parte, sempre a 16 kHz`, () => {
    const m = microfono(frequenza);
    m.suona(5, 0.0005);
    assert.equal(m.pezzi().length, 0);
    m.suona(3, 0.2);
    m.suona(1, 0.0005);
    assert.equal(m.pezzi().length, 1);
    assert.equal(m.pezzi()[0].netto, false);
    assert.ok(Math.abs(secondi(m.pezzi()[0]) - 3.75) < 0.15, String(secondi(m.pezzi()[0])));
    const campioni = new Int16Array(m.pezzi()[0].pcm!);
    let giri = 0;
    for (let i = 8001; i < 24_000; i += 1) if (campioni[i - 1] < 0 && campioni[i] >= 0) giri += 1;
    assert.ok(Math.abs(giri - 300) <= 3, `300 Hz resta 300 Hz: ${giri}`);
    m.suona(0.1, 0.2);
    m.suona(2, 0.0005);
    assert.equal(m.pezzi().length, 1, 'un colpo di tosse non parte');
  });
}

test('Microfono: chi non fa pause viene tagliato a 7 secondi, entro il limite del server', () => {
  const m = microfono(48_000);
  m.suona(16, 0.2);
  assert.deepEqual(m.pezzi().map((p) => p.netto), [true, true]);
  for (const p of m.pezzi()) assert.ok(p.pcm!.byteLength <= MAX_AUDIO_BYTES);
});

/** Quanto basta di una pagina per far girare ascoltoPagina.js: nodi con testo, attributi e ascoltatori. */
function paginaFinta() {
  const ascoltatori: Record<string, (e: unknown) => void> = {};
  const creati: any[] = [];
  const nodo = (tag: string): any => {
    const n: any = {
      tag, hidden: false, disabled: false, textContent: '', className: '', dataset: {}, figli: [], clic: undefined,
      get lastChild() { return n.figli.at(-1) ?? null; },
      classList: { toggle() {} }, style: { setProperty() {} }, setAttribute() {}, toggleAttribute() {}, querySelector: () => null,
      append(...f: any[]) { n.figli.push(...f); }, prepend() {}, before() {}, after() {}, replaceChildren() {},
      addEventListener(tipo: string, f: () => void) { if (tipo === 'click') n.clic = f; },
    };
    creati.push(n);
    return n;
  };
  const document = {
    body: nodo('body'), createElement: nodo, querySelector: () => nodo('input'),
    getElementById: (id: string) => ({ ...nodo('div'), textContent: id === 'dl-config' ? '{"presentationId":"p","regiaToken":"t"}' : '' }),
    addEventListener: (tipo: string, f: (e: unknown) => void) => { ascoltatori[tipo] = f; },
  };
  const window = { isSecureContext: true, AudioWorkletNode: class {}, addEventListener() {} };
  vm.runInNewContext(readFileSync(new URL('../src/ascoltoPagina.js', import.meta.url), 'utf8'), { document, window, navigator: { mediaDevices: {} }, fetch: () => assert.fail('nessuna richiesta') });
  return { regia: (ascolto: unknown) => ascoltatori['dl-regia']({ detail: { ascolto } }), trova: (p: (n: any) => boolean) => creati.find(p) };
}

test('Pagina: senza motore il pannello lo dice subito e non offre un pulsante che non può funzionare', () => {
  const p = paginaFinta();
  const accendi = p.trova((n) => n.textContent === 'Accendi il microfono');
  p.regia({ acceso: false, disponibile: true });
  assert.equal(accendi.hidden, false);
  p.regia({ acceso: false, disponibile: false });
  p.trova((n) => n.textContent === '🎙 Ascolto').clic();
  assert.equal(accendi.hidden, true);
  assert.equal(p.trova((n) => n.tag === 'fieldset').hidden, true);
  assert.match(p.trova((n) => n.className === 'dl-avviso').textContent, /non è attivo su questo servizio/);
});
