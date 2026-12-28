// Schermi abbinati con un codice: logica (schermi.ts) e percorso HTTP intero.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as aspetta } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { LiveRegistry, LiveSession } from '../src/live.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import {
  ALFABETO_CODICE, GestoreSchermi, LUNGHEZZA_CODICE, MAX_CODICI_SBAGLIATI, MAX_IN_ATTESA_PER_IP, MAX_SCHERMI_IN_ATTESA, MAX_SCHERMI_PER_SALA,
  type OpzioniSchermi, type StatoSchermo,
} from '../src/schermi.ts';
import { palcoPerSchermi } from '../src/schermiPagine.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN_KEY = 'chiave-di-prova-schermi-non-reale';
const mazzo = (nome: string) => `# ${nome} uno

Testo ${nome} uno.

<!-- NOTA-SEGRETA ${nome} uno -->

---

## ${nome} due

![](foto-${nome}.png)

<!-- NOTA-SEGRETA ${nome} due -->

---

## FUTURA ${nome} tre

Testo FUTURA ${nome}.
`;

function sala(id = 'a', ttl?: number): LiveSession {
  const slides = ['Uno', 'Due', 'Futura'].map((title, index) => ({ index, title, text: `Testo ${title}`, notes: [`NOTA-SEGRETA ${title}`] }));
  return new LiveSession({ presentationId: id, slides, regiaToken: `token-${id}`, regiaTokenTtlMs: ttl });
}
const codiceDi = (s: { stato(): StatoSchermo }): string => {
  const stato = s.stato();
  assert.equal(stato.fase, 'attesa');
  return (stato as { codice: string }).codice;
};

test('codice: solo lettere non ambigue, si accetta con spazi e minuscole, vale una volta sola', () => {
  const g = new GestoreSchermi();
  const { schermo } = g.nuovo('ip')!;
  const codice = codiceDi(schermo);
  assert.match(codice, new RegExp(`^[${ALFABETO_CODICE}]{${LUNGHEZZA_CODICE}}$`));
  const s = sala();
  const esito = g.abbina(s, ` ${codice.slice(0, 3).toLowerCase()}-${codice.slice(3)} `);
  assert.ok(esito.ok);
  const stato = schermo.stato();
  assert.equal(stato.fase, 'sala');
  // La stessa parola sui due lati.
  assert.equal((stato as { parola: string }).parola, esito.abbinato!.parola);
  assert.equal(g.elenco(s)[0].nome, esito.abbinato!.parola);
  // Riuso, dalla stessa sala o da un'altra.
  assert.equal(g.abbina(s, codice).ok, false);
  assert.equal(g.abbina(sala('b'), codice).ok, false);
  assert.equal(g.elenco(s).length, 1);
});

test('codice: scade e viene sostituito, il vecchio non vale più', async () => {
  const g = new GestoreSchermi({ durataCodiceMs: 30 });
  const { schermo } = g.nuovo('ip')!;
  const vecchio = codiceDi(schermo);
  const cambiato = new Promise((r) => schermo.once('change', r));
  await cambiato;
  const nuovo = codiceDi(schermo);
  assert.notEqual(nuovo, vecchio);
  assert.equal(g.abbina(sala(), vecchio).ok, false);
  assert.equal(g.abbina(sala(), nuovo).ok, true);
});

test('codici sbagliati: dopo il limite si ferma anche quello giusto; riaprire la sala non azzera; le altre sale continuano', () => {
  const g = new GestoreSchermi();
  const { schermo } = g.nuovo('ip')!;
  for (let i = 0; i < MAX_CODICI_SBAGLIATI; i += 1) assert.deepEqual(Object.hasOwn(g.abbina(sala(), 'AAAAAA'), 'troppi'), false);
  const giusto = codiceDi(schermo);
  assert.equal((g.abbina(sala(), giusto) as { troppi?: boolean }).troppi, true);
  assert.equal(g.abbina(sala('altra'), giusto).ok, true);
});

