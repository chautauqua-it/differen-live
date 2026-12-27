// Impostazioni › Modelli via HTTP: accesso, CSRF e ricerca della chiave
// ovunque possa finire (risposte, eventi, registro, file).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ArchivioModelli } from '../../copione/src/modelli/archivio.ts';
import { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { createSignedLink } from '../src/links.ts';
import { LiveRegistry } from '../src/live.ts';
import { FilePresentationSource } from '../src/presentationContent.ts';
import { buildDeps } from '../src/serve.ts';
import { ConfigError } from '../src/security.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN = 'chiave-admin-finta-di-prova';
const CHIAVE = 'chiave-finta-del-modello-9876543210';
const SEGRETO = 'segreto-finto-solo-per-le-prove-0123456789';
const ID = 'biblioteca-quartiere';
const COOKIE = 'differen_live_impostazioni';

interface Esito { stato: number; testo: string; json: any; headers: IncomingHttpHeaders }

/** Con node:http, perché fetch non lascia scrivere Origin, Host e Cookie. */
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
    req.end(corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
  });
}

async function ascolta(t: TestContext, server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function avvia(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'live-impostazioni-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const modelli = new GestoreModelli({ archivio: new ArchivioModelli(dir, SEGRETO), rete: { modo: 'locale' } });
  const base = await ascolta(t, createHttpServer({
    secret: 's'.repeat(32), adminKey: ADMIN, modelli,
    store: new RevocationStore(join(dir, 'revoche.json')), log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new FilePresentationSource(new URL('../../examples', import.meta.url).pathname), liveRegistry: new LiveRegistry(),
  }));
  const api = '/impostazioni/api/';
  const entra = async () => {
    const r = await chiedi(base, 'POST', `${api}accesso`, {}, { chiave: ADMIN });
    assert.equal(r.stato, 200, r.testo);
    const cookie = r.headers['set-cookie']![0].split(';')[0];
    const csrf = (await chiedi(base, 'GET', `${api}stato`, { cookie })).json.csrf as string;
    return { cookie, 'x-csrf-token': csrf };
  };
  return { dir, base, api, modelli, entra };
}

/** Modello finto che sa rispondere alla prova e alle domande. `guasto` rimanda indietro la chiave. */
async function modelloFinto(t: TestContext) {
  const stato = { guasto: false, richieste: 0 };
  const base = await ascolta(t, createServer((req, res) => {
    let testo = '';
    req.on('data', (d) => { testo += d; });
    req.on('end', () => {
      stato.richieste += 1;
      if (stato.guasto) {
        res.writeHead(401, { 'x-eco': String(req.headers.authorization) });
        res.end(JSON.stringify({ error: { message: `chiave errata: ${req.headers.authorization}` } }));
        return;
      }
      const [sistema, utente] = JSON.parse(testo).messages.map((m: { content: string }) => m.content);
      const materiale = JSON.parse(utente.split('\n')[1]);
      const s = materiale.slide.find((x: { testo: string }) => x.testo.length > 20);
      const frase = s.testo.split('\n')[0].slice(0, 120);
      const contenuto = /"problemi"/.test(sistema)
        ? { ok: true, problemi: [] }
        : { esito: 'presente', titolo: 'Risposta', testo: frase, note: 'Dal materiale.', citazioni: [{ slide: s.numero, testo: frase }] };
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(contenuto) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  }));
  return { base, stato };
}

const collegamento = (indirizzo: string, extra: object = {}) => ({ nome: 'Uno', tipo: 'openai', indirizzo, modello: 'm1', chiave: CHIAVE, ...extra });

test('senza accesso: pagina vuota, API chiuse, nessun token nell’indirizzo', async (t) => {
  const { base, api, dir } = await avvia(t);
  const pagina = await chiedi(base, 'GET', '/impostazioni/modelli');
  assert.equal(pagina.stato, 200);
  assert.match(String(pagina.headers['content-security-policy']), /script-src 'self'/);
  assert.equal(pagina.headers['cache-control'], 'no-store');
  assert.ok(!/<script(?![^>]*src=)|<style| style=| on\w+=/.test(pagina.testo), 'niente codice o stili in linea');
  assert.equal((await chiedi(base, 'GET', '/impostazioni')).headers.location, '/impostazioni/modelli');
  for (const [m, p] of [['GET', 'stato'], ['POST', 'collegamenti'], ['POST', 'scelte'], ['POST', 'limiti'], ['DELETE', 'collegamenti/x'], ['POST', 'collegamenti/x/prova']]) {
    assert.equal((await chiedi(base, m, api + p, {}, m === 'POST' ? {} : undefined)).stato, 401, p);
    assert.equal((await chiedi(base, m, `${api}${p}?chiave=${ADMIN}&token=${ADMIN}`, { 'x-admin-key': 'sbagliata', cookie: `${COOKIE}=${ADMIN}` }, m === 'POST' ? {} : undefined)).stato, 401, p);
  }
  for (const p of ['/impostazioni/risorse/../../security.ts', '/impostazioni/risorse/constructor', '/impostazioni/altro']) assert.equal((await chiedi(base, 'GET', p)).stato, 404, p);
  assert.ok(!readdirSync(dir).includes('modelli.json'));
});

test('accesso: cookie protetto, tentativi limitati, uscita che vale davvero', async (t) => {
  const { base, api, entra } = await avvia(t);
  const r = await chiedi(base, 'POST', `${api}accesso`, { 'x-forwarded-proto': 'https' }, { chiave: ADMIN });
  assert.match(r.headers['set-cookie']![0], /; Path=\/impostazioni; HttpOnly; SameSite=Strict; Secure$/);
  assert.ok(!r.headers['set-cookie']![0].includes(ADMIN));
  const s = await entra();
  assert.equal((await chiedi(base, 'POST', `${api}uscita`, s, {})).stato, 200);
  assert.equal((await chiedi(base, 'GET', `${api}stato`, s)).stato, 401);
  const stati: number[] = [];
  for (let i = 0; i < 6; i += 1) stati.push((await chiedi(base, 'POST', `${api}accesso`, { 'x-forwarded-for': '198.51.100.7' }, { chiave: `no${i}` })).stato);
  assert.deepEqual(stati, [403, 403, 403, 403, 403, 429]);
});

test('X-Admin-Key: i tentativi sbagliati sono limitati e, oltre il limite, nemmeno la chiave giusta passa', async (t) => {
  const { base, api } = await avvia(t);
  const prova = (chiave: string) => chiedi(base, 'GET', `${api}stato`, { 'x-admin-key': chiave }).then((r) => r.stato);
  for (let i = 0; i < 120; i += 1) assert.equal(await prova(`sbagliata-${i}`), 401);
  assert.equal(await prova('sbagliata'), 429);
  assert.equal(await prova(ADMIN), 429);
});

test('CSRF: servono codice, JSON e stessa origine; con X-Admin-Key funziona anche uno script', async (t) => {
  const { base, api, entra, modelli } = await avvia(t);
  const s = await entra();
  const dati = { ammessi: ['casa'], tetto: null };
  const prova = (h: Record<string, string>, corpo: unknown = dati) => chiedi(base, 'POST', `${api}limiti`, h, corpo).then((r) => r.stato);
  assert.equal(await prova({ cookie: s.cookie }), 403);
  assert.equal(await prova({ ...s, 'x-csrf-token': 'x'.repeat(43) }), 403);
  assert.equal(await prova({ ...s, origin: 'https://altro.test' }), 403);
  assert.equal(await prova({ ...s, origin: 'null' }), 403);
  assert.equal(await prova({ ...s, 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await prova({ ...s, 'content-type': 'text/plain' }), 415);
  assert.equal(await prova(s, '{rotto'), 400);
  assert.equal(await prova(s, 'x'.repeat(20_000)), 413);
  assert.equal((await chiedi(base, 'POST', `${api}accesso`, { origin: 'https://altro.test' }, { chiave: ADMIN })).stato, 403);
  assert.equal(modelli.stato().limiti.ammessi, null, 'nessuna delle richieste sopra ha cambiato qualcosa');
  assert.equal(await prova({ ...s, origin: base, 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await prova({ 'x-admin-key': ADMIN }, { ammessi: null }), 200);
});

test('la chiave non esce mai: risposte, eventi, esportazione, registro e file', async (t) => {
  const registro: string[] = [];
  for (const m of ['log', 'warn', 'error', 'info'] as const) t.mock.method(console, m, (...a: unknown[]) => { registro.push(a.map((x) => (x instanceof Error ? `${x.stack}${JSON.stringify(x)}` : String(x))).join(' ')); });
  const { base, api, entra, dir } = await avvia(t);
  const m = await modelloFinto(t);
  const s = await entra();
  const viste: string[] = [];
  const vai = async (metodo: string, p: string, corpo?: unknown, h: Record<string, string> = s) => {
    const r = await chiedi(base, metodo, p, h, corpo);
    viste.push(JSON.stringify(r.headers) + r.testo);
    return r;
  };

  // Sessione aperta PRIMA di collegare il modello: la scelta vale subito.
  const { regiaToken } = (await vai('POST', `/live/${ID}/sessione`, {}, { 'x-admin-key': ADMIN })).json;
  const eventi: string[] = [];
  for (const p of [`/live/${ID}/eventi`, `/live/${ID}/regia?token=${regiaToken}`]) {
    const req = request(base + p, { agent: false }, (res) => res.on('data', (d) => eventi.push(String(d))));
    req.on('error', () => {});
    req.end();
    t.after(() => req.destroy());
  }
  const comando = (azione: string, extra: object = {}) => vai('POST', `/live/${ID}/comando`, { azione, ...extra }, { 'x-regia-token': regiaToken });
  const aspetta = async (cosa: () => boolean, nome: string) => {
    for (let i = 0; i < 300; i += 1) {
      if (cosa()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`mai arrivato: ${nome}`);
  };
  const regia = () => {
    const righe = eventi.join('').split('\n').filter((r) => r.startsWith('data: ') && r.includes('"moderazione"'));
    return righe.length ? JSON.parse(righe.at(-1)!.slice(6)).domande : undefined;
  };

  const creato = await vai('POST', `${api}collegamenti`, collegamento(m.base));
  assert.equal(creato.stato, 200, creato.testo);
  const { id } = creato.json;
  assert.equal(creato.json.stato.collegamenti[0].haChiave, true);
  assert.equal(creato.json.stato.collegamenti[0].destinazione.etichetta, 'resta in casa');
  await vai('POST', `${api}scelte`, { predefinito: id });
  const prova = (await vai('POST', `${api}collegamenti/${id}/prova`, {})).json.prova;
  assert.equal(prova.dalVivo, 'adatto', JSON.stringify(prova));

  // Una domanda vera, dal pubblico alla slide mostrata.
  await comando('domanda-aggiungi', { domanda: 'Quanti libri avete?' });
  await aspetta(() => regia()?.elenco?.length === 1, 'domanda');
  assert.equal(regia().preparazioneDisponibile, true);
  const domandaId = regia().elenco[0].id;
  assert.equal((await comando('slide-prepara', { id: domandaId })).stato, 200);
  await aspetta(() => regia()?.proposta?.stato === 'pronta', 'proposta');
  assert.equal((await comando('slide-mostra', { id: regia().proposta.id })).stato, 200);
  await vai('GET', `/live/${ID}/slide-dal-vivo.md`, undefined, { 'x-regia-token': regiaToken });

  // Il fornitore rifiuta e ripete la chiave nel messaggio e in un'intestazione.
  m.stato.guasto = true;
  assert.equal((await vai('POST', `${api}collegamenti/${id}/prova`, {})).json.prova.ok, false);
  assert.equal((await comando('slide-prepara', { id: domandaId })).stato, 200);
  await aspetta(() => regia()?.proposta?.stato === 'errore', 'errore');
  assert.match(regia().proposta.errore, /rifiutato la chiave/);
  const pubblici = eventi.filter((e) => e.startsWith('data: ') && !e.includes('"moderazione"')).join('');
  assert.ok(pubblici.length > 0 && !/rifiutato la chiave/.test(pubblici), 'il pubblico non vede l’errore');

  const stato = (await vai('GET', `${api}stato`)).json.stato;
  assert.equal(stato.consumi[0].presentazione, ID);
  assert.equal(stato.consumi[0].ingresso, 200);
  await vai('POST', `${api}collegamenti/${id}`, collegamento(`${m.base}/altrove`, { chiave: '' }));
  await vai('POST', `${api}collegamenti`, collegamento('http://169.254.169.254'));
  await vai('POST', `${api}collegamenti`, collegamento(m.base, { nome: CHIAVE }));
  await vai('DELETE', `${api}collegamenti/${id}`);
  const link = createSignedLink('s'.repeat(32), { presentationId: ID, recipientId: 'a', recipientName: 'Prova', issuedAt: new Date().toISOString() });
  for (const p of [`/p/${link}`, `/p/${link}/pdf`, '/impostazioni/modelli', '/impostazioni/risorse/modelli.js', `/live/${ID}/schermo`, `/live/${ID}/vota`]) await vai('GET', p, undefined, { accept: 'text/html' });
  await vai('DELETE', `${api}collegamenti/${id}/chiave`);

  const segreti = [CHIAVE, SEGRETO, ADMIN, Buffer.from(CHIAVE).toString('base64').replace(/=+$/, ''), encodeURIComponent(CHIAVE), CHIAVE.slice(0, 20)];
  const luoghi: Record<string, string> = { risposte: viste.join('\n'), eventi: eventi.join(''), registro: registro.join('\n') };
  for (const f of readdirSync(dir)) luoghi[f] = readFileSync(join(dir, f), 'utf8');
  assert.ok(luoghi['modelli.json'] && luoghi.eventi.length > 100 && luoghi.registro.length > 0);
  for (const [dove, testo] of Object.entries(luoghi)) for (const x of segreti) assert.ok(!testo.includes(x), `trovato un segreto in: ${dove}`);
});

test('errori leggibili, prova una alla volta, modello in uso non eliminabile', async (t) => {
  const { base, api, entra } = await avvia(t);
  const s = await entra();
  const muto = await ascolta(t, createServer(() => {}));
  const no = await chiedi(base, 'POST', `${api}collegamenti`, s, collegamento('http://169.254.169.254/latest'));
  assert.deepEqual([no.stato, no.json.codice], [400, 'indirizzo']);
  const { id } = (await chiedi(base, 'POST', `${api}collegamenti`, s, collegamento(muto))).json;
  await chiedi(base, 'POST', `${api}scelte`, s, { predefinito: id });
  assert.match((await chiedi(base, 'DELETE', `${api}collegamenti/${id}`, s)).json.message, /è in uso/);
  // La prima prova resta appesa finché chi l'ha chiesta non se ne va: poi se ne può fare un'altra.
  const req = request(`${base}${api}collegamenti/${id}/prova`, { method: 'POST', headers: { ...s, 'content-type': 'application/json' }, agent: false });
  req.on('error', () => {});
  req.end('{}');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await chiedi(base, 'POST', `${api}collegamenti/${id}/prova`, s, {})).stato, 409);
  req.destroy();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await chiedi(base, 'POST', `${api}collegamenti/inesistente/prova`, s, {})).stato, 400);
});

test('servizio esposto: rete pubblica come predefinita, segreto debole rifiutato', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'live-impostazioni-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { DIFFEREN_LIVE_HMAC_SECRET: 'a'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: 'b'.repeat(16), DIFFEREN_LIVE_DATA_DIR: dir };
  const { modelli } = buildDeps(env);
  assert.equal(modelli!.stato().modo, 'pubblica');
  assert.equal(modelli!.stato().puoSalvareChiavi, false);
  await assert.rejects(modelli!.salva(undefined, collegamento('http://127.0.0.1:11434/v1', { chiave: '' })), /rete interna/);
  assert.equal(buildDeps({ ...env, DIFFEREN_LIVE_MODELLI_RETE: 'locale' }).modelli!.stato().modo, 'locale');
  assert.throws(() => buildDeps({ ...env, DIFFEREN_LIVE_MODELLI_SECRET: 'corto' }), ConfigError);
});
