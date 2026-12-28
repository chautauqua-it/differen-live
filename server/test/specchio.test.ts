// La «Demo»: regole (specchio.ts), server ICE (ice.ts) e percorso HTTP intero.
// Il video vero si prova nel browser; qui si prova chi può dire che cosa a chi.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as aspetta } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { DEFAULT_MASSIMO_TURN, PostiTurn, iceDaAmbiente, serverIce, type ConfigIce } from '../src/ice.ts';
import { LiveRegistry, LiveSession } from '../src/live.ts';
import { InMemoryPresentationSource } from '../src/presentationContent.ts';
import { GestoreSchermi, type Schermo, type StatoSchermo } from '../src/schermi.ts';
import { ConfigError } from '../src/security.ts';
import { GestoreSpecchi, MAX_CANDIDATI_PER_MESSAGGIO, MAX_MESSAGGI_PER_TRATTA, MAX_PESO_TRATTA, MAX_SCHERMI_DEMO, MAX_SDP, candidatiValidi, sdpValido, type OpzioniSpecchi } from '../src/specchio.ts';
import { RevocationStore } from '../src/store.ts';

const ADMIN_KEY = 'chiave-di-prova-specchio-non-reale';
const SEGRETO_TURN = 'segreto-turn-di-prova-non-reale';
const SDP = ['v=0', 'o=- 46117317 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=video 9 UDP/TLS/RTP/SAVPF 96 97', 'c=IN IP4 0.0.0.0',
  `a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}`, 'a=mid:0', 'a=sendonly', 'a=rtpmap:96 VP8/90000', ''].join('\r\n');
const CANDIDATO = { candidate: 'candidate:842163049 1 udp 1677729535 3f0c-1a.local 46154 typ host generation 0 ufrag EEtu network-cost 999', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'EEtu' };
const TRATTA = 'a'.repeat(16);
const ALTRA = 'b'.repeat(16);

// --- Forma dei messaggi --------------------------------------------------------

test('SDP: solo audio e video WebRTC, entro la misura', () => {
  assert.ok(sdpValido(SDP));
  const audio = SDP + 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
  assert.ok(sdpValido(audio));
  for (const [perche, no] of Object.entries({
    'non è un testo': { sdp: SDP }, vuoto: '', 'canale dati': SDP + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n',
    'tre flussi': audio + 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n', 'senza impronta': SDP.replace(/a=fingerprint.*\r\n/, ''), 'senza cifratura': SDP.replace('UDP/TLS/RTP/SAVPF', 'RTP/AVP'),
    html: SDP + '<script>\r\n', 'a capo nascosto': SDP + 'a=x\ny\r\n', 'caratteri strani': SDP + 'a=‮\r\n', troppo: SDP + `a=${'x'.repeat(MAX_SDP)}\r\n`,
  })) assert.equal(sdpValido(no), false, perche);
});

test('candidati ICE: rifatti campo per campo, quelli strani fanno rifiutare il messaggio', () => {
  assert.deepEqual(candidatiValidi([{ ...CANDIDATO, note: 'segreto', __proto__: { a: 1 } }]), [CANDIDATO]);
  assert.deepEqual(candidatiValidi([{ candidate: '' }]), [{ candidate: '', sdpMid: null, sdpMLineIndex: null }]);
  for (const no of [undefined, [], [null], ['x'], [{ candidate: 'javascript:alert(1)' }], [{ candidate: `candidate:1 1 udp 1 1.2.3.4 9 typ host ${'x'.repeat(600)}` }],
    [{ ...CANDIDATO, candidate: `${CANDIDATO.candidate}\r\na=x` }], [{ ...CANDIDATO, sdpMid: '<b>' }], [{ ...CANDIDATO, sdpMLineIndex: 9 }], Array(MAX_CANDIDATI_PER_MESSAGGIO + 1).fill(CANDIDATO)]) {
    assert.equal(candidatiValidi(no), undefined, JSON.stringify(no)?.slice(0, 80));
  }
});

// --- STUN e TURN ------------------------------------------------------------------