test('tetti: schermi in attesa per IP e in tutto, schermi per sala', () => {
  const g = new GestoreSchermi();
  for (let i = 0; i < MAX_IN_ATTESA_PER_IP; i += 1) assert.ok(g.nuovo('uno'));
  assert.equal(g.nuovo('uno'), undefined);
  for (let i = MAX_IN_ATTESA_PER_IP; i < MAX_SCHERMI_IN_ATTESA; i += 1) assert.ok(g.nuovo(`ip${i}`));
  assert.equal(g.nuovo('nuovo'), undefined);

  const h = new GestoreSchermi();
  const s = sala();
  for (let i = 0; i < MAX_SCHERMI_PER_SALA; i += 1) assert.ok(h.abbina(s, codiceDi(h.nuovo(`ip${i}`)!.schermo)).ok);
  const troppo = h.nuovo('altro')!.schermo;
  assert.equal(h.abbina(s, codiceDi(troppo)).ok, false);
  assert.equal(troppo.stato().fase, 'attesa', 'il codice resta buono per dopo');
  assert.equal(new Set(h.elenco(s).map((x) => x.parola)).size, MAX_SCHERMI_PER_SALA, 'parole tutte diverse');
});

test('attesa abbandonata: senza collegamento il posto si libera', async () => {
  const g = new GestoreSchermi({ attesaSenzaCollegamentoMs: 20 });
  const { schermo, segreto } = g.nuovo('ip')!;
  const chiudi = g.collega(schermo);
  await aspetta(60);
  assert.ok(g.daSegreto(segreto), 'collegato: resta');
  chiudi();
  await aspetta(80);
  assert.equal(g.daSegreto(segreto), undefined);
});

test('due sale: ognuna comanda solo i propri schermi', () => {
  const g = new GestoreSchermi();
  const [a, b] = [sala('a'), sala('b')];
  const [x, y] = [g.nuovo('ip')!.schermo, g.nuovo('ip')!.schermo];
  g.abbina(a, codiceDi(x));
  g.abbina(b, codiceDi(y));
  for (const azione of ['mostra', 'blocca', 'scollega', 'rinomina', 'riconosci']) {
    assert.equal(g.comanda(a, { azione, id: y.id, modo: 'nero', nome: 'mio' }).ok, false);
  }
  assert.ok(g.comanda(a, { azione: 'mostra', id: 'tutti', modo: 'nero' }).ok);
  assert.equal((x.stato() as { mostra: string }).mostra, 'nero');
  assert.equal((y.stato() as { mostra: string }).mostra, 'scena');
  assert.deepEqual(g.elenco(b).map((s) => s.id), [y.id]);
});

test('lo schermo non riceve mai note, token, domande, proposte o slide successive, in nessun modo', () => {
  const g = new GestoreSchermi();
  const s = sala();
  const { schermo } = g.nuovo('ip')!;
  g.abbina(s, codiceDi(schermo));
  s.domande.impostaAperte(true);
  s.domande.impostaModerazione(true);
  s.domande.aggiungi('DOMANDA-IN-ATTESA', 'persona');
  s.domande.aggiungi('DOMANDA-APPROVATA', null);
  const controlla = () => assert.doesNotMatch(JSON.stringify(schermo.stato()), /NOTA-SEGRETA|token-a|DOMANDA|Futura|notes|next|percorso/);
  controlla();
  for (const c of [{ modo: 'nero' }, { modo: 'qr' }, { modo: 'timer', minuti: 5 }, { modo: 'slide', numero: 2 }, { modo: 'segui' }]) {
    assert.ok(g.comanda(s, { azione: 'mostra', id: 'tutti', ...c }).ok);
    controlla();
  }
  assert.deepEqual(Object.keys(schermo.stato()).sort(), ['fase', 'id', 'mostra', 'parola', 'scena']);
  assert.deepEqual(Object.keys((schermo.stato() as unknown as { scena: object }).scena).sort(), ['aspetto', 'currentIndex', 'domandeAperte', 'passo', 'slide', 'totalSlides']);
});

