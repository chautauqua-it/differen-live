import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';

import { AscoltoLive } from '../src/ascolto.ts';
import { creaAscoltoApi, MAX_ASCOLTI, MAX_AUDIO_BYTES } from '../src/ascoltoApi.ts';
import { LiveSession } from '../src/live.ts';
import { FilePresentationSource, loadParsedPresentation } from '../src/presentationContent.ts';
import { ConfigError } from '../src/security.ts';
import { BYTE_AL_SECONDO, TrascrizioneError, TrascrizioneInterrotta, WhisperLocale, type Trascrittore } from '../src/trascrittore.ts';
import { scegliTrascrittore, TrascrittoreRemoto, type OpzioniRemoto } from '../src/trascrittoreRemoto.ts';

const TOKEN = 'token-di-prova-che-non-deve-uscire-mai';
const DETTO = 'Le panchine da riparare sono quaranta, diceva xilofono.';
const VOCE = Buffer.alloc(BYTE_AL_SECONDO, Buffer.from([0x00, 0x10, 0x00, 0xf0]));
const vivo = () => new AbortController().signal;
const attesa = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Richiesta { url: string; token: string | undefined; corpo: Buffer }
type Risposta = (res: ServerResponse, r: Richiesta, req: IncomingMessage) => void;
const json = (res: ServerResponse, stato: number, corpo: object) => { res.writeHead(stato, { 'content-type': 'application/json' }).end(JSON.stringify(corpo)); };
const bene: Risposta = (res, r) => json(res, 200, r.url.includes('trascrivi') ? { testo: DETTO } : { stato: 'pronto' });

/** Un servizio finto con lo stesso contratto di deploy/trascrizione/servizio.py. */
class Finto {
  richieste: Richiesta[] = [];
  rispondi: Risposta = bene;
  porta = 0;
  private server: Server | undefined;

  async apri(): Promise<void> {
    this.server = createServer((req, res) => {
      const pezzi: Buffer[] = [];
      req.on('data', (b: Buffer) => pezzi.push(b)).on('error', () => {}).on('end', () => {
        const r = { url: req.url!, token: req.headers.authorization, corpo: Buffer.concat(pezzi) };
        this.richieste.push(r);
        this.rispondi(res, r, req);
      });
    });
    await new Promise<void>((ok) => this.server!.listen(this.porta, '127.0.0.1', ok));
    this.porta = (this.server.address() as AddressInfo).port;
  }

  async chiudi(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
    this.server = undefined;
  }

  remoto(o: Partial<OpzioniRemoto> = {}): TrascrittoreRemoto {
    return new TrascrittoreRemoto({ url: new URL(`http://127.0.0.1:${this.porta}/`), token: TOKEN, timeoutMs: 1_000, controlloMs: 500, pausaMs: 0, ...o });
  }
}

async function conFinto(fn: (f: Finto) => Promise<void>): Promise<void> {
  const f = new Finto();
  await f.apri();
  try {
    await fn(f);
  } finally {
    await f.chiudi();
  }
}

async function errore(p: Promise<unknown>): Promise<TrascrizioneError> {
  const e = await p.then(() => assert.fail('doveva fallire'), (x: unknown) => x);
  assert.ok(e instanceof TrascrizioneError, String(e));
  assert.doesNotMatch(`${e.message} ${e.stack} ${JSON.stringify(e)} ${String(e.cause)}`, /token-di-prova|xilofono|127\.0\.0\.1/);
  return e;
}

test('Remoto: PCM nel corpo, token solo nell’intestazione, lingua, testo', async () => {
  await conFinto(async (f) => {
    const t = f.remoto();
    assert.equal(await t.problema(), undefined);
    assert.equal(await t.trascrivi(VOCE, { lingua: 'en', segnale: vivo() }), DETTO);
    assert.deepEqual(f.richieste.map((r) => r.url), ['/prepara', '/trascrivi?lingua=en']);
    assert.ok(f.richieste.every((r) => r.token === `Bearer ${TOKEN}`));
    assert.deepEqual(f.richieste[1].corpo, VOCE);
  });
});