test('ICE: niente di dichiarato = niente server; valori sbagliati fermano l’avvio', () => {
  assert.equal(iceDaAmbiente({}), undefined);
  assert.deepEqual(serverIce(undefined, 'x'), []);
  assert.deepEqual(iceDaAmbiente({ DIFFEREN_LIVE_STUN_URLS: 'stun:stun.example.org:3478, stun:[2001:db8::1]:3478' }), { stun: ['stun:stun.example.org:3478', 'stun:[2001:db8::1]:3478'] });
  const turn = { DIFFEREN_LIVE_TURN_URLS: 'turn:turn.example.org:3478?transport=udp', DIFFEREN_LIVE_TURN_SECRET: SEGRETO_TURN };
  assert.equal(iceDaAmbiente(turn)!.turn!.durataS, 3600);
  assert.equal(iceDaAmbiente(turn)!.turn!.massimo, DEFAULT_MASSIMO_TURN);
  assert.equal(iceDaAmbiente({ ...turn, DIFFEREN_LIVE_TURN_MAX: '9' })!.turn!.massimo, 9);
  for (const no of [
    { DIFFEREN_LIVE_STUN_URLS: 'https://stun.example.org' }, { DIFFEREN_LIVE_STUN_URLS: 'turn:x' }, { DIFFEREN_LIVE_STUN_URLS: 'stun:utente@host' }, { DIFFEREN_LIVE_STUN_URLS: Array(7).fill('stun:a').join(',') },
    { ...turn, DIFFEREN_LIVE_TURN_URLS: 'turn:h?transport=tls' }, { ...turn, DIFFEREN_LIVE_TURN_SECRET: '' }, { ...turn, DIFFEREN_LIVE_TURN_SECRET: 'corto' },
    { ...turn, DIFFEREN_LIVE_TURN_TTL: '10' }, { ...turn, DIFFEREN_LIVE_TURN_TTL: 'sempre' }, { ...turn, DIFFEREN_LIVE_TURN_TTL: '999999' },
    { ...turn, DIFFEREN_LIVE_TURN_MAX: '0' }, { ...turn, DIFFEREN_LIVE_TURN_MAX: '-1' }, { ...turn, DIFFEREN_LIVE_TURN_MAX: 'tutti' }, { ...turn, DIFFEREN_LIVE_TURN_MAX: '2.5' },
  ]) assert.throws(() => iceDaAmbiente(no), (e: Error) => e instanceof ConfigError && !e.message.includes(SEGRETO_TURN), JSON.stringify(no));
});

test('TURN REST: scadenza nel nome, HMAC-SHA1 in base64, segreto mai fuori', () => {
  const config: ConfigIce = { stun: ['stun:s.example.org'], turn: { indirizzi: ['turns:t.example.org:5349?transport=tcp'], segreto: 'north-and-south-0', durataS: 600 } };
  const [stun, turn] = serverIce(config, 'sabc', 1_700_000_000_000);
  assert.deepEqual(stun, { urls: ['stun:s.example.org'] });
  // Calcolato fuori da qui: printf '1700000600:sabc' | openssl dgst -sha1 -hmac north-and-south-0 -binary | base64
  assert.deepEqual(turn, { urls: ['turns:t.example.org:5349?transport=tcp'], username: '1700000600:sabc', credential: 'N6ikvIHazWw6iQIkoqedkY1+Z+s=' });
});

// --- Regole, senza HTTP ---------------------------------------------------------------

function banco(quanti = 2, attesaMs?: number, ttl?: number, opzioni: OpzioniSpecchi = {}) {
  const schermi = new GestoreSchermi();
  const specchi = new GestoreSpecchi(schermi, { attesaRegiaMs: attesaMs, ...opzioni });
  const slides = ['Uno', 'Due'].map((title, index) => ({ index, title, text: `Testo ${title}`, notes: [`NOTA ${title}`] }));
  const sala = new LiveSession({ presentationId: 'a', slides, regiaToken: 't', regiaTokenTtlMs: ttl });
  const tutti: Schermo[] = [];
  for (let i = 0; i < quanti; i += 1) {
    const { schermo } = schermi.nuovo(`ip${i}`)!;
    assert.ok(schermi.abbina(sala, (schermo.stato() as { codice: string }).codice).ok);
    tutti.push(schermo);
  }
  const avvia = (chi = tutti) => {
    const r = specchi.avvia(sala, chi.map((s) => s.id));
    assert.ok(r.ok);
    return r.specchio;
  };
  return { schermi, specchi, sala, tutti, avvia };
}
const mostra = (s: Schermo) => (s.stato() as { mostra?: string }).mostra;

test('avvio: almeno uno, al massimo quattro, e solo schermi di questa sala', () => {
  const { specchi, sala, tutti } = banco(MAX_SCHERMI_DEMO + 1);
  const altra = banco(1);
  for (const no of [undefined, [], 'tutti', tutti.map((s) => s.id), [altra.tutti[0].id], [tutti[0].id, 'inventato'], [{}]]) assert.equal(specchi.avvia(sala, no).ok, false);
  assert.ok(tutti.every((s) => mostra(s) === 'scena'), 'un avvio rifiutato non cambia nulla');
  assert.ok(specchi.avvia(sala, tutti.slice(0, MAX_SCHERMI_DEMO).map((s) => s.id)).ok);
  assert.equal(mostra(tutti[4]), 'scena', 'quello non scelto non sa nulla');
});