test('segui, blocca, slide scelta, timer: ciò che si vede', () => {
  const g = new GestoreSchermi();
  const s = sala();
  const { schermo } = g.nuovo('ip')!;
  g.abbina(s, codiceDi(schermo));
  const slide = () => (schermo.stato() as { scena: { currentIndex: number } }).scena.currentIndex;
  s.next();
  assert.equal(slide(), 1);
  g.comanda(s, { azione: 'blocca', id: schermo.id });
  let avvisi = 0;
  schermo.on('change', () => { avvisi += 1; });
  s.next();
  assert.equal(slide(), 1, 'bloccato');
  assert.equal(avvisi, 0, 'uno schermo bloccato non sa nemmeno che la sala è andata avanti');
  g.comanda(s, { azione: 'mostra', id: schermo.id, modo: 'segui' });
  assert.equal(slide(), 2);
  g.comanda(s, { azione: 'mostra', id: schermo.id, modo: 'slide', numero: 1 });
  assert.equal(slide(), 0);
  assert.equal(s.viewerSnapshot().currentIndex, 2, 'la sala non si muove');
  for (const c of [{ modo: 'slide', numero: 99 }, { modo: 'immagine', file: '../../etc/passwd' }, { modo: 'timer', minuti: -1 }, { modo: 'https://example.org' }]) {
    assert.equal(g.comanda(s, { azione: 'mostra', id: schermo.id, ...c }).ok, false);
  }
  assert.equal(slide(), 0, 'un comando rifiutato non cambia nulla');
  g.comanda(s, { azione: 'mostra', id: schermo.id, modo: 'timer', minuti: 2 });
  assert.equal((schermo.stato() as { restaSecondi: number }).restaSecondi, 120);
});

test('scollegamento, sala chiusa, regia revocata o scaduta: il segreto muore', async () => {
  const g = new GestoreSchermi();
  const registro = new LiveRegistry();
  const casi: [string, (s: LiveSession, id: string) => void][] = [
    ['scollega', (s, id) => void g.comanda(s, { azione: 'scollega', id })],
    ['chiusa', (s) => registro.delete(s.presentationId)],
    ['revocata', (s) => s.revokeRegiaToken()],
    ['riaperta', (s) => void registro.create({ presentationId: s.presentationId, slides: [{ index: 0, text: 'x', notes: [] }], regiaToken: 'nuovo' })],
  ];
  for (const [nome, fine] of casi) {
    const s = registro.create({ presentationId: nome, slides: [{ index: 0, text: 'x', notes: [] }], regiaToken: 't' });
    const { schermo, segreto } = g.nuovo('ip')!;
    g.abbina(s, codiceDi(schermo));
    assert.equal(g.daSegreto(segreto), schermo);
    fine(s, schermo.id);
    assert.equal(g.daSegreto(segreto), undefined, nome);
    assert.deepEqual(schermo.stato(), { fase: 'fine' }, nome);
    assert.equal(g.elenco(s).length, 0, nome);
  }
  const breve = sala('breve', 40);
  const { schermo, segreto } = g.nuovo('ip')!;
  g.abbina(breve, codiceDi(schermo));
  await aspetta(90);
  assert.equal(g.daSegreto(segreto), undefined, 'scaduta');
});

test('uno schermo che tace risulta perso anche se il collegamento sembra aperto', async () => {
  const g = new GestoreSchermi({ silenzioMs: 20 });
  const s = sala();
  const { schermo } = g.nuovo('ip')!;
  g.collega(schermo);
  g.abbina(s, codiceDi(schermo));
  assert.equal(g.elenco(s)[0].collegato, true);
  await aspetta(40);
  assert.equal(g.elenco(s)[0].collegato, false);
});

test('css per i browser datati: nessun «inset» resta, le misure sono le stesse', () => {
  const css = palcoPerSchermi();
  assert.doesNotMatch(css, /\binset:/);
  assert.match(css, /top: 96px; right: 120px; bottom: 132px; left: 120px/);
});

// --- HTTP ---------------------------------------------------------------------

interface Banco {
  base: string;
  registro: LiveRegistry;
  apri(id: string): Promise<string>;
}