test('Remoto: spento, occupato, chiave sbagliata, modello, lentezza: ognuno detto al relatore', async () => {
  await conFinto(async (f) => {
    const t = f.remoto({ controlloMs: 100 });
    const con = async (r: Risposta) => { f.rispondi = r; return (await t.problema())!; };
    assert.match(await con((res) => json(res, 401, {})), /rifiuta la chiave/);
    assert.match(await con((res) => json(res, 503, { errore: 'occupato' })), /occupato/);
    assert.match(await con((res) => json(res, 503, { errore: 'modello' })), /modello/);
    assert.match(await con(() => {}), /troppo lento/);
    await f.chiudi();
    const spento = (await t.problema())!;
    assert.match(spento, /spento o non raggiungibile.*non viene mandato altrove/);
    assert.doesNotMatch(spento, /127|ECONN|token-di/);
  });
});

test('Remoto: un reindirizzamento non si segue, l’audio e il token restano lì', async () => {
  await conFinto(async (altrove) => conFinto(async (f) => {
    for (const stato of [301, 302, 307, 308]) {
      f.rispondi = (res) => res.writeHead(stato, { location: `http://127.0.0.1:${altrove.porta}/trascrivi` }).end();
      const e = await errore(f.remoto().trascrivi(VOCE, { lingua: 'it', segnale: vivo() }));
      assert.match(e.message, /non valida/);
      assert.ok(!(e instanceof TrascrizioneInterrotta), 'configurazione sbagliata: non passa da sola');
    }
    assert.equal(altrove.richieste.length, 0);
  }));
});

test('Remoto: risposta enorme interrotta presto, risposta senza senso rifiutata', async () => {
  await conFinto(async (f) => {
    let mandati = 0;
    let chiusa = false;
    f.rispondi = (res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.on('close', () => { chiusa = true; });
      const via = () => { while (!chiusa && mandati < 200e6) { mandati += 65_536; if (!res.write(Buffer.alloc(65_536, 0x20))) { res.once('drain', via); return; } } };
      via();
    };
    assert.match((await errore(f.remoto().trascrivi(VOCE, { lingua: 'it', segnale: vivo() }))).message, /non valida/);
    await attesa(50);
    assert.ok(chiusa && mandati < 20e6, `connessione chiusa subito: ${mandati}`);
    for (const corpo of ['', 'xilofono', '[]', '{"testo":7}', '{}']) {
      f.rispondi = (res) => res.writeHead(200).end(corpo);
      assert.match((await errore(f.remoto().trascrivi(VOCE, { lingua: 'it', segnale: vivo() }))).message, /non valida/);
    }
  });
});

test('Remoto: lento o a gocce, si smette al tempo massimo; poi una pausa senza richieste', async () => {
  await conFinto(async (f) => {
    f.rispondi = (res) => { res.writeHead(200); const g = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(g)); };
    const t = f.remoto({ timeoutMs: 150, pausaMs: 200 });
    const da = Date.now();
    const e = await errore(t.trascrivi(VOCE, { lingua: 'it', segnale: vivo() }));
    assert.ok(e instanceof TrascrizioneInterrotta && /lento/.test(e.message));
    assert.ok(Date.now() - da < 1_000);
    f.rispondi = bene;
    await errore(t.trascrivi(VOCE, { lingua: 'it', segnale: vivo() }));
    assert.equal(f.richieste.length, 1, 'in pausa non parte altro audio');
    await attesa(220);
    assert.equal(await t.trascrivi(VOCE, { lingua: 'it', segnale: vivo() }), DETTO);
  });
});