test('alla fine ogni schermo torna a ciò che mostrava prima, anche se bloccato', () => {
  const { schermi, sala, tutti: [x, y, z], avvia } = banco(3);
  schermi.comanda(sala, { azione: 'mostra', id: x.id, modo: 'timer', minuti: 5 });
  schermi.comanda(sala, { azione: 'mostra', id: y.id, modo: 'slide', numero: 2 });
  schermi.comanda(sala, { azione: 'blocca', id: z.id });
  const s = avvia();
  assert.deepEqual([x, y, z].map(mostra), ['specchio', 'specchio', 'specchio']);
  assert.ok(schermi.elenco(sala).every((e) => e.demo));
  sala.next();
  s.ferma('fermata');
  assert.deepEqual([x, y, z].map(mostra), ['timer', 'scena', 'scena']);
  const indice = (q: Schermo) => (q.stato() as unknown as { scena: { currentIndex: number } }).scena.currentIndex;
  assert.deepEqual([indice(y), indice(z)], [1, 0]);
  assert.ok(schermi.elenco(sala).every((e) => !e.demo));
});

test('un comando esplicito toglie lo schermo dalla demo; «Blocca» no; senza schermi la demo finisce', () => {
  const { schermi, specchi, sala, tutti: [x, y], avvia } = banco();
  const s = avvia();
  assert.equal(schermi.comanda(sala, { azione: 'blocca', id: 'tutti' }).ok, false);
  assert.equal(mostra(x), 'specchio');
  schermi.comanda(sala, { azione: 'mostra', id: x.id, modo: 'nero' });
  assert.deepEqual([mostra(x), mostra(y), s.fine], ['nero', 'specchio', undefined]);
  assert.equal(s.daSchermo(x, { tipo: 'pronto', tratta: TRATTA }, () => []).ok, false, 'chi è uscito non parla più');
  schermi.comanda(sala, { azione: 'scollega', id: y.id });
  assert.equal(s.fine, 'senza-schermi');
  assert.equal(specchi.di(sala), undefined);
});

test('revoca, chiusura e scadenza della regia fermano subito la demo', async () => {
  for (const [nome, fine] of Object.entries({ revoca: (s: LiveSession) => s.revokeRegiaToken(), chiusura: (s: LiveSession) => s.chiudi() })) {
    const { specchi, sala, tutti, avvia } = banco();
    const s = avvia();
    fine(sala);
    assert.equal(s.fine, 'sala-chiusa', nome);
    assert.ok(tutti.every((x) => x.stato().fase === 'fine' && !x.sovrapposto), nome);
    assert.equal(specchi.di(sala), undefined);
    assert.equal(sala.listenerCount('fine'), 0, 'nessun ascoltatore dimenticato');
  }
  const b = banco(1, undefined, 60);
  const s = b.avvia();
  await aspetta(120);
  assert.ok(s.fine, 'scaduta');
});

test('se la regia che trasmette sparisce la demo si chiude; un’interruzione breve no', async () => {
  const { tutti: [x], avvia } = banco(1, 80);
  const s = avvia();
  const via = s.collega();
  await aspetta(150);
  assert.equal(s.fine, undefined, 'collegata: resta');
  via();
  await aspetta(20);
  const via2 = s.collega();
  await aspetta(120);
  assert.equal(s.fine, undefined, 'tornata in tempo');
  via2();
  await aspetta(150);
  assert.equal(s.fine, 'senza-regia');
  assert.equal(mostra(x), 'scena');
});

test('una demo nuova prende il posto della vecchia', () => {
  const { specchi, sala, tutti: [x, y], avvia } = banco();
  const prima = avvia();
  const seconda = avvia([y]);
  assert.equal(prima.fine, 'sostituita');
  assert.equal(specchi.di(sala), seconda);
  assert.deepEqual([mostra(x), mostra(y)], ['scena', 'specchio']);
});

test('tratte: un nuovo tentativo butta i messaggi vecchi e quelli in ritardo; c’è un tetto', () => {
  const { tutti: [x], avvia } = banco(1);
  const s = avvia();
  const offerta = (tratta: string) => s.daRegia({ azione: 'offerta', schermo: x.id, tratta, sdp: SDP });
  assert.equal(offerta('').ok, false, 'prima che lo schermo sia pronto non c’è nulla a cui rispondere');
  s.daSchermo(x, { tipo: 'pronto', tratta: TRATTA }, () => []);
  assert.ok(offerta(TRATTA).ok);
  assert.ok(s.daSchermo(x, { tipo: 'risposta', tratta: TRATTA, sdp: SDP }, () => []).ok);
  s.daSchermo(x, { tipo: 'pronto', tratta: ALTRA }, () => []);
  assert.equal(offerta(TRATTA).ok, false);
  assert.equal(s.daSchermo(x, { tipo: 'ice', tratta: TRATTA, candidati: [CANDIDATO] }, () => []).ok, false);
  assert.deepEqual(s.messaggiSchermo(x, 0), []);
  assert.deepEqual(s.messaggiRegia(0).map((m) => [m.tipo, m.tratta]), [['pronto', ALTRA]]);
  const ice = { tratta: ALTRA, candidati: [CANDIDATO] };
  for (let i = 0; i < MAX_MESSAGGI_PER_TRATTA; i += 1) {
    assert.ok(s.daSchermo(x, { tipo: 'ice', ...ice }, () => []).ok);
    assert.ok(s.daRegia({ azione: 'ice', schermo: x.id, ...ice }).ok);
  }
  assert.equal((s.daSchermo(x, { tipo: 'ice', ...ice }, () => []) as { troppi?: true }).troppi, true);
  assert.equal((s.daRegia({ azione: 'ice', schermo: x.id, ...ice }) as { troppi?: true }).troppi, true);
});

