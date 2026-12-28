// Collegamenti ai modelli: server finti in locale, nessuna rete e nessuna chiave vera.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http';
import { createServer as createServerTls } from 'node:https';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { ArchivioModelli } from '../src/modelli/archivio.ts';
import { chiamaApi, type TipoApi } from '../src/modelli/fornitori.ts';
import { GestoreModelli, destinazioneDi, fornitoreCopione, gestoreDaAmbiente } from '../src/modelli/gestore.ts';
import { ModelloError, classificaIndirizzo, controllaDestinazione, leggiIndirizzo, type OpzioniRete } from '../src/modelli/rete.ts';
import { generateValidatedJson } from '../src/llmJson.ts';

const CHIAVE = 'chiave-finta-di-prova-0123456789';
const SEGRETO = 'segreto-finto-solo-per-le-prove-0123456789';
const LOCALE: OpzioniRete = { modo: 'locale' };

interface Vista { url: string; headers: IncomingHttpHeaders; corpo: any }

async function finto(t: TestContext, rispondi: (v: Vista, ...a: Parameters<RequestListener>) => void) {
  const viste: Vista[] = [];
  const server = createServer((req, res) => {
    let testo = '';
    req.on('data', (d) => { testo += d; });
    req.on('end', () => {
      const v = { url: req.url!, headers: req.headers, corpo: JSON.parse(testo) };
      viste.push(v);
      rispondi(v, req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, viste };
}

const json = (res: Parameters<RequestListener>[1], corpo: unknown, stato = 200) => {
  res.writeHead(stato, { 'content-type': 'application/json' });
  res.end(JSON.stringify(corpo));
};

const BUONA: Record<TipoApi, (testo: string) => unknown> = {
  openai: (content) => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
  anthropic: (text) => ({ content: [{ type: 'thinking', thinking: 'no' }, { type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 7, cache_read_input_tokens: 3, output_tokens: 5 } }),
  google: (text) => ({ candidates: [{ content: { parts: [{ text: 'no', thought: true }, { text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 1 } }),
};
const TIPI = Object.keys(BUONA) as TipoApi[];

const chiama = (tipo: TipoApi, indirizzo: string, extra: object = {}, signal?: AbortSignal, rete = LOCALE) =>
  chiamaApi({ tipo, indirizzo, modello: 'modello-1', chiave: CHIAVE, timeoutMs: 2000, ...extra }, { system: 'sistema', prompt: 'testo', signal }, rete);

const errore = (codice: string) => (e: unknown) => {
  assert.ok(e instanceof ModelloError, String(e));
  assert.equal(e.codice, codice, e.message);
  assert.ok(!JSON.stringify([e.message, e.stack, e]).includes(CHIAVE));
  return true;
};

function cartella(t: TestContext): string {
  const d = mkdtempSync(join(tmpdir(), 'live-modelli-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

function gestore(t: TestContext, p: { rete?: OpzioniRete; env?: NodeJS.ProcessEnv; segreto?: string | null; timeoutMs?: number } = {}) {
  const dir = cartella(t);
  const archivio = new ArchivioModelli(dir, p.segreto === null ? undefined : (p.segreto ?? SEGRETO));
  return { dir, archivio, g: new GestoreModelli({ archivio, rete: p.rete ?? LOCALE, env: p.env, timeoutMs: p.timeoutMs }) };
}

// --- API ----------------------------------------------------------------------

for (const tipo of TIPI) {
  test(`${tipo}: richiesta essenziale, testo e consumi letti, chiave solo nella sua intestazione`, async (t) => {
    const s = await finto(t, (_v, _q, res) => json(res, BUONA[tipo](' ciao ')));
    const r = await chiama(tipo, `${s.base}/base/`);
    assert.deepEqual(r, { testo: 'ciao', consumo: { ingresso: 10, uscita: 5 } });
    const [v] = s.viste;
    const attesi = {
      openai: { url: '/base/chat/completions', testata: ['authorization', `Bearer ${CHIAVE}`], corpo: { model: 'modello-1', messages: [{ role: 'system', content: 'sistema' }, { role: 'user', content: 'testo' }], stream: false } },
      anthropic: { url: '/base/v1/messages', testata: ['x-api-key', CHIAVE], corpo: { model: 'modello-1', max_tokens: 8192, system: 'sistema', messages: [{ role: 'user', content: 'testo' }] } },
      google: { url: '/base/models/modello-1:generateContent', testata: ['x-goog-api-key', CHIAVE], corpo: { systemInstruction: { parts: [{ text: 'sistema' }] }, contents: [{ role: 'user', parts: [{ text: 'testo' }] }] } },
    }[tipo];
    assert.equal(v.url, attesi.url);
    assert.deepEqual(v.corpo, attesi.corpo);
    // Elenco chiuso: un'intestazione in più qui è un dato in più che esce.
    const ammesse = ['accept', 'connection', 'content-length', 'content-type', 'host', 'user-agent', attesi.testata[0], ...(tipo === 'anthropic' ? ['anthropic-version'] : [])];
    assert.deepEqual(Object.keys(v.headers).sort(), ammesse.sort());
    assert.equal(v.headers[attesi.testata[0]], attesi.testata[1]);
    const tutto = JSON.stringify(v);
    for (const privato of [hostname(), process.cwd(), userInfo().homedir]) assert.ok(!tutto.includes(privato));
  });

  test(`${tipo}: ogni errore è leggibile e non ripete la chiave rimandata dal fornitore`, async (t) => {
    let stato = 401;
    const s = await finto(t, (v, _q, res) => json(res, { error: { message: `chiave ${CHIAVE} non valida`, eco: v.headers } }, stato));
    for (const [n, codice] of [[401, 'chiave'], [403, 'chiave'], [402, 'limite'], [404, 'non-trovato'], [429, 'limite'], [400, 'rifiutata'], [413, 'rifiutata'], [500, 'servizio'], [529, 'servizio'], [204, 'rifiutata']] as const) {
      stato = n;
      await assert.rejects(chiama(tipo, s.base), errore(codice));
    }
  });

  test(`${tipo}: risposta che ripete la chiave, vuota, troncata o di un'altra forma`, async (t) => {
    let corpo: any = BUONA[tipo](`ecco: ${CHIAVE}`);
    const s = await finto(t, (_v, _q, res) => json(res, corpo));
    await assert.rejects(chiama(tipo, s.base), errore('risposta'));
    for (corpo of [BUONA[tipo]('  '), {}, [], null, { choices: 'x', content: 3, candidates: {} }]) {
      await assert.rejects(chiama(tipo, s.base), errore('risposta'));
    }
    corpo = BUONA[tipo]('mezza');
    if (tipo === 'openai') corpo.choices[0].finish_reason = 'length';
    if (tipo === 'anthropic') corpo.stop_reason = 'max_tokens';
    if (tipo === 'google') corpo.candidates[0].finishReason = 'MAX_TOKENS';
    await assert.rejects(chiama(tipo, s.base), (e: ModelloError) => errore('troncata')(e) && e.consumo?.uscita === 5);
  });
}

test('consumi non dichiarati: restano sconosciuti, non diventano zero', async (t) => {
  const s = await finto(t, (_v, _q, res) => json(res, { choices: [{ message: { content: 'ok' } }] }));
  assert.equal((await chiama('openai', s.base)).consumo, undefined);
});

test('lentezza, annullamento, rinvii, risposta enorme, connessione interrotta, server spento', async (t) => {
  let arrivate = 0;
  const altrove = await finto(t, (_v, _q, res) => { arrivate += 1; json(res, BUONA.openai('rubata')); });
  let modo = 'muto';
  const s = await finto(t, (_v, _q, res) => {
    if (modo === 'rinvio') { res.writeHead(307, { location: `${altrove.base}/v1` }); res.end(); }
    if (modo === 'goccia') { res.writeHead(200); const i = setInterval(() => res.write(' '), 20); res.on('close', () => clearInterval(i)); }
    if (modo === 'enorme') { res.writeHead(200); const pezzo = 'x'.repeat(65536); const vai = () => { while (!res.destroyed && res.write(pezzo)); }; res.on('drain', vai); vai(); }
    if (modo === 'rotta') { res.writeHead(200, { 'content-length': '500' }); res.write('{'); setTimeout(() => res.destroy(), 20); }
    if (modo === 'gzip') { res.writeHead(200, { 'content-encoding': 'gzip' }); res.end('x'); }
  });
  await assert.rejects(chiama('openai', s.base, { timeoutMs: 80 }), errore('tempo'));
  modo = 'goccia'; // risponde sempre qualcosa: il tempo massimo vale sul totale
  await assert.rejects(chiama('openai', s.base, { timeoutMs: 150 }), errore('tempo'));
  modo = 'muto';
  const c = new AbortController();
  setTimeout(() => c.abort(), 40);
  await assert.rejects(chiama('openai', s.base, {}, c.signal), errore('annullata'));
  await assert.rejects(chiama('openai', s.base, {}, AbortSignal.abort()), errore('annullata'));
  modo = 'rinvio';
  await assert.rejects(chiama('openai', s.base), errore('rinvio'));
  assert.equal(arrivate, 0);
  modo = 'enorme';
  await assert.rejects(chiama('openai', s.base), errore('troppo-lunga'));
  modo = 'rotta';
  await assert.rejects(chiama('openai', s.base), errore('rete'));
  modo = 'gzip';
  await assert.rejects(chiama('openai', s.base), errore('risposta'));
  await assert.rejects(chiama('openai', 'http://127.0.0.1:1'), errore('rete'));
});

test('un proxy nell’ambiente non riceve le richieste', async (t) => {
  let alProxy = 0;
  const proxy = await finto(t, (_v, _q, res) => { alProxy += 1; json(res, {}); });
  const s = await finto(t, (_v, _q, res) => json(res, BUONA.openai('ok')));
  // Node legge queste variabili all'avvio: serve un processo nuovo.
  const modulo = new URL('../src/modelli/fornitori.ts', import.meta.url).href;
  const codice = `import { chiamaApi } from ${JSON.stringify(modulo)};
    const r = await chiamaApi({ tipo: 'openai', indirizzo: ${JSON.stringify(s.base)}, modello: 'm', timeoutMs: 5000 }, { system: '', prompt: '' }, { modo: 'locale' });
    process.stdout.write(r.testo);`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', codice], {
    env: { PATH: process.env.PATH, HTTP_PROXY: proxy.base, http_proxy: proxy.base, NODE_USE_ENV_PROXY: '1', NO_PROXY: '', no_proxy: '' },
  });
  assert.equal(stdout, 'ok');
  assert.equal(alProxy, 0);
});

// --- Indirizzi ------------------------------------------------------------------

test('classificazione degli indirizzi: casa, pubblico, vietato', () => {
  const casi: Record<string, string[]> = {
    casa: ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '::1', 'fd12::1', '::ffff:10.0.0.1', '::ffff:7f00:1'],
    pubblico: ['8.8.8.8', '172.32.0.1', '172.15.0.1', '100.128.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808'],
    vietato: ['169.254.169.254', '100.100.100.200', '168.63.129.16', '0.0.0.0', '192.0.0.192', '224.0.0.1', '255.255.255.255', '198.18.0.1', '203.0.113.5', '::', 'fe80::1', 'fe80::1%en0', 'ff02::1', 'fd00:ec2::254', '::ffff:169.254.169.254', '64:ff9b::a00:1', '2002:7f00:1::', '2001:db8::1', '2001::1', '::127.0.0.1', 'nome', ''],
  };
  for (const [atteso, ips] of Object.entries(casi)) for (const ip of ips) assert.equal(classificaIndirizzo(ip), atteso, ip);
});

test('servizio condiviso: solo host pubblici in https, comunque siano scritti', async () => {
  const nomi: Record<string, string[]> = { 'interno.test': ['10.0.0.5'], 'misto.test': ['8.8.8.8', '127.0.0.1'], 'meta.test': ['169.254.169.254'], 'buono.test': ['8.8.8.8'], localhost: ['127.0.0.1', '::1'], 'vuoto.test': [] };
  const rete: OpzioniRete = { modo: 'pubblica', risolvi: async (h) => nomi[h] ?? [] };
  const prova = (u: string) => controllaDestinazione(leggiIndirizzo(u), rete);
  for (const u of ['https://127.0.0.1', 'https://2130706433', 'https://0x7f.1', 'https://0177.0.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://169.254.169.254', 'https://0', 'https://10.0.0.1:8443', 'https://localhost', 'https://interno.test', 'https://misto.test', 'https://meta.test', 'http://buono.test', 'http://8.8.8.8']) {
    await assert.rejects(prova(u), errore('indirizzo'), u);
  }
  await assert.rejects(prova('https://vuoto.test'), errore('rete'));
  assert.equal((await prova('https://buono.test')).dove, 'fuori');
});

test('installazione propria: rete di casa sì, metadati cloud e http verso Internet no', async () => {
  const rete: OpzioniRete = { modo: 'locale', risolvi: async (h) => (h === 'nas.test' ? ['192.168.1.9'] : ['8.8.8.8']) };
  assert.equal((await controllaDestinazione(new URL('http://nas.test:11434/v1'), rete)).dove, 'casa');
  for (const u of ['http://169.254.169.254', 'http://fuori.test', 'http://[fe80::1]']) await assert.rejects(controllaDestinazione(new URL(u), rete), errore('indirizzo'), u);
});

test('indirizzo: niente credenziali, parametri, altri protocolli', () => {
  for (const u of ['ftp://x.test', 'file:///etc/passwd', 'https://a:b@x.test', 'https://x.test/?key=1', 'https://x.test/#a', 'https://x.test/?', 'niente', '']) {
    assert.throws(() => leggiIndirizzo(u), errore('indirizzo'), u);
  }
});

test('cambio di DNS: il nome si risolve una volta per richiesta e si controlla ogni volta', async (t) => {
  const s = await finto(t, (_v, _q, res) => json(res, BUONA.openai('ok')));
  const porta = new URL(s.base).port;
  let risoluzioni = 0;
  let ip = '127.0.0.1';
  const rete: OpzioniRete = { modo: 'locale', risolvi: async () => { risoluzioni += 1; return [ip]; } };
  const casa = { dove: 'casa' as const };
  assert.equal((await chiama('openai', `http://modello.test:${porta}`, casa, undefined, rete)).testo, 'ok');
  assert.equal(risoluzioni, 1, 'controllo e connessione usano la stessa risposta');
  assert.equal(s.viste[0].headers.host, `modello.test:${porta}`);
  ip = '8.8.8.8'; // «resta in casa» non è più vero
  await assert.rejects(chiama('openai', `https://modello.test:${porta}`, casa, undefined, rete), (e: Error) => errore('indirizzo')(e) && /Non è stato inviato nulla/.test(e.message));
  // Da pubblico a interno, su un servizio condiviso.
  ip = '127.0.0.1';
  await assert.rejects(chiama('openai', `https://modello.test:${porta}`, { dove: 'fuori' }, undefined, { ...rete, modo: 'pubblica' }), errore('indirizzo'));
  assert.equal(s.viste.length, 1);
});

test('https: certificato verificato sul nome, connessione agli indirizzi controllati', async (t) => {
  const dir = cartella(t);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=modello.test', '-addext', 'subjectAltName=DNS:modello.test', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  } catch {
    t.skip('openssl non disponibile');
    return;
  }
  const cert = readFileSync(join(dir, 'c'), 'utf8');
  const server = createServerTls({ key: readFileSync(join(dir, 'k')), cert }, (_q, res) => json(res, BUONA.openai('sicuro')));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const porta = (server.address() as AddressInfo).port;
  // Il server finto fa la parte di un host pubblico.
  const rete: OpzioniRete = { modo: 'pubblica', risolvi: async () => ['127.0.0.1'], classifica: () => 'pubblico' };
  assert.equal((await chiama('openai', `https://modello.test:${porta}`, {}, undefined, { ...rete, ca: cert })).testo, 'sicuro');
  await assert.rejects(chiama('openai', `https://altro.test:${porta}`, {}, undefined, { ...rete, ca: cert }), errore('rete'));
  await assert.rejects(chiama('openai', `https://modello.test:${porta}`, {}, undefined, rete), (e: Error) => errore('rete')(e) && /certificato/.test(e.message));
});

// --- Configurazione e chiavi -------------------------------------------------------

const dati = (indirizzo: string, extra: object = {}) => ({ nome: 'Uno', tipo: 'openai', indirizzo, modello: 'modello-1', chiave: CHIAVE, ...extra });

test('chiavi: cifrate, file 0600, mai nello stato; sostituire ed eliminare', async (t) => {
  const s = await finto(t, (_v, _q, res) => json(res, BUONA.openai('ok')));
  const { g, dir } = gestore(t);
  const id = await g.salva(undefined, dati(s.base));
  await g.scegli({ predefinito: id });
  await g.fornitore('scrittura', 'p1').generate({ system: 's', prompt: 'p' });
  assert.equal(s.viste[0].headers.authorization, `Bearer ${CHIAVE}`);
  const impronte = [CHIAVE, SEGRETO, Buffer.from(CHIAVE).toString('base64'), Buffer.from(CHIAVE).toString('hex')];
  const file = readdirSync(dir);
  assert.deepEqual(file.sort(), ['modelli-consumi.jsonl', 'modelli.json']);
  for (const f of file) {
    assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
    for (const i of impronte) assert.ok(!readFileSync(join(dir, f), 'utf8').includes(i), f);
  }
  const stato = JSON.stringify(g.stato());
  for (const i of impronte) assert.ok(!stato.includes(i));
  const cifrata = JSON.parse(readFileSync(join(dir, 'modelli.json'), 'utf8')).collegamenti[0].chiave;
  for (const v of Object.values(cifrata)) assert.ok(!stato.includes(v as string), 'nemmeno il testo cifrato esce');

  await g.salva(id, dati(s.base, { chiave: '', nome: 'Rinominato' }));
  await g.fornitore('scrittura', 'p1').generate({ system: 's', prompt: 'p' });
  assert.equal(s.viste[1].headers.authorization, `Bearer ${CHIAVE}`, 'senza una nuova chiave resta quella salvata');
  await g.salva(id, dati(s.base, { chiave: 'seconda-chiave-finta' }));
  await g.fornitore('scrittura', 'p1').generate({ system: 's', prompt: 'p' });
  assert.equal(s.viste[2].headers.authorization, 'Bearer seconda-chiave-finta');
  g.eliminaChiave(id);
  await g.fornitore('scrittura', 'p1').generate({ system: 's', prompt: 'p' });
  assert.equal(s.viste[3].headers.authorization, undefined);
});

test('chiavi: cambiare destinazione non fa partire la chiave salvata verso un altro server', async (t) => {
  const s = await finto(t, (_v, _q, res) => json(res, BUONA.openai('ok')));
  const { g, dir } = gestore(t);
  const id = await g.salva(undefined, dati(`${s.base}/v1`));
  for (const cambio of [{ indirizzo: `${s.base}/v2` }, { indirizzo: 'http://127.0.0.1:9/v1' }, { tipo: 'google' }]) {
    await assert.rejects(g.salva(id, dati(`${s.base}/v1`, { chiave: '', ...cambio })), errore('chiave'));
  }
  // Nemmeno modificando il file a mano: la chiave è legata all'indirizzo.
  const f = join(dir, 'modelli.json');
  writeFileSync(f, readFileSync(f, 'utf8').replace(`${s.base}/v1`, `${s.base}/v3`));
  g.scegli({ predefinito: id });
  await assert.rejects(g.fornitore('scrittura', 'p').generate({ system: '', prompt: '' }), errore('configurazione'));
  assert.equal(s.viste.length, 0);
});

test('senza segreto di cifratura: chiave rifiutata con spiegazione, modello senza chiave ammesso', async (t) => {
  for (const segreto of [null, 'corto']) {
    const { g, dir } = gestore(t, { segreto });
    await assert.rejects(g.salva(undefined, dati('http://127.0.0.1:9')), (e: Error) => errore('configurazione')(e) && /DIFFEREN_LIVE_MODELLI_SECRET/.test(e.message));
    assert.ok(!existsSync(join(dir, 'modelli.json')));
    await g.salva(undefined, dati('http://127.0.0.1:9', { chiave: '' }));
    assert.equal(g.stato().puoSalvareChiavi, false);
  }
});

test('segreto cambiato o file rovinato: errore chiaro, file non sovrascritto, permessi ristretti', async (t) => {
  const { g, dir } = gestore(t);
  const id = await g.salva(undefined, dati('http://127.0.0.1:9'));
  g.scegli({ predefinito: id });
  const f = join(dir, 'modelli.json');
  chmodSync(f, 0o644);
  const altro = new GestoreModelli({ archivio: new ArchivioModelli(dir, 'un-altro-segreto-finto-0123456789-abcdef'), rete: LOCALE });
  assert.equal(statSync(f).mode & 0o777, 0o600);
  await assert.rejects(altro.fornitore('verifica', 'p').generate({ system: '', prompt: '' }), errore('configurazione'));
  writeFileSync(f, '{rotto');
  await assert.rejects(g.salva(undefined, dati('http://127.0.0.1:9')), errore('configurazione'));
  assert.equal(readFileSync(f, 'utf8'), '{rotto');
});

test('dati non validi: rifiutati prima di salvare, chiave nel campo sbagliato compresa', async (t) => {
  const { g } = gestore(t);
  const u = 'http://127.0.0.1:9';
  for (const cattivo of [{ nome: '' }, { nome: 'a\nb' }, { modello: 'a b' }, { modello: '../../x?y' }, { tipo: 'constructor' }, { tipo: ['openai'] }, { chiave: 'con\r\nintestazione: x' }, { nome: CHIAVE }, { modello: CHIAVE }]) {
    await assert.rejects(g.salva(undefined, dati(u, cattivo)), errore('configurazione'), JSON.stringify(cattivo));
  }
  assert.equal(g.stato().collegamenti.length, 0);
});

test('etichetta ricavata dall’indirizzo; un server locale che inoltra al cloud non «resta in casa»', () => {
  const d = (indirizzo: string, dove: 'casa' | 'fuori', modello = 'm') => destinazioneDi({ indirizzo, dove, modello });
  assert.deepEqual(d('http://localhost:11434/v1', 'casa'), { dove: 'casa', etichetta: 'resta in casa' });
  assert.equal(d('https://api.openai.com/v1', 'fuori').etichetta, 'va a OpenAI');
  assert.equal(d('https://api.openai.com.esempio.test/v1', 'fuori').etichetta, 'va a api.openai.com.esempio.test');
  assert.equal(d('http://localhost:11434/v1', 'casa', 'grande:120b-cloud').dove, 'fuori');
});

// --- Scelte, riserva, limiti --------------------------------------------------------

/** Un modello «esterno» finto: stesso server, altro nome, classificato pubblico e in https solo di nome. */
async function casaEFuori(t: TestContext, statoCasa: () => number, env?: NodeJS.ProcessEnv) {
  const s = await finto(t, (v, _q, res) => (v.corpo.model === 'casa' ? json(res, BUONA.openai('da casa'), statoCasa()) : json(res, BUONA.openai(`da ${v.corpo.model}`))));
  const x = gestore(t, { env });
  const casa = await x.g.salva(undefined, dati(s.base, { nome: 'Casa', modello: 'casa' }));
  const casa2 = await x.g.salva(undefined, dati(s.base, { nome: 'Casa 2', modello: 'casa2' }));
  // «-cloud» è l'unico modo di avere un modello esterno raggiungibile senza rete.
  const fuori = await x.g.salva(undefined, dati(s.base, { nome: 'Fuori', modello: 'uno-cloud' }));
  const fuori2 = await x.g.salva(undefined, dati(s.base, { nome: 'Fuori 2', modello: 'due-cloud' }));
  const gen = (compito: 'scrittura' | 'verifica' | 'dal-vivo' = 'scrittura', p = 'p') => x.g.fornitore(compito, p).generate({ system: '', prompt: 'x' });
  return { ...x, s, casa, casa2, fuori, fuori2, gen };
}

test('scelta per compito, con il predefinito per gli altri; vale subito', async (t) => {
  const x = await casaEFuori(t, () => 200);
  assert.equal(x.g.disponibile('dal-vivo'), false);
  await assert.rejects(x.gen(), errore('configurazione'));
  x.g.scegli({ predefinito: x.casa, compiti: { 'dal-vivo': x.fuori } });
  assert.equal(await x.gen('scrittura'), 'da casa');
  assert.equal(await x.gen('dal-vivo'), 'da uno-cloud');
  x.g.scegli({ predefinito: x.fuori });
  assert.equal(await x.gen('scrittura'), 'da uno-cloud');
  assert.throws(() => x.g.elimina(x.fuori), errore('configurazione'));
  assert.throws(() => x.g.scegli({ predefinito: 'inventato' }), errore('configurazione'));
});

test('riserva: mai da casa a fuori, né dal comando a fuori; ammessa negli altri casi', async (t) => {
  const x = await casaEFuori(t, () => 500, { COPIONE_LLM_CMD: '/usr/bin/false' });
  x.g.scegli({ predefinito: x.casa, riserva: x.fuori });
  assert.deepEqual(x.g.stato().riservaEsclusa, ['scrittura', 'verifica', 'dal-vivo', 'sala-prova', 'versioni', 'dopo-incontro', 'seguito']);
  await assert.rejects(x.gen(), (e: Error) => errore('servizio')(e) && /riserva non è stata usata/.test(e.message));
  assert.ok(x.s.viste.every((v) => v.corpo.model === 'casa'), 'nulla è uscito');
  x.g.scegli({ predefinito: 'comando', riserva: x.fuori });
  await assert.rejects(x.gen(), errore('servizio'));
  assert.ok(x.s.viste.every((v) => v.corpo.model === 'casa'));
  x.g.scegli({ predefinito: x.casa, riserva: x.casa2 });
  assert.equal(await x.gen(), 'da casa2');
  assert.deepEqual(x.g.stato().riservaEsclusa, []);
});

test('riserva: un modello esterno che non risponde passa a quella scelta; un annullamento no', async (t) => {
  let risposte = 0;
  const s = await finto(t, (v, _q, res) => {
    if (v.corpo.model === 'due-cloud') { risposte += 1; json(res, BUONA.openai('riserva')); } else if (v.corpo.model === 'uno-cloud') json(res, {}, 503);
  });
  const { g } = gestore(t);
  const uno = await g.salva(undefined, dati(s.base, { modello: 'uno-cloud' }));
  const due = await g.salva(undefined, dati(s.base, { modello: 'due-cloud' }));
  const muto = await g.salva(undefined, dati(s.base, { modello: 'muto-cloud' }));
  g.scegli({ predefinito: uno, riserva: due });
  assert.equal(await g.fornitore('verifica', 'p').generate({ system: '', prompt: '' }), 'riserva');
  g.scegli({ predefinito: muto, riserva: due });
  await assert.rejects(g.fornitore('verifica', 'p').generate({ system: '', prompt: '', signal: AbortSignal.timeout(50) }), errore('annullata'));
  assert.equal(risposte, 1);
});

test('fornitori ammessi: valgono al salvataggio, nella scelta e a ogni chiamata', async (t) => {
  const x = await casaEFuori(t, () => 200, { COPIONE_LLM_CMD: '/usr/bin/true' });
  x.g.scegli({ predefinito: x.fuori });
  x.g.impostaLimiti({ ammessi: ['casa'] });
  await assert.rejects(x.gen(), errore('non-ammesso'));
  assert.equal((await x.g.prova(x.fuori)).ok, false);
  assert.throws(() => x.g.scegli({ predefinito: 'comando' }), errore('non-ammesso'));
  await assert.rejects(x.g.salva(undefined, dati(x.s.base, { modello: 'altro-cloud' })), errore('non-ammesso'));
  assert.equal(x.s.viste.length, 0);
  x.g.scegli({ predefinito: x.casa });
  assert.equal(await x.gen(), 'da casa');
  assert.throws(() => x.g.impostaLimiti({ ammessi: ['https://x.test/'] }), errore('configurazione'));
});

test('consumi per presentazione e tetto: si ferma prima della chiamata e non passa alla riserva', async (t) => {
  const x = await casaEFuori(t, () => 200);
  x.g.scegli({ predefinito: x.casa, riserva: x.casa2 });
  x.g.impostaLimiti({ tetto: 30 });
  await x.gen('scrittura', 'a');
  await x.gen('verifica', 'a');
  await assert.rejects(x.gen('scrittura', 'a'), errore('tetto'));
  assert.equal(await x.gen('scrittura', 'b'), 'da casa');
  assert.equal(x.s.viste.length, 3);
  assert.deepEqual(x.g.stato().consumi, [
    { presentazione: 'a', chiamate: 2, nonDichiarate: 0, ingresso: 20, uscita: 10 },
    { presentazione: 'b', chiamate: 1, nonDichiarate: 0, ingresso: 10, uscita: 5 },
  ]);
  for (const tetto of [0, -1, 1.5, 'x']) assert.throws(() => x.g.impostaLimiti({ tetto }), errore('configurazione'));
});

test('servizio condiviso: un modello di casa salvato prima non si usa più', async (t) => {
  const x = await casaEFuori(t, () => 200);
  x.g.scegli({ predefinito: x.casa });
  const condiviso = new GestoreModelli({ archivio: x.archivio, rete: { modo: 'pubblica' } });
  assert.match(condiviso.stato().collegamenti[0].blocco ?? '', /rete interna/);
  for (const id of [x.casa, x.fuori]) {
    x.archivio.scrivi({ ...x.archivio.leggi(), predefinito: id });
    await assert.rejects(condiviso.fornitore('scrittura', 'p').generate({ system: '', prompt: '' }), ModelloError);
  }
  assert.equal(x.s.viste.length, 0);
});

// --- Comando esterno e ambiente ------------------------------------------------------

test('COPIONE_LLM_CMD: vale finché non si sceglie altro, e il suo errore non esce', async (t) => {
  const dir = cartella(t);
  const cmd = join(dir, 'modello.sh');
  writeFileSync(cmd, '#!/bin/sh\ncat >/dev/null\necho dal comando\n', { mode: 0o700 });
  const x = await casaEFuori(t, () => 200, { COPIONE_LLM_CMD: cmd });
  assert.equal(x.g.stato().predefinito, 'comando');
  assert.equal(await x.gen(), 'dal comando');
  assert.ok(!JSON.stringify(x.g.stato()).includes(cmd), 'il percorso del comando non va al browser');
  x.g.scegli({ predefinito: x.casa, compiti: { verifica: 'comando' } });
  assert.equal(await x.gen('scrittura'), 'da casa');
  assert.equal(await x.gen('verifica'), 'dal comando');
  writeFileSync(cmd, '#!/bin/sh\necho "percorso segreto" >&2\nexit 3\n');
  t.mock.method(console, 'error', () => {});
  await assert.rejects(x.gen('verifica'), (e: Error) => errore('servizio')(e) && !/segreto|modello\.sh/.test(e.message));
  // Comando tolto dall'ambiente ma ancora scelto: errore, non un altro modello.
  const senza = new GestoreModelli({ archivio: x.archivio, rete: LOCALE });
  await assert.rejects(senza.fornitore('verifica', 'p').generate({ system: '', prompt: '' }), errore('non-ammesso'));
});

test('ambiente: senza cartella dati resta tutto come prima; valori sbagliati fermano', (t) => {
  assert.equal(gestoreDaAmbiente({}, 'locale'), undefined);
  assert.equal(fornitoreCopione(undefined, 'scrittura', 'p', {}).name, 'fake-deterministic');
  const DIFFEREN_LIVE_DATA_DIR = cartella(t);
  const g = gestoreDaAmbiente({ DIFFEREN_LIVE_DATA_DIR }, 'pubblica')!;
  assert.equal(g.stato().modo, 'pubblica');
  assert.equal(fornitoreCopione(g, 'scrittura', 'p', {}).name, 'fake-deterministic');
  assert.throws(() => gestoreDaAmbiente({ DIFFEREN_LIVE_DATA_DIR, DIFFEREN_LIVE_MODELLI_RETE: 'tutto' }, 'pubblica'), errore('configurazione'));
  assert.throws(() => gestoreDaAmbiente({ DIFFEREN_LIVE_DATA_DIR, DIFFEREN_LIVE_MODELLI_SECRET: 'corto' }, 'pubblica'), errore('configurazione'));
});

// --- Prova -------------------------------------------------------------------------

/** Risponde come un modello che sa fare il suo lavoro, sulla domanda della prova. */
export function rispostaProva(system: string): string {
  return /"problemi"/.test(system)
    ? JSON.stringify({ ok: true, problemi: [] })
    : JSON.stringify({ esito: 'presente', titolo: 'Alberi del parco', testo: 'Nel parco ci sono 420 alberi.', note: 'Dato del censimento.', citazioni: [{ slide: 1, testo: 'Il parco ha 420 alberi' }] });
}

test('prova: adatto, risponde ma non adatto, non risponde', async (t) => {
  let modo = 'buono';
  const s = await finto(t, (v, _q, res) => {
    if (modo === 'buono') json(res, BUONA.openai(rispostaProva(v.corpo.messages[0].content)));
    else if (modo === 'chiacchiera') json(res, BUONA.openai('Ciao! Come posso aiutarti?'));
    else json(res, { error: CHIAVE }, 401);
  });
  const { g } = gestore(t);
  const id = await g.salva(undefined, dati(s.base));
  const buona = await g.prova(id);
  assert.deepEqual([buona.ok, buona.dalVivo, buona.consumo], [true, 'adatto', { ingresso: 20, uscita: 10 }], buona.messaggio);
  modo = 'chiacchiera';
  assert.deepEqual((({ ok, dalVivo }) => [ok, dalVivo])(await g.prova(id)), [true, 'non-adatto']);
  modo = 'no';
  const no = await g.prova(id);
  assert.deepEqual([no.ok, no.dalVivo], [false, 'non-adatto']);
  assert.match(no.messaggio, /rifiutato la chiave/);
  assert.ok(!JSON.stringify(no).includes(CHIAVE));
  assert.deepEqual(g.stato().consumi, [], 'le prove non pesano su nessuna presentazione');
});

test('l’errore del modello resta riconoscibile attraverso il copione', async (t) => {
  const s = await finto(t, (_v, _q, res) => json(res, {}, 401));
  const { g } = gestore(t);
  g.scegli({ predefinito: await g.salva(undefined, dati(s.base)) });
  await assert.rejects(
    generateValidatedJson({ provider: g.fornitore('scrittura', 'p'), system: '', prompt: '', validate: () => ({ ok: true, value: 1 }) }),
    (e: Error) => errore('chiave')(e.cause),
  );
  assert.equal(s.viste.length, 1, 'una chiave rifiutata non si ritenta');
});

test('copione: la riga di comando usa la configurazione; un errore resta leggibile e senza chiave', async (t) => {
  const s = await finto(t, (v, _q, res) => json(res, { eco: v.headers }, 401));
  const { g, dir } = gestore(t);
  g.scegli({ predefinito: await g.salva(undefined, dati(s.base)) });
  const lavoro = join(dir, 'presentazione');
  const cli = new URL('../src/cli.ts', import.meta.url).pathname;
  const env = { PATH: process.env.PATH, DIFFEREN_LIVE_DATA_DIR: dir, DIFFEREN_LIVE_MODELLI_SECRET: SEGRETO };
  await promisify(execFile)(process.execPath, [cli, 'nuova', lavoro, 'Presentazione sul parco, 5 minuti'], { env });
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'rigira', lavoro], { env }), (e: { stderr: string }) => /rifiutato la chiave/.test(e.stderr) && !e.stderr.includes(CHIAVE));
  assert.equal(s.viste.length, 1);
  for (const f of readdirSync(lavoro)) assert.ok(!readFileSync(join(lavoro, f), 'utf8').includes(CHIAVE), f);
});

test('copione: chi controlla usa il modello di «verifica», gli altri quello di «scrittura»', async (t) => {
  const lavoro = join(cartella(t), 'copione.jsonl');
  writeFileSync(lavoro, '');
  let verifiche = 0;
  const verifica = { name: 'verifica', generate: async () => { verifiche += 1; throw new Error('fermo qui'); } };
  const { addHumanMessage, runRound } = await import('../src/orchestrator.ts');
  const { createEmptyPresentation } = await import('../../client/src/schema/types.ts');
  addHumanMessage(lavoro, 'Presentazione sul parco, 5 minuti');
  await assert.rejects(
    runRound(lavoro, createEmptyPresentation('p', 'Il parco'), { slides: [] } as never, { testo: 'Presentazione sul parco, 5 minuti', temaMinuti: 5 }, fornitoreCopione(undefined, 'scrittura', 'p', {}), undefined, verifica),
    /cliente-difficile/,
  );
  assert.equal(verifiche, 1);
});