test('Remoto: annullare chiude la connessione e libera il posto; mai più richieste insieme del previsto', async () => {
  await conFinto(async (f) => {
    let insieme = 0;
    let massimo = 0;
    const chiuse: number[] = [];
    f.rispondi = (res) => { insieme += 1; massimo = Math.max(massimo, insieme); res.on('close', () => { insieme -= 1; chiuse.push(1); }); };
    const t = f.remoto({ insieme: 2 });
    const stop = [1, 2, 3, 4].map(() => new AbortController());
    const tutte = stop.map((c) => t.trascrivi(VOCE, { lingua: 'it', segnale: c.signal }).then(() => 'testo', (e: Error) => e.name));
    while (f.richieste.length < 2) await attesa(5);
    await attesa(50);
    assert.equal(f.richieste.length, 2);
    for (const c of stop) c.abort();
    assert.deepEqual(await Promise.all(tutte), Array(4).fill('AbortError'), 'annullato non è un guasto');
    await attesa(50);
    assert.equal(chiuse.length, 2);
    f.rispondi = (res, r, req) => { insieme += 1; massimo = Math.max(massimo, insieme); setTimeout(() => { insieme -= 1; bene(res, r, req); }, 20); };
    await Promise.all(Array.from({ length: 8 }, () => t.trascrivi(VOCE, { lingua: 'it', segnale: vivo() })));
    assert.equal(massimo, 2);
  });
});

test('Remoto: un proxy preso dall’ambiente non vede né audio né token', async () => {
  await conFinto(async (proxy) => conFinto(async (f) => {
    const modulo = JSON.stringify(new URL('../src/trascrittoreRemoto.ts', import.meta.url).href);
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      const { scegliTrascrittore } = await import(${modulo});
      console.log(await scegliTrascrittore().trascrivi(Buffer.alloc(32000), { lingua: 'it', segnale: new AbortController().signal }));`], {
      env: {
        PATH: process.env.PATH, NODE_USE_ENV_PROXY: '1', NO_PROXY: '', no_proxy: '', NODE_NO_WARNINGS: '1',
        HTTP_PROXY: `http://127.0.0.1:${proxy.porta}`, http_proxy: `http://127.0.0.1:${proxy.porta}`,
        DIFFEREN_LIVE_TRASCRIZIONE_URL: `http://127.0.0.1:${f.porta}`, DIFFEREN_LIVE_TRASCRIZIONE_TOKEN: TOKEN,
      },
    });
    assert.equal(stdout.trim(), DETTO);
    assert.equal(proxy.richieste.length, 0);
  }));
});