test('tratte: anche il peso ha un tetto, nelle due direzioni, e un tentativo nuovo riparte da zero', () => {
  const { tutti: [x], avvia } = banco(1);
  const s = avvia();
  const grande = SDP + `a=${'x'.repeat(MAX_SDP - SDP.length - 10)}\r\n`;
  for (const tratta of [TRATTA, ALTRA]) {
    s.daSchermo(x, { tipo: 'pronto', tratta }, () => []);
    for (const manda of [() => s.daRegia({ azione: 'offerta', schermo: x.id, tratta, sdp: grande }), () => s.daSchermo(x, { tipo: 'risposta', tratta, sdp: grande }, () => [])]) {
      assert.ok(manda().ok);
      let ultimo = manda();
      for (let i = 0; i < 5; i += 1) ultimo = manda();
      assert.equal((ultimo as { troppi?: true }).troppi, true);
    }
    const inMemoria = JSON.stringify([s.messaggiRegia(0), s.messaggiSchermo(x, 0)]).length;
    assert.ok(inMemoria < 2 * MAX_PESO_TRATTA + 2000, String(inMemoria));
  }
});

test('posti TURN: un tetto solo per tutte le sale; si liberano a fine demo, sala chiusa, schermo tolto', () => {
  const posti = new PostiTurn(2);
  const [a, b] = [banco(2, undefined, undefined, { posti }), banco(2, undefined, undefined, { posti })];
  const [sa, sb] = [a.avvia(), b.avvia()];
  const pronto = (s: typeof sa, x: Schermo, tratta = TRATTA) => {
    let conTurn: boolean | undefined;
    const r = s.daSchermo(x, { tipo: 'pronto', tratta }, (relay) => { conTurn = relay; return []; });
    assert.equal((r as { relay?: boolean }).relay, conTurn, 'stessa risposta ai due lati');
    return conTurn;
  };
  assert.deepEqual([pronto(sa, a.tutti[0]), pronto(sa, a.tutti[1]), pronto(sb, b.tutti[0])], [true, true, false]);
  assert.equal(pronto(sa, a.tutti[0], ALTRA), true, 'chi riprova tiene il suo posto, non ne prende un altro');
  assert.equal(posti.occupati, 2);
  assert.deepEqual(sb.perRegia().schermi.map((s) => s.relay), [false, undefined], 'la regia sa chi prova solo la strada diretta');
  a.schermi.comanda(a.sala, { azione: 'scollega', id: a.tutti[0].id });
  assert.equal(pronto(sb, b.tutti[0], ALTRA), true, 'schermo tolto: al tentativo dopo il posto c’è');
  assert.equal(pronto(sb, b.tutti[1]), false);
  sa.ferma('fermata');
  assert.equal(pronto(sb, b.tutti[1]), true, 'demo finita');
  b.sala.revokeRegiaToken();
  assert.equal(sb.fine, 'sala-chiusa');
  assert.equal(posti.occupati, 0);
});

test('posti TURN: una demo sostituita li rende tutti a quella nuova', () => {
  const posti = new PostiTurn(1);
  const { tutti: [x], avvia } = banco(1, undefined, undefined, { posti });
  avvia().daSchermo(x, { tipo: 'pronto', tratta: TRATTA }, () => []);
  assert.equal((avvia().daSchermo(x, { tipo: 'pronto', tratta: TRATTA }, () => []) as { relay?: boolean }).relay, true);
});

test('schermo perso: il posto si libera, la regia chiude il collegamento, e al ritorno riprende', async () => {
  const posti = new PostiTurn(1);
  const { tutti: [x, y], avvia } = banco(2, undefined, undefined, { posti, schermoPersoMs: 120 });
  const s = avvia();
  const pronto = (z: Schermo) => (s.daSchermo(z, { tipo: 'pronto', tratta: TRATTA }, () => []) as { relay?: boolean }).relay;
  assert.equal(pronto(x), true);
  for (let i = 0; i < 8; i += 1) { x.vistoIl = Date.now(); await aspetta(25); }
  assert.equal(posti.occupati, 1, 'finché dà notizie resta suo');
  await aspetta(250);
  assert.equal(posti.occupati, 0);
  assert.deepEqual([s.perRegia().schermi[0].stato, s.messaggiRegia(0), s.perSchermo(x).tratta], ['attesa', [], '']);
  assert.equal(s.fine, undefined, 'la demo continua');
  y.vistoIl = x.vistoIl = Date.now();
  assert.equal(pronto(x), true);
  s.ferma('fermata');
});