async function conServer(fn: (b: Banco) => Promise<void>, opzioni: OpzioniSchermi & { battitoMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-schermi-'));
  const registro = new LiveRegistry();
  const server = createHttpServer({
    secret: 'irrilevante-qui', store: new RevocationStore(join(dir, 'revoche.json')), log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new InMemoryPresentationSource({ alfa: mazzo('alfa'), beta: mazzo('beta') }), liveRegistry: registro, adminKey: ADMIN_KEY, schermi: opzioni,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn({
      base,
      registro,
      apri: async (id) => (await (await fetch(`${base}/live/${id}/sessione`, { method: 'POST', headers: { 'x-admin-key': ADMIN_KEY } })).json()).regiaToken,
    });
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

const cookieDa = (r: Response): string => (r.headers.get('set-cookie') ?? '').split(';')[0];
const posta = (url: string, corpo: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(corpo) });

/** Uno schermo vero: entra, tiene aperti gli eventi e ricorda tutto ciò che ha ricevuto. */
class SchermoVero {
  readonly base: string;
  cookie = '';
  grezzo = '';
  private controllo = new AbortController();
  constructor(base: string) { this.base = base; }

  async entra() {
    const r = await posta(`${this.base}/schermo/api/entra`, {}, { cookie: this.cookie });
    assert.equal(r.status, 200);
    if (r.headers.get('set-cookie')) {
      assert.match(r.headers.get('set-cookie')!, /; Path=\/schermo; HttpOnly; SameSite=Strict/);
      this.cookie = cookieDa(r);
    }
    return this;
  }

  async ascolta() {
    this.controllo = new AbortController();
    const r = await fetch(`${this.base}/schermo/eventi`, { headers: { cookie: this.cookie }, signal: this.controllo.signal });
    if (r.status !== 200) return r.status;
    this.grezzo = '';
    (async () => {
      const testo = new TextDecoder();
      for await (const pezzo of r.body!) this.grezzo += testo.decode(pezzo as Uint8Array, { stream: true });
    })().catch(() => { /* chiuso */ });
    return 200;
  }
  stacca() { this.controllo.abort(); }

  get stati(): Record<string, any>[] {
    return this.grezzo.split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6)));
  }
  async finche(prova: (s: Record<string, any>) => boolean): Promise<Record<string, any>> {
    for (let i = 0; i < 200; i += 1) {
      const s = this.stati.at(-1);
      if (s && prova(s)) return s;
      await aspetta(10);
    }
    throw new Error(`stato mai arrivato; ultimo: ${JSON.stringify(this.stati.at(-1))}`);
  }
}

const regia = (base: string, id: string, token: string) => ({
  comanda: (c: unknown) => posta(`${base}/live/${id}/schermi`, c, { 'x-regia-token': token }),
  elenco: async () => (await (await fetch(`${base}/live/${id}/schermi`, { headers: { 'x-regia-token': token } })).json()).schermi,
  avanti: () => posta(`${base}/live/${id}/comando`, { azione: 'avanti' }, { 'x-regia-token': token }),
});

test('HTTP: giro intero con due schermi e due sale; niente segreti nei dati; scollegato torna al codice', async () => {
  await conServer(async ({ base, apri }) => {
    const [ta, tb] = [await apri('alfa'), await apri('beta')];
    const [ra, rb] = [regia(base, 'alfa', ta), regia(base, 'beta', tb)];
    const [x, y] = [new SchermoVero(base), new SchermoVero(base)];
    for (const s of [x, y]) { await s.entra(); assert.equal(await s.ascolta(), 200); }
    const cx = (await x.finche((s) => s.fase === 'attesa')).codice;
    const cy = (await y.finche((s) => s.fase === 'attesa')).codice;

    const esito = await (await ra.comanda({ azione: 'abbina', codice: cx })).json();
    assert.equal(esito.ok, true);
    await rb.comanda({ azione: 'abbina', codice: cy });
    const vx = await x.finche((s) => s.fase === 'sala');
    assert.equal(vx.parola, esito.abbinato.parola);
    assert.match(vx.scena.slide.vista.html, /alfa uno/);
    await y.finche((s) => s.fase === 'sala' && /beta uno/.test(s.scena.slide.vista.html));

    await ra.avanti();
    await x.finche((s) => s.scena?.currentIndex === 1);
    assert.equal(y.stati.at(-1)!.scena.currentIndex, 0, 'l’altra sala non si muove');
    assert.doesNotMatch(x.grezzo + y.grezzo, /NOTA-SEGRETA|FUTURA|regiaToken/);
    for (const segreto of [ta, tb, x.cookie.split('=')[1], y.cookie.split('=')[1]]) assert.ok(!(x.grezzo + y.grezzo).includes(segreto));
    assert.doesNotMatch(x.grezzo, /beta/);

    // Il segreto di uno schermo non apre nient'altro: né la regia, né i file dell'altro schermo.
    const mio = { cookie: x.cookie, 'x-regia-token': x.cookie.split('=')[1] };
    assert.equal((await fetch(`${base}/live/alfa/regia`, { headers: mio })).status, 403);
    assert.equal((await fetch(`${base}/live/alfa/schermi`, { headers: mio })).status, 403);
    assert.equal((await posta(`${base}/schermo/api/collega`, { codice: cx }, { cookie: x.cookie })).status, 403);
    const idY = (await rb.elenco())[0].id;
    assert.equal((await fetch(`${base}/schermo/${vx.id}/qr-voto.svg`, { headers: { cookie: x.cookie } })).status, 200);
    assert.equal((await fetch(`${base}/schermo/${idY}/qr-voto.svg`, { headers: { cookie: x.cookie } })).status, 404);

    const vecchio = x.cookie;
    await ra.comanda({ azione: 'scollega', id: vx.id });
    await x.finche((s) => s.fase === 'fine');
    assert.equal(await x.ascolta(), 401, 'il segreto non vale più');
    await x.entra();
    assert.notEqual(x.cookie, vecchio);
    await x.ascolta();
    assert.notEqual((await x.finche((s) => s.fase === 'attesa')).codice, cx);
    [x, y].forEach((s) => s.stacca());
  });
});