test('Configurazione: indirizzi ammessi e rifiutati, token obbligatorio, mai due motori', () => {
  const env = (url?: string, token: string | undefined = TOKEN, altro = {}) => ({ DIFFEREN_LIVE_TRASCRIZIONE_URL: url, DIFFEREN_LIVE_TRASCRIZIONE_TOKEN: token, ...altro });
  for (const url of ['http://127.0.0.1:8178', 'http://[::1]:8178/', 'http://localhost:8178', 'https://voce.example.org/live']) assert.ok(scegliTrascrittore(env(url)) instanceof TrascrittoreRemoto, url);
  for (const url of ['http://voce.example.org', 'http://10.0.0.5:8178', 'http://127.0.0.1.example.org', 'http://0.0.0.0:1', 'https://chi:segretissimo@voce.example.org', 'https://voce.example.org/?token=segretissimo', 'https://voce.example.org/#x', 'ftp://127.0.0.1', 'file:///tmp/x', 'non un indirizzo']) {
    assert.throws(() => scegliTrascrittore(env(url)), (e: Error) => e instanceof ConfigError && !/segretissimo|example/.test(e.message), url);
  }
  const buono = 'http://127.0.0.1:8178';
  assert.throws(() => scegliTrascrittore(env(buono, '')), /insieme/);
  assert.throws(() => scegliTrascrittore(env(undefined)), /insieme/);
  for (const t of ['corto', `${TOKEN} con spazi`, `${TOKEN}\r\nx: y`, 'è'.repeat(40)]) assert.throws(() => scegliTrascrittore(env(buono, t)), (e: Error) => e instanceof ConfigError && !e.message.includes(t));
  assert.throws(() => scegliTrascrittore(env(buono, TOKEN, { DIFFEREN_LIVE_WHISPER_CMD: '/opt/w', DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m' })), /due volte/);
  assert.throws(() => scegliTrascrittore(env(buono, TOKEN, { DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m' })), /due volte/);
  assert.ok(scegliTrascrittore(env(buono, TOKEN, { DIFFEREN_LIVE_WHISPER_THREADS: '4' })), 'il solo numero di thread è nell’esempio');
  assert.equal(scegliTrascrittore({}), undefined);
  assert.ok(scegliTrascrittore({ DIFFEREN_LIVE_WHISPER_CMD: '/opt/w', DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m' }) instanceof WhisperLocale);
});

// --- Dentro l'ascolto -------------------------------------------------------

const parco = () => loadParsedPresentation(new FilePresentationSource(join(import.meta.dirname, '../../examples')), 'parco-fiumelento')!;
function sessione(id = 'p') {
  const { slides, title } = parco();
  return new LiveSession({ presentationId: id, slides, title, regiaToken: `tok-${id}` });
}
async function finche(che: () => unknown, cosa: string) {
  const t = Date.now();
  while (!che()) {
    if (Date.now() - t > 3_000) assert.fail(`mai arrivato: ${cosa}`);
    await attesa(5);
  }
}

test('Cade a metà discorso: lo dice, le slide vanno avanti, riparte da solo con l’audio nuovo; registri puliti', async () => {
  const righe: string[] = [];
  const veri = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => { righe.push(a.map(String).join(' ')); };
  try {
    await conFinto(async (f) => {
      const session = sessione();
      let avanti = 0;
      const ascolto = new AscoltoLive(session, { trascrittore: f.remoto({ pausaMs: 50 }), onChange: () => {}, adesso: () => Date.now() + avanti });
      session.goTo(8);
      const esito = await ascolto.accendi('suggerisci');
      assert.ok(esito.ok);
      assert.equal(ascolto.stato().remoto, true);
      await f.chiudi();
      const prima = f.richieste.length;
      // Molti più dei tre errori di fila che spengono l'ascolto per gli altri guasti.
      for (let i = 0; i < 12; i += 1) { ascolto.senti(esito.id, VOCE, false); await attesa(15); }
      assert.equal(ascolto.acceso, true);
      assert.match(ascolto.stato().avviso!, /non raggiungibile\. Riprovo da solo/);
      session.goTo(3);
      assert.equal(session.viewerSnapshot().currentIndex, 3);
      session.goTo(8);
      avanti = 5_000; // ciò che dice adesso comincia dopo il cambio di slide
      await attesa(80);
      await f.apri();
      const nuovo = Buffer.concat([VOCE, VOCE]);
      ascolto.senti(esito.id, nuovo, false);
      await finche(() => ascolto.stato().numero, 'numero diverso dopo la ripresa');
      assert.equal(ascolto.stato().avviso, undefined);
      assert.deepEqual(f.richieste.slice(prima).map((r) => r.corpo.length), [nuovo.length], 'niente audio di prima');
      ascolto.spegni();
      assert.ok(!JSON.stringify(ascolto.stato()).includes('xilofono'));
    });
  } finally {
    Object.assign(console, veri);
  }
  assert.deepEqual(righe, []);
});

test('Chiave rifiutata a metà discorso: dopo tre pezzi si spegne e dice perché', async () => {
  await conFinto(async (f) => {
    const ascolto = new AscoltoLive(sessione(), { trascrittore: f.remoto(), onChange: () => {} });
    const esito = await ascolto.accendi('suggerisci');
    assert.ok(esito.ok);
    f.rispondi = (res) => json(res, 401, {});
    for (let i = 0; i < 3; i += 1) ascolto.senti(esito.id, VOCE, false);
    await finche(() => !ascolto.acceso, 'spento');
    assert.match(ascolto.stato().avviso!, /rifiuta la chiave.*Ascolto spento/);
  });
});

test('Nessun arretrato: dietro un pezzo lento, l’audio invecchiato si butta', async () => {
  let ora = Date.now();
  const sentiti: number[] = [];
  let finisci!: (t: string) => void;
  const trascrittore: Trascrittore = {
    problema: async () => undefined,
    trascrivi: (pcm) => { sentiti.push(pcm.length); return sentiti.length === 1 ? new Promise((r) => { finisci = r; }) : Promise.resolve(''); },
  };
  const ascolto = new AscoltoLive(sessione(), { trascrittore, onChange: () => {}, adesso: () => ora, controlloMs: 100_000 });
  const esito = await ascolto.accendi('suggerisci');
  assert.ok(esito.ok);
  const pezzo = (n: number) => { ascolto.senti(esito.id, Buffer.concat(Array(n).fill(VOCE)), false); };
  pezzo(1);
  pezzo(2);
  pezzo(3);
  ora += 20_000;
  pezzo(4);
  finisci('');
  await attesa(10);
  assert.deepEqual(sentiti, [VOCE.length, VOCE.length * 4]);
  ascolto.spegni();
});

test('Più sale: ascolti accesi insieme limitati, e il posto torna quando uno si spegne', async () => {
  // Gestisce le richieste vere dell'API senza la rete: qui contano solo i limiti.
  const api = creaAscoltoApi({ problema: async () => undefined, trascrivi: async () => '' });
  const accendi = async (s: LiveSession, azione = 'accendi') => {
    const { Readable } = await import('node:stream');
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ azione }))]), { headers: { 'x-regia-token': s.regiaToken }, complete: true });
    let corpo = '';
    const res = { setHeader() {}, writeHead() { return this; }, end(t: string) { corpo = t; }, statusCode: 0 };
    await api.gestisci(req as unknown as IncomingMessage, res as unknown as ServerResponse, s, 'comando');
    return JSON.parse(corpo) as { ok: boolean; message?: string };
  };
  const sale = Array.from({ length: MAX_ASCOLTI + 2 }, (_, i) => sessione(`s${i}`));
  const esiti = await Promise.all(sale.map((s) => accendi(s)));
  assert.equal(esiti.filter((e) => e.ok).length, MAX_ASCOLTI);
  assert.match(esiti.find((e) => !e.ok)!.message!, /troppi ascolti/);
  const accesa = sale[esiti.findIndex((e) => e.ok)];
  const fuori = sale[esiti.findIndex((e) => !e.ok)];
  assert.ok((await accendi(accesa)).ok, 'chi è già acceso può passare a un altro dispositivo');
  await accendi(accesa, 'spegni');
  assert.ok((await accendi(fuori)).ok);
  for (const s of sale) await accendi(s, 'spegni');
  assert.ok(MAX_ASCOLTI * 7 * MAX_AUDIO_BYTES < 32 * 1024 * 1024, 'audio in memoria nel caso peggiore');
});

// --- Che cosa legge il relatore ---------------------------------------------

test('Pagina: prima di accendere si legge dove va l’audio, locale o remoto', () => {
  type Nodo = Record<string, unknown> & { figli: Nodo[]; textContent: string };
  const nodo = (): Nodo => {
    const n = {
      figli: [], textContent: '', hidden: false, dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, value: 'suggerisci', checked: true,
      append(...x: Nodo[]) { n.figli.push(...x); }, prepend() {}, before() {}, after() {}, setAttribute() {}, addEventListener() {}, replaceChildren() {}, querySelector: () => null,
      get lastChild() { return n.figli.at(-1); },
    } as unknown as Nodo;
    return n;
  };
  const tutti: Nodo[] = [];
  let regia!: (e: object) => void;
  const config = Object.assign(nodo(), { textContent: '{"presentationId":"p","regiaToken":"t"}' });
  vm.runInNewContext(readFileSync(new URL('../src/ascoltoPagina.js', import.meta.url), 'utf8'), {
    window: { addEventListener() {} }, navigator: {}, setInterval, clearInterval,
    document: {
      body: nodo(), getElementById: (id: string) => (id === 'dl-config' ? config : nodo()), querySelector: () => nodo(),
      createElement: () => { const n = nodo(); tutti.push(n); return n; },
      addEventListener: (_: string, f: typeof regia) => { regia = f; },
    },
  });
  const dove = () => tutti.find((n) => n.className === 'dl-ascolto-dove')!.textContent;
  assert.equal(dove(), '', 'finché non si sa, non si promette nulla');
  regia({ detail: { ascolto: { acceso: false, disponibile: true } } });
  assert.match(dove(), /si trascrive sul server di questa presentazione.*non si salvano/);
  regia({ detail: { ascolto: { acceso: false, disponibile: true, remoto: true } } });
  assert.match(dove(), /un’altra macchina, gestita da chi lo ospita.*Non va a fornitori esterni.*non si salvano/);
});