// --- HTTP ---------------------------------------------------------------------------------

const posta = (url: string, corpo: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });

/** Un flusso di eventi vero, con tutto ciò che ha ricevuto. */
class Flusso {
  grezzo = '';
  chiuso = false;
  stato = 0;
  private controllo = new AbortController();
  async apri(url: string, headers: Record<string, string> = {}) {
    const r = await fetch(url, { headers, signal: this.controllo.signal });
    this.stato = r.status;
    if (r.status !== 200) { await r.text(); return this; }
    (async () => {
      const testo = new TextDecoder();
      for await (const p of r.body!) this.grezzo += testo.decode(p as Uint8Array, { stream: true });
    })().catch(() => { /* chiuso da qui */ }).then(() => { this.chiuso = true; });
    return this;
  }
  stacca() { this.controllo.abort(); }
  get stati(): Record<string, any>[] {
    return this.grezzo.split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6)));
  }
  /** Tutti i messaggi arrivati, in ordine. */
  get messaggi(): Record<string, any>[] { return this.stati.flatMap((s) => s.messaggi ?? s.specchio?.messaggi ?? []); }
  async finche(prova: (f: Flusso) => unknown) {
    for (let i = 0; i < 300; i += 1) {
      if (prova(this)) return this.stati.at(-1)!;
      await aspetta(10);
    }
    throw new Error(`mai arrivato; ultimo: ${JSON.stringify(this.stati.at(-1))}`);
  }
}