test('HTTP: riconnessione e ricarica tengono l’abbinamento e arrivano allo stato di adesso', async () => {
  await conServer(async ({ base, apri }) => {
    const r = regia(base, 'alfa', await apri('alfa'));
    const x = await new SchermoVero(base).entra();
    await x.ascolta();
    await r.comanda({ azione: 'abbina', codice: (await x.finche((s) => s.fase === 'attesa')).codice });
    await x.finche((s) => s.fase === 'sala');
    x.stacca();
    for (let i = 0; i < 100 && (await r.elenco())[0].collegato; i += 1) await aspetta(10);
    assert.equal((await r.elenco())[0].collegato, false, 'perso, ma ancora in elenco');
    await r.avanti();
    const prima = x.cookie;
    await x.entra();
    assert.equal(x.cookie, prima, 'stesso segreto');
    await x.ascolta();
    const s = await x.finche((v) => v.fase === 'sala');
    assert.equal(s.scena.currentIndex, 1);
    assert.match(s.scena.slide.vista.html, /alfa due/, 'dopo la ripresa l’HTML arriva di nuovo intero');
    assert.equal((await r.elenco())[0].collegato, true);
    x.stacca();
  });
});

test('HTTP: abbinare chiede la regia, la stessa origine e JSON; il token nell’indirizzo non vale', async () => {
  await conServer(async ({ base, apri }) => {
    const token = await apri('alfa');
    const url = `${base}/live/alfa/schermi`;
    const c = { azione: 'abbina', codice: 'BBBBBB' };
    assert.equal((await posta(url, c)).status, 403);
    assert.equal((await posta(`${url}?token=${token}`, c)).status, 403);
    assert.equal((await posta(url, c, { 'x-regia-token': token, origin: 'https://altro.example' })).status, 403);
    assert.equal((await posta(url, c, { 'x-regia-token': token, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await posta(url, c, { 'x-regia-token': token, 'content-type': 'text/plain' })).status, 415);
    assert.equal((await posta(`${base}/schermo/api/entra`, {}, { origin: 'https://altro.example' })).status, 403);
    for (let i = 0; i < MAX_CODICI_SBAGLIATI; i += 1) assert.equal((await posta(url, c, { 'x-regia-token': token })).status, 400);
    assert.equal((await posta(url, c, { 'x-regia-token': token })).status, 429);
    assert.equal((await fetch(`${base}/schermo/eventi`)).status, 401);
    assert.equal((await fetch(`${base}/schermo/eventi`, { headers: { cookie: 'differen_live_schermo=inventato' } })).status, 401);
  });
});

test('HTTP: il QR porta a una pagina che da sola non può nulla; con la regia aperta collega alla SUA sala', async () => {
  await conServer(async ({ base, apri, registro }) => {
    const token = await apri('alfa');
    const x = await new SchermoVero(base).entra();
    await x.ascolta();
    const { codice } = await x.finche((s) => s.fase === 'attesa');
    const pagina = await fetch(`${base}/schermo/collega`);
    assert.equal(pagina.status, 200);
    assert.doesNotMatch(await pagina.text(), /<script>|style=/);
    assert.equal((await posta(`${base}/schermo/api/collega`, { codice })).status, 403, 'telefono senza regia');

    const elenco = await fetch(`${base}/live/alfa/schermi`, { headers: { 'x-regia-token': token } });
    assert.match(elenco.headers.get('set-cookie')!, /^differen_live_abbina=.*; Path=\/schermo; HttpOnly; SameSite=Strict/);
    const cookie = cookieDa(elenco);
    assert.ok(!cookie.includes(token), 'il cookie non contiene il token di regia');
    assert.equal((await fetch(`${base}/live/alfa/regia`, { headers: { 'x-regia-token': cookie.split('.').at(-1)! } })).status, 403);
    assert.equal((await posta(`${base}/schermo/api/collega`, { codice }, { cookie: cookie.replace('alfa', 'beta') })).status, 403);
    assert.equal((await posta(`${base}/schermo/api/collega`, { codice }, { cookie })).status, 200);
    await x.finche((s) => s.fase === 'sala' && /alfa uno/.test(s.scena.slide.vista.html));

    registro.get('alfa')!.revokeRegiaToken();
    assert.equal((await posta(`${base}/schermo/api/sala`, {}, { cookie })).status, 403);
    await x.finche((s) => s.fase === 'fine');
    x.stacca();
  });
});

test('HTTP: pagina corta senza login, CSP stretta, nessun codice nell’HTML; indirizzi rotti danno 404', async () => {
  await conServer(async ({ base }) => {
    const r = await fetch(`${base}/schermo`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy')!, /script-src 'self'/);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.doesNotMatch(await r.text(), /<script>|style=/);
    for (const a of ['schermo.js', 'schermo.css', 'collega.js', 'palco.css', 'regia.js', 'regia.css']) assert.equal((await fetch(`${base}/schermo/assets/${a}`)).status, 200, a);
    for (const p of ['/schermo/assets/constructor', '/schermo/zzz', '/schermo/aaaaaaaaaaaa/media/x.png', '/schermo/qr.svg', '/live/no/schermi']) assert.equal((await fetch(base + p)).status, 404, p);
    const rotto = await new Promise<number>((ok, no) => {
      request(`${base}/schermo/aaaaaaaaaaaa/media/%E0%A4%A`, (x) => { x.resume(); ok(x.statusCode!); }).on('error', no).end();
    });
    assert.equal(rotto, 404);
  });
});

test('HTTP: lo schermo aperto da ore resta riconosciuto, il suo cookie si rinnova finché è vivo', async () => {
  await conServer(async ({ base }) => {
    const x = await new SchermoVero(base).entra();
    for (const azione of ['presente', 'entra']) {
      const r = await posta(`${base}/schermo/api/${azione}`, {}, { cookie: x.cookie, 'x-forwarded-proto': 'https' });
      assert.equal(r.status, 200);
      assert.equal(cookieDa(r), x.cookie, 'stesso segreto');
      assert.match(r.headers.get('set-cookie')!, /; Path=\/schermo; HttpOnly; SameSite=Strict; Max-Age=\d{4,}; Secure$/);
    }
  });
});

test('HTTP: un comando partito prima della revoca o della chiusura non abbina più nulla', async () => {
  await conServer(async ({ base, registro, apri }) => {
    for (const ferma of [() => registro.get('alfa')!.revokeRegiaToken(), () => registro.delete('alfa')]) {
      const token = await apri('alfa');
      const session = registro.get('alfa')!;
      const x = await new SchermoVero(base).entra();
      await x.ascolta();
      const { codice } = await x.finche((s) => s.fase === 'attesa');
      const corpo = JSON.stringify({ azione: 'abbina', codice });
      const stato = await new Promise<number>((ok, no) => {
        const req = request(`${base}/live/alfa/schermi`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': corpo.length, 'x-regia-token': token } },
          (r) => { r.resume(); ok(r.statusCode!); });
        req.on('error', no);
        req.write(corpo.slice(0, 5));
        // Il servizio ha già letto le intestazioni quando la regia smette di valere.
        setTimeout(() => { ferma(); req.end(corpo.slice(5)); }, 80);
      });
      assert.equal(stato, 403);
      assert.equal(x.stati.at(-1)!.fase, 'attesa');
      assert.equal(session.listenerCount('fine'), 0, 'nessuno schermo resta legato a una sala finita');
      x.stacca();
    }
  });
});