async function conServer(fn: (b: { base: string; registro: LiveRegistry; apri(id: string): Promise<string>; schermo(id: string, token: string): Promise<{ id: string; cookie: string; flusso: Flusso }> }) => Promise<void>, ice?: ConfigIce) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-specchio-'));
  const registro = new LiveRegistry();
  const mazzo = '# Uno\n\nTesto.\n\n<!-- NOTA-SEGRETA -->\n\n---\n\n## Due\n\nTesto due.\n';
  const server = createHttpServer({
    secret: 'irrilevante-qui', store: new RevocationStore(join(dir, 'revoche.json')), log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new InMemoryPresentationSource({ alfa: mazzo, beta: mazzo }), liveRegistry: registro, adminKey: ADMIN_KEY, ice,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const flussi: Flusso[] = [];
  try {
    await fn({
      base, registro,
      apri: async (id) => (await (await posta(`${base}/live/${id}/sessione`, {}, { 'x-admin-key': ADMIN_KEY })).json()).regiaToken,
      schermo: async (id, token) => {
        const cookie = (await posta(`${base}/schermo/api/entra`, {})).headers.get('set-cookie')!.split(';')[0];
        const flusso = await new Flusso().apri(`${base}/schermo/eventi`, { cookie });
        flussi.push(flusso);
        const { codice } = await flusso.finche((f) => f.stati.at(-1)?.fase === 'attesa');
        const r = await (await posta(`${base}/live/${id}/schermi`, { azione: 'abbina', codice }, { 'x-regia-token': token })).json();
        await flusso.finche((f) => f.stati.at(-1)?.fase === 'sala');
        return { id: r.abbinato.id, cookie, flusso };
      },
    });
  } finally {
    flussi.forEach((f) => f.stacca());
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

test('HTTP: giro intero; i messaggi vanno solo alla regia e allo schermo giusti, il pubblico non vede nulla', async () => {
  await conServer(async ({ base, apri, schermo }) => {
    const [ta, tb] = [await apri('alfa'), await apri('beta')];
    const [x, y, z, altra] = [await schermo('alfa', ta), await schermo('alfa', ta), await schermo('alfa', ta), await schermo('beta', tb)];
    const pubblico = await new Flusso().apri(`${base}/live/alfa/eventi`);
    const url = `${base}/live/alfa/specchio`;
    const regia = (c: object, token = ta) => posta(url, c, { 'x-regia-token': token });
    const { id, relay } = await (await regia({ azione: 'avvia', schermi: [x.id, y.id] })).json();
    assert.equal(relay, true);
    const eventi = await new Flusso().apri(`${url}/eventi`, { 'x-regia-token': ta, 'x-specchio': id });
    assert.equal((await x.flusso.finche((f) => f.stati.at(-1)?.mostra === 'specchio')).specchio.id, id);

    const da = (s: typeof x, c: object) => posta(`${base}/schermo/api/specchio`, { id, ...c }, { cookie: s.cookie });
    const pronto = await (await da(x, { tipo: 'pronto', tratta: TRATTA })).json();
    const m = (await eventi.finche((f) => f.messaggi.length === 1)).messaggi[0];
    assert.deepEqual([m.tipo, m.schermo, m.tratta], ['pronto', x.id, TRATTA]);
    // Ognuno le sue credenziali, valide e a scadenza.
    for (const ice of [pronto.ice, m.ice]) {
      assert.equal(ice[1].credential, createHmac('sha1', SEGRETO_TURN).update(ice[1].username).digest('base64'));
      const resta = Number(ice[1].username.split(':')[0]) - Date.now() / 1000;
      assert.ok(resta > 590 && resta <= 600);
    }
    assert.notEqual(pronto.ice[1].username, m.ice[1].username);

    assert.equal((await regia({ azione: 'offerta', id, schermo: x.id, tratta: TRATTA, sdp: SDP })).status, 200);
    assert.equal((await regia({ azione: 'ice', id, schermo: x.id, tratta: TRATTA, candidati: [CANDIDATO] })).status, 200);
    await x.flusso.finche((f) => f.messaggi.length === 2);
    assert.deepEqual(x.flusso.messaggi.map((q) => q.tipo), ['offerta', 'ice']);
    assert.equal(x.flusso.messaggi[0].sdp, SDP);
    assert.equal((await da(x, { tipo: 'risposta', tratta: TRATTA, sdp: SDP })).status, 200);
    assert.equal((await da(x, { tipo: 'stato', tratta: TRATTA, valore: 'in-onda' })).status, 200);
    await eventi.finche((f) => f.stati.at(-1)?.schermi.find((s: { id: string }) => s.id === x.id).stato === 'in-onda');
    assert.deepEqual(eventi.messaggi.map((q) => q.tipo), ['pronto', 'risposta'], 'ognuno una volta sola');

    // Chi si ricollega ritrova i messaggi della tratta in corso.
    const x2 = await new Flusso().apri(`${base}/schermo/eventi`, { cookie: x.cookie });
    await x2.finche((f) => f.messaggi.length === 2);
    x2.stacca();

    await regia({ azione: 'pausa', id, modo: 'nero' });
    await y.flusso.finche((f) => f.stati.at(-1)?.specchio.pausa === 'nero');
    await regia({ azione: 'riprendi', id });
    await y.flusso.finche((f) => f.stati.at(-1)?.specchio.pausa === null);

    for (const s of [y, z, altra]) assert.doesNotMatch(s.flusso.grezzo, /fingerprint|candidate|typ host/, 'uno schermo non vede i messaggi di un altro');
    for (const s of [z, altra]) assert.doesNotMatch(s.flusso.grezzo, /specchio/);
    await regia({ azione: 'ferma', id });
    await x.flusso.finche((f) => f.stati.at(-1)?.mostra === 'scena');
    assert.equal((await eventi.finche((f) => f.chiuso)).fine, 'fermata');
    await aspetta(30);
    assert.equal(pubblico.stati.length, 1, 'il pubblico non sa nemmeno che c’è stata una demo');
    assert.doesNotMatch(pubblico.grezzo, /specchio|demo/i);
    pubblico.stacca();
    for (const f of [x.flusso, eventi]) assert.ok(!f.grezzo.includes(SEGRETO_TURN) && !f.grezzo.includes(ta));
    assert.doesNotMatch(x.flusso.grezzo, /NOTA-SEGRETA/);
  }, { stun: ['stun:s.example.org'], turn: { indirizzi: ['turn:t.example.org'], segreto: SEGRETO_TURN, durataS: 600 } });
});

test('HTTP: oltre il tetto niente credenziali TURN, né alla regia né allo schermo; la regia lo sa', async () => {
  await conServer(async ({ base, apri, schermo }) => {
    const esiti: unknown[] = [];
    for (const sala of ['alfa', 'beta']) {
      const token = await apri(sala);
      const x = await schermo(sala, token);
      const h = { 'x-regia-token': token };
      const { id } = await (await posta(`${base}/live/${sala}/specchio`, { azione: 'avvia', schermi: [x.id] }, h)).json();
      const eventi = await new Flusso().apri(`${base}/live/${sala}/specchio/eventi`, { ...h, 'x-specchio': id });
      const { ice } = await (await posta(`${base}/schermo/api/specchio`, { id, tipo: 'pronto', tratta: TRATTA }, { cookie: x.cookie })).json();
      const stato = await eventi.finche((f) => f.messaggi.length === 1);
      esiti.push([...[ice, eventi.messaggi[0].ice].map((i) => i.map((s: { credential?: string }) => s.credential !== undefined)), stato.schermi[0].relay]);
      eventi.stacca();
    }
    assert.deepEqual(esiti, [[[false, true], [false, true], true], [[false], [false], false]]);
  }, { stun: ['stun:s.example.org'], turn: { indirizzi: ['turn:t.example.org'], segreto: SEGRETO_TURN, durataS: 600, massimo: 1 } });
});

test('HTTP: chi non è la regia di questa sala, o uno schermo scelto, resta fuori', async () => {
  await conServer(async ({ base, apri, schermo }) => {
    const [ta, tb] = [await apri('alfa'), await apri('beta')];
    const [x, y, altro] = [await schermo('alfa', ta), await schermo('alfa', ta), await schermo('beta', tb)];
    const url = `${base}/live/alfa/specchio`;
    const avvia = { azione: 'avvia', schermi: [x.id] };
    const h = { 'x-regia-token': ta };
    assert.equal((await posta(url, avvia)).status, 403, 'senza token');
    assert.equal((await posta(`${url}?token=${ta}`, avvia)).status, 403, 'il token nell’indirizzo non vale');
    assert.equal((await posta(url, avvia, { 'x-regia-token': tb })).status, 403, 'regia di un’altra sala');
    assert.equal((await posta(url, avvia, { cookie: x.cookie, 'x-regia-token': x.cookie.split('=')[1] })).status, 403, 'uno schermo non trasmette');
    assert.equal((await posta(url, avvia, { ...h, origin: 'https://altro.example' })).status, 403);
    assert.equal((await posta(url, avvia, { ...h, 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await posta(url, avvia, { ...h, 'content-type': 'text/plain' })).status, 415);
    assert.equal((await posta(url, '{', h)).status, 400);
    assert.equal((await posta(url, { ...avvia, x: 'x'.repeat(30_000) }, h)).status, 413);
    assert.equal((await posta(`${base}/live/zero/specchio`, avvia, h)).status, 404);
    for (const p of ['specchio', 'schermi', 'lenti']) assert.equal((await posta(`${base}/live/%E0%A4%A/${p}`, avvia, h)).status, 404, 'una codifica rotta è una sala che non c’è, non un errore interno');
    assert.equal((await posta(url, { azione: 'avvia', schermi: [altro.id] }, h)).status, 400, 'schermo di un’altra sala');
    assert.equal(x.flusso.stati.at(-1)!.mostra, 'scena', 'nessun rifiuto ha cambiato lo schermo');

    const { id } = await (await posta(url, avvia, h)).json();
    const eventi = (headers: Record<string, string>) => fetch(`${url}/eventi`, { headers }).then((r) => { void r.body?.cancel(); return r.status; });
    assert.deepEqual([await eventi({ 'x-specchio': id }), await eventi({ 'x-specchio': id, 'x-regia-token': tb }), await eventi(h), await eventi({ ...h, 'x-specchio': 'inventato' })], [403, 403, 409, 409]);
    const daSchermo = (c: object, headers: Record<string, string>) => posta(`${base}/schermo/api/specchio`, { id, tipo: 'pronto', tratta: TRATTA, ...c }, headers).then((r) => r.status);
    assert.equal(await daSchermo({}, {}), 401);
    assert.equal(await daSchermo({}, { cookie: y.cookie }), 409, 'stessa sala, ma non scelto');
    assert.equal(await daSchermo({}, { cookie: altro.cookie }), 409, 'altra sala');
    assert.equal(await daSchermo({ id: 'inventato' }, { cookie: x.cookie }), 409);
    assert.equal(await daSchermo({}, { cookie: x.cookie, origin: 'https://altro.example' }), 403);
    for (const c of [{ tratta: 'x' }, { tratta: ['a'] }, { tipo: 'altro' }]) assert.equal(await daSchermo(c, { cookie: x.cookie }), 400);
    assert.equal(await daSchermo({}, { cookie: x.cookie }), 200);
    for (const c of [{ tipo: 'risposta', sdp: 'v=0' }, { tipo: 'ice', candidati: 'x' }, { tipo: 'stato', valore: '<b>' }, { tipo: 'offerta', sdp: SDP }]) assert.equal(await daSchermo(c, { cookie: x.cookie }), 400, JSON.stringify(c));
    const msg = { azione: 'offerta', id, tratta: TRATTA, sdp: SDP };
    assert.equal((await posta(url, { ...msg, schermo: y.id }, h)).status, 400, 'schermo non scelto');
    assert.equal((await posta(url, { ...msg, schermo: x.id, sdp: 'ciao' }, h)).status, 400);
    assert.equal((await posta(url, { ...msg, schermo: x.id, id: 'vecchia' }, h)).status, 409);
    assert.equal((await posta(url, { ...msg, schermo: x.id, azione: 'altro' }, h)).status, 400);
    // Tentativi a raffica: oltre il limite si aspetta.
    const esiti = new Set<number>();
    for (let i = 0; i < 25; i += 1) esiti.add(await daSchermo({}, { cookie: x.cookie }));
    assert.deepEqual([...esiti], [200, 429]);
  });
});

test('HTTP: revoca, sala chiusa e schermo scollegato fermano la demo sui collegamenti già aperti', async () => {
  await conServer(async ({ base, registro, apri, schermo }) => {
    for (const [nome, ferma] of Object.entries({
      revoca: () => registro.get('alfa')!.revokeRegiaToken(),
      chiusura: () => registro.delete('alfa'),
    })) {
      const token = await apri('alfa');
      const x = await schermo('alfa', token);
      const url = `${base}/live/alfa/specchio`;
      const h = { 'x-regia-token': token };
      const { id } = await (await posta(url, { azione: 'avvia', schermi: [x.id] }, h)).json();
      const eventi = await new Flusso().apri(`${url}/eventi`, { ...h, 'x-specchio': id });
      await eventi.finche((f) => f.stati.length);
      await posta(`${base}/schermo/api/specchio`, { id, tipo: 'pronto', tratta: TRATTA }, { cookie: x.cookie });
      // Un messaggio partito prima, che finisce di arrivare dopo.
      const corpo = JSON.stringify({ azione: 'offerta', id, schermo: x.id, tratta: TRATTA, sdp: SDP });
      const lento = await new Promise<number>((ok, no) => {
        const req = request(url, { method: 'POST', agent: false, headers: { ...h, 'content-type': 'application/json', 'content-length': corpo.length } }, (r) => { r.resume(); ok(r.statusCode!); });
        req.on('error', no);
        req.write(corpo.slice(0, 5));
        setTimeout(() => { ferma(); req.end(corpo.slice(5)); }, 80);
      });
      assert.equal(lento, 403, nome);
      assert.equal((await eventi.finche((f) => f.chiuso)).fine, 'sala-chiusa', nome);
      await x.flusso.finche((f) => f.stati.at(-1)?.fase === 'fine');
      assert.doesNotMatch(x.flusso.grezzo, /fingerprint/, nome);
      assert.ok([403, 404].includes((await new Flusso().apri(`${url}/eventi`, { ...h, 'x-specchio': id })).stato), nome);
      assert.equal((await posta(`${base}/schermo/api/specchio`, { id, tipo: 'pronto', tratta: ALTRA }, { cookie: x.cookie })).status, 401, nome);
    }
    const token = await apri('beta');
    const x = await schermo('beta', token);
    const h = { 'x-regia-token': token };
    const { id } = await (await posta(`${base}/live/beta/specchio`, { azione: 'avvia', schermi: [x.id] }, h)).json();
    const eventi = await new Flusso().apri(`${base}/live/beta/specchio/eventi`, { ...h, 'x-specchio': id });
    await posta(`${base}/live/beta/schermi`, { azione: 'scollega', id: x.id }, h);
    assert.equal((await eventi.finche((f) => f.chiuso)).fine, 'senza-schermi');
  });
});

test('HTTP: la cattura è permessa solo alla vista relatore valida; pagine senza script o stili in linea', async () => {
  await conServer(async ({ base, apri }) => {
    const token = await apri('alfa');
    const politica = async (p: string) => (await fetch(base + p)).headers.get('permissions-policy')!;
    assert.match(await politica(`/live/alfa/relatore?token=${token}`), /display-capture=\(self\)/);
    assert.match(await politica(`/live/alfa/relatore?token=${token}`), /microphone=\(\), camera=\(\)/);
    for (const p of ['/live/alfa/relatore?token=no', '/live/alfa/schermo', '/live/alfa/vota', '/schermo', '/schermo/collega', '/schermo/assets/demo.js', '/live/alfa/eventi-no']) assert.match(await politica(p), /display-capture=\(\)/, p);
    for (const a of ['specchio.js', 'specchio.css', 'demo.js', 'demo.css']) assert.equal((await fetch(`${base}/schermo/assets/${a}`)).status, 200, a);
    for (const p of [`/live/alfa/relatore?token=${token}`, '/schermo']) {
      const r = await fetch(base + p);
      assert.match(r.headers.get('content-security-policy')!, /default-src 'self'; script-src 'self'; style-src 'self'/);
      assert.doesNotMatch(await r.text(), /<script>|style=|onclick=/);
    }
    for (const p of ['/live/alfa/schermo', '/live/alfa/vota']) assert.doesNotMatch(await (await fetch(base + p)).text(), /specchio|<video/);
  });
});

test('uno schermo in demo non riceve la scena, e la sala può andare avanti sotto', () => {
  const { sala, tutti: [x], avvia } = banco(1);
  avvia();
  sala.next();
  const stato = x.stato() as StatoSchermo & Record<string, unknown>;
  assert.deepEqual(Object.keys(stato).sort(), ['fase', 'id', 'mostra', 'parola', 'specchio']);
  assert.deepEqual(Object.keys(stato.specchio as object).sort(), ['da', 'id', 'n', 'pausa', 'tratta']);
});
